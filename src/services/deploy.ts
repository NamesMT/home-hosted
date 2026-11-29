import type { ChildProcess } from 'node:child_process'
import type { ServerConfig } from '#src/shared/contracts'
import path from 'node:path'
import { projectDir } from '#src/helpers/paths'
import { resolveTemplates } from '#src/helpers/template'
import { forceKillTree, resolveCommand, resolveCwd, spawnManaged } from '#src/providers/process'
import { serverTemplateVars } from '#src/providers/server-vars'
import { LineSplitter } from '#src/services/log-buffer'

/**
 * Running an entry's `deploy` steps in order, in its own environment. Unlike a best-effort bootstrap,
 * a failed step stops the sequence and leaves the running process alone.
 */

export interface DeployOutcome {
  ok: boolean
  /** Which step failed, 1-based, and its message — absent on success. */
  failedStep?: number
  error?: string
  durationMs: number
}

/** The seams a test needs: spawn, the log sink, the clock, and the environment. */
export interface DeployContext {
  log: (stream: 'stdout' | 'stderr' | 'system', text: string) => void
  /**
   * The entry's own environment, resolved as its spawn does (`env` < `envFile` < `dataEnvs` <
   * `secretEnv`). Supplied because only the supervisor holds the secrets store and `envFile` loader;
   * required so no caller silently falls back to a subset.
   */
  env: () => Record<string, string>
  spawn?: typeof spawnManaged
  now?: () => number
}

/**
 * Runs every step. **Never throws for a step failure.** `cancelled()` is re-checked between steps and
 * while one runs, so a stop kills the step's process group and ends the sequence.
 */
export async function runDeploy(
  config: ServerConfig,
  cancel: { cancelled: () => boolean, onChild?: (child: ChildProcess | null) => void },
  context: DeployContext,
): Promise<DeployOutcome> {
  const started = context.now?.() ?? Date.now()
  const deploy = config.deploy
  if (deploy === undefined || deploy === null || deploy.steps.length === 0)
    return { ok: false, error: 'this entry has no deploy steps', durationMs: 0 }

  const spawnImpl = context.spawn ?? spawnManaged
  const vars = serverTemplateVars(config)
  const baseCwd = resolveCwd(config.cwd)

  for (const [index, step] of deploy.steps.entries()) {
    const position = index + 1
    if (cancel.cancelled())
      return { ok: false, failedStep: position, error: 'the deploy was stopped', durationMs: (context.now?.() ?? Date.now()) - started }

    // A step's `cwd` resolves against the entry's.
    const cwd = step.cwd === undefined ? baseCwd : path.resolve(baseCwd, step.cwd)
    const args = resolveTemplates(step.args, vars)
    const command = resolveCommand(step.command, cwd, projectDir)
    context.log('system', `deploy ${position}/${deploy.steps.length}: ${step.command} ${args.join(' ')}`.trim())

    const emit = (stream: 'stdout' | 'stderr' | 'system', text: string): void => {
      if (text.trim().length > 0)
        context.log(stream, `[deploy] ${text}`)
    }
    const stdout = new LineSplitter(emit)
    const stderr = new LineSplitter(emit)

    let child: ChildProcess
    try {
      child = spawnImpl({ command, args, cwd, env: context.env() })
    }
    catch (error) {
      const message = (error as Error).message
      context.log('system', `deploy step ${position} could not start: ${message}`)
      return { ok: false, failedStep: position, error: message, durationMs: (context.now?.() ?? Date.now()) - started }
    }
    cancel.onChild?.(child)
    child.stdout?.on('data', chunk => stdout.push('stdout', chunk))
    child.stderr?.on('data', chunk => stderr.push('stderr', chunk))
    child.once('close', () => {
      stdout.flush('stdout')
      stderr.flush('stderr')
    })

    let timedOut = false
    let exitCode: number | null = null
    let spawnError: string | null = null
    // Resolves on exit, on an error, or the moment the deploy is cancelled — else a stop waits for the timeout.
    await new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        timedOut = true
        forceKillTree(child)
      }, step.timeoutMs)
      // Declared before `settle`: a child exiting on its first tick would otherwise hit the TDZ.
      let poll: ReturnType<typeof setInterval> | undefined
      const settle = (): void => {
        clearTimeout(timer)
        if (poll !== undefined)
          clearInterval(poll)
        resolve()
      }
      poll = setInterval(() => {
        if (cancel.cancelled()) {
          forceKillTree(child)
          settle()
        }
      }, 100)
      child.once('exit', (code) => {
        exitCode = code
        settle()
      })
      child.once('error', (error) => {
        // Node reports a bad `cwd` and a missing command with the same `spawn <cmd> ENOENT`.
        const detail = (error as Error).message
        spawnError = /^spawn \S+ ENOENT$/.test(detail) && step.cwd !== undefined
          ? `${detail} — the command "${step.command}" or the step's cwd "${step.cwd}" does not exist`
          : detail
        settle()
      })
    })
    cancel.onChild?.(null)

    if (cancel.cancelled()) {
      context.log('system', 'deploy stopped')
      return { ok: false, failedStep: position, error: 'the deploy was stopped', durationMs: (context.now?.() ?? Date.now()) - started }
    }
    if (timedOut) {
      const message = `step ${position} timed out after ${step.timeoutMs}ms`
      context.log('system', `deploy failed: ${message}`)
      return { ok: false, failedStep: position, error: message, durationMs: (context.now?.() ?? Date.now()) - started }
    }
    if (spawnError !== null && exitCode === null) {
      context.log('system', `deploy step ${position} did not run: ${spawnError}`)
      return { ok: false, failedStep: position, error: spawnError, durationMs: (context.now?.() ?? Date.now()) - started }
    }
    if (exitCode !== 0) {
      const message = `step ${position} exited with code ${exitCode}`
      context.log('system', `deploy failed: ${message}`)
      return { ok: false, failedStep: position, error: message, durationMs: (context.now?.() ?? Date.now()) - started }
    }
    context.log('system', `deploy step ${position}/${deploy.steps.length} finished`)
  }

  return { ok: true, durationMs: (context.now?.() ?? Date.now()) - started }
}
