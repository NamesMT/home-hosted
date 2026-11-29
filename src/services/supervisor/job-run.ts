import type { ChildProcess } from 'node:child_process'
import type { ResolvedSpawn } from '#src/services/supervisor/entry'
import { spawnManaged, terminate } from '#src/providers/process'
import { LineSplitter } from '#src/services/log-buffer'

/**
 * One run of a job: spawn it, wait for it, and its exit code is the outcome — no readiness, health,
 * restart or adoption. Output goes through pipes, not the service file transport: a job does not
 * outlive the panel.
 */

/** How long one run may take before the panel ends it. Bounds a hung script, not a slow backup. */
export const JOB_TIMEOUT_MS = 60 * 60_000

export interface JobRunHandle {
  child: ChildProcess
  pid: number | null
  startedAt: number
  /** The exit, once the child is gone. Never rejects: a spawn failure resolves with `null`. */
  done: Promise<{ exitCode: number | null, signal: NodeJS.Signals | null }>
}

export interface JobSpawnOptions {
  log: (stream: 'stdout' | 'stderr' | 'system', text: string) => void
  /** A stop asked for this run's end, so the non-zero status that follows is not a failure. */
  cancelled: () => boolean
  timeoutMs?: number
}

/**
 * Spawns one job run and wires its output into the entry's log. Throws synchronously when `spawn`
 * does; a missing program arrives on `'error'` and resolves `done` with `exitCode: null`.
 */
export function spawnJobRun(resolved: ResolvedSpawn, options: JobSpawnOptions): JobRunHandle {
  const child = spawnManaged({ command: resolved.command, args: resolved.args, cwd: resolved.cwd, env: resolved.env })
  const startedAt = Date.now()

  // One splitter per stream, so a half-written stdout line cannot absorb stderr's.
  const stdout = new LineSplitter((stream, text) => options.log(stream, text))
  const stderr = new LineSplitter((stream, text) => options.log(stream, text))
  child.stdout?.on('data', chunk => stdout.push('stdout', chunk))
  child.stderr?.on('data', chunk => stderr.push('stderr', chunk))
  child.once('close', () => {
    // `close` is when both pipes have delivered everything, so an unterminated last line is not lost.
    stdout.flush('stdout')
    stderr.flush('stderr')
  })

  const done = new Promise<{ exitCode: number | null, signal: NodeJS.Signals | null }>((resolve) => {
    let settled = false
    const finish = (exitCode: number | null, signal: NodeJS.Signals | null): void => {
      if (settled)
        return
      settled = true
      resolve({ exitCode, signal })
    }
    child.once('exit', (code, signal) => finish(code, signal))
    // A spawn that never happened emits no `exit`; without this the run would hang until the timeout.
    child.once('error', () => finish(null, null))
  })

  const timeoutMs = options.timeoutMs ?? JOB_TIMEOUT_MS
  // A hung job must not hold its slot for ever; `unref` so a stopping panel does not wait it out.
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      options.log('system', `run exceeded ${Math.round(timeoutMs / 60_000)} min — stopping it`)
      void terminate(child, { signal: 'SIGTERM', killGroup: true, graceMs: 5000 }).catch(() => undefined)
    }
  }, timeoutMs)
  timer.unref()
  void done.finally(() => clearTimeout(timer))

  return { child, pid: child.pid ?? null, startedAt, done }
}

/** Ends a run a stop interrupted, as a group: a job is usually a script whose real work is a descendant. */
export async function stopJobRun(run: { child: ChildProcess, done: Promise<unknown> }, graceMs = 5000): Promise<void> {
  await terminate(run.child, { signal: 'SIGTERM', killGroup: true, graceMs })
  await run.done
}
