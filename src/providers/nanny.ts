import type { ProcessBirth } from '#src/providers/port'
import type { TerminateOptions } from '#src/providers/process'
import type { NannySpec, NannyState, StopConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { NANNY_COMMAND } from '#src/helpers/runtime'
import { processArgv } from '#src/providers/identity'
import { processLiveness } from '#src/providers/port'
import { processCarriesServerId } from '#src/providers/proc'
import { nannySpecSchema, nannyStateSchema } from '#src/shared/contracts'
import { consumeSpec, NANNY_TRAPPED_SIGNALS, SPEC_DIGEST_ENV, specDigest } from './nanny-runtime'

export { describeNannyExit, describeSpawnError, NANNY_HEARTBEAT_MS, NANNY_TRAPPED_SIGNALS, nannyLogFile, writeNannyState } from './nanny-runtime'

/**
 * A persistent entry runs under a nanny that owns the child's pipes, log and a small state file, so
 * the entry survives a panel stop, restart or kill. These are its files and liveness rules; the
 * nanny itself is `src/services/nanny.ts`.
 */

/** The spec carries expanded `env`, so it lives only from spawn to read. */
const SPEC_MODE = 0o600

export const SPEC_SUFFIX = '.spec.json'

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

/** A heartbeat older than this is not evidence of anything. */
export const HEARTBEAT_STALE_MS = 30_000

export function nannySpecPath(dir: string, id: string): string {
  return path.join(dir, `${id}${SPEC_SUFFIX}`)
}

export function nannyStatePath(dir: string, id: string): string {
  return path.join(dir, `${id}.json`)
}

/**
 * How to run this CLI again as a nanny: `process.argv[1]` is the one path that works under tsx,
 * from `dist/cli.js` and through the published bin alike.
 */
export function nannyEntryPoint(): string {
  return process.argv[1] ?? ''
}

/** Validate once in the panel. Only the nanny receives the digest, never the command line. */
export function writeNannySpec(file: string, spec: NannySpec): Record<string, string> {
  const parsed = nannySpecSchema(spec)
  if (parsed instanceof type.errors)
    throw new Error('invalid nanny spec')
  const raw = JSON.stringify(parsed)
  writeFileAtomic(file, raw, { mode: SPEC_MODE })
  return { [SPEC_DIGEST_ENV]: specDigest(raw) }
}

export function clearNannySpec(file: string): void {
  fs.rmSync(file, { force: true })
}

/** Reads and unlinks in one step, even when unparsable: the spec holds expanded secrets. */
export function takeNannySpec(file: string): NannySpec {
  const parsed = nannySpecSchema(JSON.parse(consumeSpec(file)))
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

export function clearNannyState(file: string): void {
  fs.rmSync(file, { force: true })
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
