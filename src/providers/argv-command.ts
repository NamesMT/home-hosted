import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import process from 'node:process'
import { stripVTControlCharacters } from 'node:util'
import { projectDir } from '#src/helpers/paths'
import { forceKillTree, killTreeWindows, needsShell, resolveCommand } from '#src/providers/process'

/**
 * Runs one program with an argument list a person configured — never through a shell — bounded in
 * time and in what is kept of its output.
 */

export interface ArgvCommand {
  command: string
  args: string[]
  timeoutMs: number
  /** Looked for in the whole of stdout, ignoring case, however much is printed. */
  find?: string
  /** Told once the program runs. Must not throw: nothing watches the program yet. */
  onStart?: (pid: number) => void
  /** Aborting kills the program and everything it started. */
  signal?: AbortSignal
}

export interface ArgvResult {
  ok: boolean
  /** Why it is not ok, without any output: safe for a log that outlives the run. */
  error?: string
  /** The end of each stream, bounded. The two race, so they are never mixed. */
  stdout: string
  stderr: string
  found: boolean
}

const TAIL_CHARS = 4 * 1024
/** How long an exited program's pipes may stay open, held by something it left behind. */
const DRAIN_MS = 2000
/** How long a killed program gets to be gone before the caller moves on. */
const REAP_MS = 5000

/**
 * The panel's own environment holds its secrets (`HHOSTED_TOKEN`, `HHOSTED_BACKUP_PASSWORD`, …); an
 * outside program gets everything else, which is where rclone, ssh and restic find their config.
 */
function childEnv(): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^HHOSTED_/i.test(name)))
}

export async function runArgvCommand(spec: ArgvCommand): Promise<ArgvResult> {
  const refused = (error: string): ArgvResult => ({ ok: false, error, stdout: '', stderr: '', found: false })
  if (spec.signal?.aborted === true)
    return refused('it was stopped')

  const command = resolveCommand(spec.command, projectDir)
  // Only `cmd.exe` runs these, and it would read the arguments as its own syntax.
  if (needsShell(command))
    return refused(`"${spec.command}" is a .cmd/.bat script, which Windows runs only through a shell — name the program it starts instead`)

  let child: ChildProcess
  try {
    child = spawn(command, spec.args, {
      cwd: projectDir,
      env: childEnv(),
      // Its own group, so a timeout reaches what it started (scp's ssh) as well.
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  }
  catch (error) {
    return refused(`could not start: ${(error as Error).message}`)
  }

  if (child.pid !== undefined)
    spec.onStart?.(child.pid)
  let stdout = ''
  let stderr = ''
  let carry = ''
  let found = false
  const needle = spec.find?.toLowerCase()
  child.stdout?.setEncoding('utf8').on('data', (chunk: string) => {
    stdout = (stdout + chunk).slice(-TAIL_CHARS)
    if (needle === undefined || found)
      return
    const text = carry + chunk.toLowerCase()
    found = text.includes(needle)
    carry = needle.length > 1 ? text.slice(-(needle.length - 1)) : ''
  })
  child.stderr?.setEncoding('utf8').on('data', (chunk: string) => {
    stderr = (stderr + chunk).slice(-TAIL_CHARS)
  })

  const error = await new Promise<string | null>((resolve) => {
    let killed: string | null = null
    let drain: NodeJS.Timeout | undefined
    let timer: NodeJS.Timeout | undefined
    const settle = (result: string | null): void => {
      clearTimeout(timer)
      clearTimeout(drain)
      spec.signal?.removeEventListener('abort', onAbort)
      child.stdout?.destroy()
      child.stderr?.destroy()
      resolve(result)
    }
    const kill = (reason: string): void => {
      if (killed !== null)
        return
      killed = reason
      forceKillTree(child)
      // The normal end is `exit`: moving on earlier would let two copies overlap.
      drain = setTimeout(settle, REAP_MS, reason)
    }
    function onAbort(): void {
      kill('it was stopped')
    }
    timer = setTimeout(kill, spec.timeoutMs, `timed out after ${Math.round(spec.timeoutMs / 1000)} s`)
    spec.signal?.addEventListener('abort', onAbort, { once: true })

    const verdict = (code: number | null, signal: NodeJS.Signals | null): string | null =>
      killed ?? (code === 0 ? null : code === null ? `killed by ${signal ?? 'a signal'}` : `exit ${code}`)
    child.once('error', failure => settle(`could not start: ${failure.message}`))
    child.once('exit', (code, signal) => {
      clearTimeout(drain)
      drain = setTimeout(() => {
        killLeftovers(child)
        settle(verdict(code, signal))
      }, DRAIN_MS)
    })
    // After `exit`, once every byte is read.
    child.once('close', (code, signal) => settle(verdict(code, signal)))
  })

  return { ok: error === null, ...(error === null ? {} : { error }), stdout, stderr, found }
}

/** Whatever still holds the pipes after the program exited; its group outlives it. */
function killLeftovers(child: ChildProcess): void {
  if (child.pid === undefined)
    return
  if (process.platform === 'win32') {
    void killTreeWindows(child.pid)
    return
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  }
  catch {
    // Nothing left.
  }
}

/** The last lines a person needs to see, on one line: no colours, no progress redraws. */
export function outputSummary(output: string): string {
  return stripVTControlCharacters(output)
    .split(/[\r\n]+/)
    .map(line => line.trim())
    .filter(line => line.length > 0)
    .slice(-3)
    .join(' / ')
    .slice(-400)
}
