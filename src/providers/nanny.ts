import type { ProcessBirth } from '#src/providers/port'
import type { TerminateOptions } from '#src/providers/process'
import type { NannyExit, NannySpec, NannyState, StopConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { NANNY_COMMAND } from '#src/helpers/runtime'
import { processArgv } from '#src/providers/identity'
import { processLiveness } from '#src/providers/port'
import { processCarriesServerId } from '#src/providers/proc'
import { findProgram } from '#src/providers/process'
import { nannySpecSchema, nannyStateSchema } from '#src/shared/contracts'

/**
 * A persistent entry runs under a nanny that owns the child's pipes, log and a small state file, so
 * the entry survives a panel stop, restart or kill. These are its files and liveness rules; the
 * nanny itself is `src/services/nanny.ts`.
 */

/** The spec carries expanded `env`, so it lives only from spawn to read. */
const SPEC_MODE = 0o600

export const SPEC_SUFFIX = '.spec.json'

/**
 * The signals a nanny traps and forwards to its child. Any other signal ends the nanny outright,
 * so nothing was forwarded — see `stopPersistentEntries`, which then signals the child directly.
 */
export const NANNY_TRAPPED_SIGNALS: ReadonlySet<NodeJS.Signals> = new Set(['SIGTERM', 'SIGINT'])

/**
 * How a nanny is stopped. A trapped signal goes to the nanny's pid alone and the nanny signals its
 * own group once; signalling the group from here as well delivered the stop twice. SIGKILL still
 * covers the whole group.
 */
export function nannyStopOptions(stop: StopConfig, platform: NodeJS.Platform = process.platform): TerminateOptions {
  if (platform === 'win32' || !stop.killGroup || !NANNY_TRAPPED_SIGNALS.has(stop.signal))
    return stop
  return { ...stop, killGroup: false, escalateGroup: true }
}

export const NANNY_HEARTBEAT_MS = 5000

/** A heartbeat older than this is not evidence of anything. */
export const HEARTBEAT_STALE_MS = 30_000

export function nannySpecPath(dir: string, id: string): string {
  return path.join(dir, `${id}${SPEC_SUFFIX}`)
}

export function nannyStatePath(dir: string, id: string): string {
  return path.join(dir, `${id}.json`)
}

export function nannyLogFile(logDir: string, id: string): string {
  return path.join(logDir, `${id}.log`)
}

/**
 * How to run this CLI again as a nanny: `process.argv[1]` is the one path that works under tsx,
 * from `dist/cli.js` and through the published bin alike.
 */
export function nannyEntryPoint(): string {
  return process.argv[1] ?? ''
}

export function writeNannySpec(file: string, spec: NannySpec): void {
  writeFileAtomic(file, JSON.stringify(spec), { mode: SPEC_MODE })
}

export function clearNannySpec(file: string): void {
  fs.rmSync(file, { force: true })
}

/** Reads and unlinks in one step, even when unparsable: the spec holds expanded secrets. */
export function takeNannySpec(file: string): NannySpec {
  const raw = fs.readFileSync(file, 'utf8')
  fs.rmSync(file, { force: true })

  const parsed = nannySpecSchema(JSON.parse(raw))
  if (parsed instanceof type.errors)
    throw new Error(`invalid nanny spec: ${parsed.summary}`)
  return parsed
}

/** Every spec still on disk at boot belongs to a nanny that never read it. */
export function sweepNannySpecs(dir: string): number {
  let swept = 0
  for (const name of readSpecNames(dir)) {
    fs.rmSync(path.join(dir, name), { force: true })
    swept += 1
  }
  return swept
}

function readSpecNames(dir: string): string[] {
  try {
    return fs.readdirSync(dir).filter(name => name.endsWith(SPEC_SUFFIX))
  }
  catch {
    return []
  }
}

/** A stale or foreign file reads as "no state", never as a throw. */
export function readNannyState(file: string): NannyState | null {
  try {
    const parsed = nannyStateSchema(JSON.parse(fs.readFileSync(file, 'utf8')))
    return parsed instanceof type.errors ? null : parsed
  }
  catch {
    return null
  }
}

export function writeNannyState(file: string, state: NannyState): void {
  writeFileAtomic(file, JSON.stringify(state))
}

export function clearNannyState(file: string): void {
  fs.rmSync(file, { force: true })
}

/**
 * The supervisor's wording for a child's exit, plus a hint for a conventional code (137 is the one
 * operators most want explained). Worded as a possibility: 128+N is only a shell convention.
 */
export function describeNannyExit(exit: NannyExit): string {
  if (exit.signal !== null)
    return `signal ${exit.signal}`
  const hint = exitCodeHint(exit.code)
  return hint === null ? `code ${exit.code}` : `code ${exit.code} (${hint})`
}

function exitCodeHint(code: number | null): string | null {
  if (code === null || code === 0)
    return null
  if (code === 126)
    return 'the command is not executable'
  if (code === 127)
    return 'the command was not found'
  if (code <= 128 || code > 128 + 64)
    return null
  const signal = signalName(code - 128)
  if (signal === null)
    return null
  return code === 137
    ? `${signal} — which the kernel sends when memory runs out`
    : `${signal}, if the shell reported the kill`
}

/**
 * A spawn failure in words a person can act on. Node reports a missing program, a missing file
 * argument and a missing `cwd` all as `ENOENT`, so `cwd` is checked first, then whether `command`
 * is a path, a bare name or a pasted command line.
 */
export function describeSpawnError(error: NodeJS.ErrnoException, command: string, cwd?: string): string {
  const missingDir = cwd === undefined ? null : describeMissingDir(cwd)
  if (missingDir !== null && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
    return missingDir

  if (error.code === 'ENOENT') {
    const pasted = describePastedCommandLine(command, cwd)
    if (pasted !== null)
      return pasted
    return command.includes('/') || command.includes('\\')
      ? `\`${command}\` does not exist — check the path, and any directory on the way to it`
      : `\`${command}\` was not found — is it installed, and is it on PATH for the user running the panel?`
  }
  if (error.code === 'EACCES')
    return `\`${command}\` exists but is not executable — ${notExecutableHint()}`
  return `${error.message} (while running \`${command}\`)`
}

/** What to do about `EACCES`, in the shell of the platform the panel is running on. */
function notExecutableHint(): string {
  return process.platform === 'win32'
    // Windows has no executable bit: `EACCES` there means an ACL or a blocked file, not a mode.
    ? 'check its permissions (Windows has no executable bit — look at the file\'s Security tab for a denied account)'
    : 'check its permissions (chmod +x)'
}

/**
 * A whole command line typed into `command`, which is spawned without a shell. Only claimed when the
 * field has whitespace and its first word resolves, so a path with a space is never split.
 */
function describePastedCommandLine(command: string, cwd?: string): string | null {
  const words = command.trim().split(/\s+/)
  if (words.length < 2)
    return null
  const program = words[0]!
  if (findProgram(program, cwd) === null)
    return null
  // The config keys, not the form's labels: the reader is editing `servers.config.json` or an API body.
  return `\`${command}\` is a whole command line, but the entry is spawned without a shell — this release looks for a program named \`${command}\`. Put \`${program}\` in \`command\` and the rest in \`args\`, one argument per entry`
}

function describeMissingDir(cwd: string): string | null {
  try {
    if (fs.statSync(cwd).isDirectory())
      return null
    return `the working directory \`${cwd}\` is not a directory — a relative \`cwd\` resolves against the directory the panel was started from`
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return `the working directory \`${cwd}\` does not exist — a relative \`cwd\` resolves against the directory the panel was started from, so a service started from elsewhere (systemd, docker, a login shell) looks in a different place`
    }
    return `the working directory \`${cwd}\` cannot be read — check its permissions`
  }
}

function signalName(number: number): string | null {
  for (const [name, value] of Object.entries(os.constants.signals)) {
    if (value === number)
      return name
  }
  return null
}

/**
 * Is the nanny this state describes still ours? Pids are reused and the heartbeat is written into
 * the file, so `startedAt` settles it first (`processLiveness`), then the environment marker or argv.
 */
export async function nannyIsAlive(state: NannyState, id: string, options: { readBirth?: (pid: number) => Promise<ProcessBirth | null> } = {}): Promise<boolean> {
  if (state.nannyPid <= 0)
    return false
  // `'recycled'` and `'gone'` are decisive; `'unknown'` carries on, so a platform that cannot report
  // a birth time does not have its running nanny dismissed.
  const liveness = await processLiveness(state.nannyPid, state.startedAt, options)
  if (liveness === 'gone' || liveness === 'recycled')
    return false
  if (Date.now() - state.heartbeatAt <= HEARTBEAT_STALE_MS)
    return true
  if (await processCarriesServerId(state.nannyPid, id))
    return true

  const words = await processArgv(state.nannyPid)
  return words !== null
    && words.includes(NANNY_COMMAND)
    && words.some(word => word.endsWith(`${id}.spec.json`))
}

/**
 * The nanny's child, when that pid is still the process it spawned — `null` otherwise. The nanny
 * stamps `startedAt` just before the spawn, so a pid born later is recycled; with no birth time,
 * the environment marker decides.
 */
export async function nannyChildPid(state: NannyState, options: { readBirth?: (pid: number) => Promise<ProcessBirth | null> } = {}): Promise<number | null> {
  const pid = state.childPid
  if (pid === null || pid <= 0)
    return null
  const liveness = await processLiveness(pid, state.startedAt, options)
  if (liveness === 'live')
    return pid
  if (liveness === 'unknown' && await processCarriesServerId(pid, state.serverId))
    return pid
  return null
}
