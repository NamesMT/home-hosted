import type { ChildProcess } from 'node:child_process'
import type { SpawnInfo } from '#src/providers/identity'
import { spawnManaged, terminate } from '#src/providers/process'
import { LineSplitter } from '#src/services/log-buffer'
import { formatDuration } from '#src/shared/ui-format'

/**
 * One run of a job: spawn it, wait for it, and its exit code is the outcome — no readiness, health,
 * restart or adoption. Output goes through pipes, not the service file transport: a job does not
 * outlive the panel.
 */

export interface JobExit {
  exitCode: number | null
  signal: NodeJS.Signals | null
  /** Why the child never started (`'error'` before any `exit`). */
  spawnError?: string
}

export interface JobRunHandle {
  child: ChildProcess
  /** The exit, once the child is gone. Never rejects. */
  done: Promise<JobExit>
  /** Whether the panel ended this run at its timeout. */
  timedOut: () => boolean
}

export interface JobSpawnOptions {
  log: (stream: 'stdout' | 'stderr' | 'system', text: string) => void
  timeoutMs: number
}

/**
 * Spawns one job run and wires its output into the job's log. Throws synchronously when `spawn`
 * does; a missing program arrives on `'error'` and resolves `done` with `spawnError`.
 */
export function spawnJobRun(resolved: SpawnInfo & { env: Record<string, string> }, options: JobSpawnOptions): JobRunHandle {
  const child = spawnManaged({ command: resolved.command, args: resolved.args, cwd: resolved.cwd, env: resolved.env })

  // One splitter per stream, so a half-written stdout line cannot absorb stderr's.
  const stdout = new LineSplitter((stream, text) => options.log(stream, text))
  const stderr = new LineSplitter((stream, text) => options.log(stream, text))
  child.stdout?.on('data', chunk => stdout.push('stdout', chunk))
  child.stderr?.on('data', chunk => stderr.push('stderr', chunk))

  const done = new Promise<JobExit>((resolve) => {
    let exit: JobExit | null = null
    let settled = false
    const settle = (): void => {
      if (settled)
        return
      settled = true
      stdout.flush('stdout')
      stderr.flush('stderr')
      resolve(exit ?? { exitCode: null, signal: null })
    }
    child.once('exit', (exitCode, signal) => {
      exit ??= { exitCode, signal }
      // `close` (both pipes drained) normally follows at once; a background child still holding a
      // pipe would delay it for ever, so the run ends a moment after the exit regardless.
      setTimeout(settle, 1000).unref()
    })
    child.once('close', settle)
    // A spawn that never happened emits no `exit`, and may emit no `close`.
    child.once('error', (error) => {
      if (exit !== null)
        return
      exit = { exitCode: null, signal: null, spawnError: error.message }
      if (child.pid === undefined)
        settle()
    })
  })

  let timedOut = false
  // A hung job must not hold its slot for ever; `unref` so a stopping panel does not wait it out.
  const timer = setTimeout(() => {
    if (child.exitCode === null && child.signalCode === null) {
      timedOut = true
      options.log('system', `run exceeded its ${formatDuration(options.timeoutMs)} timeout — stopping it`)
      void terminate(child, { signal: 'SIGTERM', killGroup: true, graceMs: 5000 }).catch(() => undefined)
    }
  }, options.timeoutMs)
  timer.unref()
  void done.finally(() => clearTimeout(timer))

  return { child, done, timedOut: () => timedOut }
}

/** Ends a run as a group: a job is usually a script whose real work is a descendant. */
export async function stopJobRun(run: { child: ChildProcess, done: Promise<unknown> }, graceMs = 5000): Promise<void> {
  await terminate(run.child, { signal: 'SIGTERM', killGroup: true, graceMs })
  await run.done
}
