import type { ChildProcess } from 'node:child_process'
import { execFile, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { promisify } from 'node:util'
import { projectDir } from '#src/helpers/paths'
import { isProcessAlive } from '#src/providers/port'

const execFileAsync = promisify(execFile)

export interface SpawnSpec {
  command: string
  args: string[]
  cwd: string
  env: Record<string, string>
  /** Variables the child must not have, not even from the panel's own environment. */
  withhold?: readonly string[]
}

/** `env` without `names`. Windows reads a variable in any case, so there `Api_Key` is `API_KEY`. */
export function withoutEnv<T extends string | undefined>(env: Record<string, T>, names: readonly string[]): Record<string, T> {
  if (names.length === 0)
    return env
  const fold = (name: string): string => process.platform === 'win32' ? name.toUpperCase() : name
  const dropped = new Set(names.map(fold))
  return Object.fromEntries(Object.entries(env).filter(([name]) => !dropped.has(fold(name))))
}

/**
 * The `node_modules/.bin` shims on Windows, in the order Node can start them. The extension-less
 * one is a `#!/bin/sh` script Windows cannot spawn; `.cmd`/`.bat` go through `needsShell()`; `.ps1`
 * is last because `cmd.exe` does not run it.
 */
const WINDOWS_SHIM_EXTENSIONS = ['.exe', '.cmd', '.bat', '.ps1']

/**
 * Resolves a bare command through the entry's own directory and the project's `node_modules/.bin`
 * first, so a project dependency is found even without a pnpm-injected PATH.
 */
export function resolveCommand(command: string, ...searchDirs: string[]): string {
  if (command.includes('/') || command.includes('\\'))
    return command

  const candidates = process.platform === 'win32' && path.extname(command) === ''
    ? WINDOWS_SHIM_EXTENSIONS.map(extension => `${command}${extension}`)
    : [command]

  for (const dir of searchDirs) {
    for (const candidate of candidates) {
      const local = path.join(dir, 'node_modules', '.bin', candidate)
      if (fs.existsSync(local))
        return local
    }
  }

  if (process.platform === 'win32' && path.extname(command) === '')
    return windowsShimOnPath(command) ?? command
  return command
}

/**
 * A bare name that `PATH` resolves to a `.cmd`/`.bat` comes back with that extension, so `needsShell`
 * sees it. The name stays bare (`npm.cmd`), so a `Program Files` path is never split.
 */
function windowsShimOnPath(command: string): string | null {
  const runnable = new Set(['.com', '.exe', '.bat', '.cmd'])
  const extensions = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map(extension => extension.trim().toLowerCase())
    .filter(extension => runnable.has(extension))
  for (const dir of pathDirs()) {
    for (const extension of extensions) {
      if (isExecutable(path.join(dir, `${command}${extension}`)))
        return extension === '.bat' || extension === '.cmd' ? `${command}${extension}` : null
    }
  }
  return null
}

function pathDirs(): string[] {
  return (process.env.PATH ?? '').split(path.delimiter).filter(dir => dir.length > 0)
}

/**
 * Where `spawn` would find this program, or `null`. Only used to tell a pasted command line from a
 * missing program — both are `ENOENT`, with opposite fixes.
 */
export function findProgram(command: string, cwd: string = projectDir): string | null {
  const isPath = command.includes('/') || command.includes('\\')
  if (isPath) {
    const resolved = path.resolve(cwd, command)
    return isExecutable(resolved) ? resolved : null
  }

  const extensions = process.platform === 'win32' ? ['', ...WINDOWS_SHIM_EXTENSIONS] : ['']
  for (const dir of pathDirs()) {
    for (const extension of extensions) {
      const candidate = path.join(dir, `${command}${extension}`)
      if (isExecutable(candidate))
        return candidate
    }
  }
  return null
}

function isExecutable(file: string): boolean {
  try {
    if (!fs.statSync(file).isFile())
      return false
    if (process.platform === 'win32')
      return true
    fs.accessSync(file, fs.constants.X_OK)
    return true
  }
  catch {
    return false
  }
}

/** Relative entry paths belong to the project that launched the panel. */
export function resolveCwd(cwd: string, base: string = projectDir): string {
  return path.resolve(base, cwd)
}

/** Node cannot spawn a Windows `.cmd`/`.bat` shim without a shell (EINVAL). */
export function needsShell(command: string): boolean {
  return process.platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)
}

export interface SpawnOptions {
  /**
   * A supervised child gets its own process group, so one `kill(-pid)` stops the tree. A nanny's child
   * shares the nanny's group, which is the one the panel signals.
   */
  detached?: boolean
  /**
   * Descriptors for the child's output instead of a pipe: with a pipe, the panel's exit would make the
   * child's next write fail with `EPIPE`. The caller opens and closes its own copies.
   */
  output?: { stdout: number, stderr: number }
}

export function spawnManaged(spec: SpawnSpec, options: SpawnOptions = {}): ChildProcess {
  return spawn(spec.command, spec.args, {
    cwd: spec.cwd,
    env: withoutEnv({ ...process.env, ...spec.env }, spec.withhold ?? []),
    detached: options.detached ?? true,
    stdio: options.output === undefined
      ? ['ignore', 'pipe', 'pipe']
      : ['ignore', options.output.stdout, options.output.stderr],
    shell: needsShell(spec.command),
    windowsHide: true,
  })
}

export interface TerminateOptions {
  signal: NodeJS.Signals
  killGroup: boolean
  graceMs: number
  /** The SIGKILL escalation reaches the group even when the graceful signal went to the pid alone. */
  escalateGroup?: boolean
}

export async function terminate(child: ChildProcess, options: TerminateOptions): Promise<'exited' | 'force-killed'> {
  if (child.exitCode !== null || child.signalCode !== null)
    return 'exited'

  const exited = waitForExit(child, options.graceMs)
  signalChild(child, options.signal, options.killGroup)

  if (await exited)
    return 'exited'

  signalChild(child, 'SIGKILL', options.escalateGroup ?? options.killGroup)
  await waitForExit(child, 2000)
  return 'force-killed'
}

/** Windows has no process groups or SIGTERM: `taskkill /T /F` walks and stops the tree. */
export async function killTreeWindows(pid: number): Promise<void> {
  try {
    await execFileAsync('taskkill', ['/pid', String(pid), '/T', '/F'], { timeout: 5000, windowsHide: true })
  }
  catch {
  }
}

/** SIGKILL to a `spawnManaged` child and everything it started: its group, or its tree on Windows. */
export function forceKillTree(child: ChildProcess): void {
  if (child.exitCode === null && child.signalCode === null)
    signalChild(child, 'SIGKILL', true)
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals, killGroup: boolean): void {
  const pid = child.pid
  if (pid === undefined)
    return
  signalPid(pid, signal, killGroup)
}

function signalPid(pid: number, signal: NodeJS.Signals, killGroup: boolean): void {
  if (process.platform === 'win32') {
    if (killGroup) {
      void killTreeWindows(pid)
    }
    else {
      try {
        process.kill(pid, signal)
      }
      catch {
      }
    }
    return
  }

  if (killGroup) {
    try {
      process.kill(-pid, signal)
      return
    }
    catch {
      // group already gone, fall through to the single pid
    }
  }

  try {
    process.kill(pid, signal)
  }
  catch {
  }
}

/**
 * The same shutdown for an adopted (not spawned) process: signalled by pid (and group when asked),
 * its exit polled. Liveness comes from `isProcessAlive`, which treats `EPERM` as alive.
 */
export async function terminatePid(pid: number, options: TerminateOptions): Promise<'exited' | 'force-killed'> {
  if (!isProcessAlive(pid))
    return 'exited'

  signalPid(pid, options.signal, options.killGroup)

  const deadline = Date.now() + Math.max(0, options.graceMs)
  while (Date.now() < deadline && isProcessAlive(pid))
    await delay(50)
  if (!isProcessAlive(pid))
    return 'exited'

  signalPid(pid, 'SIGKILL', options.escalateGroup ?? options.killGroup)
  const hardDeadline = Date.now() + 2000
  while (Date.now() < hardDeadline && isProcessAlive(pid))
    await delay(50)
  return 'force-killed'
}

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

function waitForExit(child: ChildProcess, timeoutMs: number): Promise<boolean> {
  if (child.exitCode !== null || child.signalCode !== null)
    return Promise.resolve(true)
  if (timeoutMs <= 0)
    return Promise.resolve(false)

  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.removeListener('exit', onExit)
      resolve(false)
    }, timeoutMs)

    function onExit(): void {
      clearTimeout(timer)
      resolve(true)
    }

    child.once('exit', onExit)
  })
}
