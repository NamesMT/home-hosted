import type { ChildProcess } from 'node:child_process'
import type { TornLine } from '#src/services/log-buffer'
import type { DeployFailure, ServerConfig } from '#src/shared/contracts'
import { execFile } from 'node:child_process'
import path from 'node:path'
import process from 'node:process'
import { expandEnvRecord, loadEnvFile, resolveEnvFilePath } from '#src/helpers/env-file'
import { projectDir } from '#src/helpers/paths'
import { resolveRecord, resolveTemplates } from '#src/helpers/template'
import { forceKillTree, resolveCommand, resolveCwd, spawnManaged, withoutEnv } from '#src/providers/process'
import { serverTemplateVars } from '#src/providers/server-vars'
import { LineSplitter } from '#src/services/log-buffer'
import { maskSecrets, safeLine, StepOutput } from '#src/services/step-output'
import { secretsWithheldFromDeploy } from '#src/shared/contracts'
import { secretLookingEnv } from '#src/shared/env-secrets'

/** How long a failed step's pipes may take to deliver the rest: a process it left behind can hold them open. */
const DRAIN_MS = 500

/**
 * Running an entry's `deploy` steps in order, in its own environment. Unlike a best-effort bootstrap,
 * a failed step stops the sequence and leaves the running process alone.
 */

export interface DeployOutcome {
  ok: boolean
  /** Which step failed, 1-based, and its message — absent on success. */
  failedStep?: number
  error?: string
  /**
   * The step that failed, with its last lines; absent when the deploy was stopped. The lines are for the
   * caller alone, if it may read this server's logs: never for a notification, the history or a frame.
   */
  failure?: DeployFailure
  durationMs: number
}

/** The seams a test needs: spawn, the log sink, the clock, and the environment. */
export interface DeployContext {
  /** What the log calls these steps; `deploy` when absent. */
  kind?: 'deploy' | 'undo'
  /** Placeholders beside the entry's own. */
  vars?: { previousCommit: string }
  log: (stream: 'stdout' | 'stderr' | 'system', text: string) => void
  /**
   * The entry's own environment, resolved as its spawn does (`env` < `envFile` < `dataEnvs` <
   * `secretEnv`), leaving out what `withhold` names. Supplied because only the supervisor holds the
   * secrets store and `envFile` loader; required so no caller silently falls back to a subset.
   */
  env: (withhold: readonly string[]) => Record<string, string>
  /** The entry's config now: `env` reads the live one, so a secret declared mid-deploy is withheld too. */
  current?: () => ServerConfig
  /** The entry's stored secrets, to mask in a failed step's last lines; those in an environment are found here. */
  secrets?: () => readonly string[]
  spawn?: typeof spawnManaged
  now?: () => number
}

/**
 * Secret values from every layer a variable can come from, for the mask only: a step can print one it was
 * not given (a build that loads the same env file), or one that a higher layer replaced.
 */
function secretsInEnvironments(configs: Iterable<ServerConfig>, stepEnv: Record<string, string>, withheld: readonly string[]): string[] {
  const values = new Set<string>()
  for (const config of configs) {
    const names = [...withheld, ...config.secretEnv ?? []]
    const envFile = config.envFile ?? ''
    const fileEnv = envFile.length === 0 ? {} : loadEnvFile(resolveEnvFilePath(envFile, resolveCwd(config.cwd))).env
    const own = expandEnvRecord(resolveRecord(config.env ?? {}, serverTemplateVars(config)), { ...process.env, ...fileEnv })
    for (const layer of [{ ...process.env }, own, fileEnv, stepEnv] as Array<Record<string, string>>) {
      const undeclared = withoutEnv(layer, names)
      const looking = new Set(secretLookingEnv(undeclared))
      for (const [name, value] of Object.entries(layer)) {
        if (!Object.hasOwn(undeclared, name) || looking.has(name))
          values.add(value)
      }
    }
  }
  return [...values]
}

const COMMIT = '{previousCommit}'

/**
 * What `{previousCommit}` stands for: the commit checked out in the entry's directory before the deploy.
 * `null` when no step names it. A deploy whose undo could not run must not start.
 */
export async function previousCommit(config: ServerConfig): Promise<{ commit: string } | { error: string } | null> {
  const steps = [...config.deploy?.steps ?? [], ...config.deploy?.undo ?? []]
  if (!steps.some(step => step.args.some(arg => arg.includes(COMMIT))))
    return null
  const cwd = resolveCwd(config.cwd)
  return await new Promise((resolve) => {
    execFile('git', ['rev-parse', '--verify', 'HEAD'], { cwd, timeout: 10_000, windowsHide: true }, (error, stdout) => {
      const commit = String(stdout).trim()
      resolve(error === null && /^[0-9a-f]{40,64}$/.test(commit)
        ? { commit }
        : { error: `a step uses ${COMMIT}, and git names no commit in ${cwd}` })
    })
  })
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
  const now = context.now ?? Date.now
  const started = now()
  const failed = (failedStep: number, error: string, failure?: DeployFailure): DeployOutcome => ({ ok: false, failedStep, error, ...(failure === undefined ? {} : { failure }), durationMs: now() - started })
  const deploy = config.deploy
  if (deploy === undefined || deploy === null || deploy.steps.length === 0)
    return { ok: false, error: 'this entry has no deploy steps', durationMs: 0 }

  const spawnImpl = context.spawn ?? spawnManaged
  const kind = context.kind ?? 'deploy'
  const vars = { ...serverTemplateVars(config), ...context.vars }
  const baseCwd = resolveCwd(config.cwd)
  const withheld = new Set<string>()
  const withholdNow = (): string[] => {
    const added = [...secretsWithheldFromDeploy(config), ...secretsWithheldFromDeploy(context.current?.() ?? config)]
      .filter((name, index, names) => !withheld.has(name) && names.indexOf(name) === index)
    if (added.length > 0)
      context.log('system', `${kind}: the steps run without ${added.join(', ')} — if one needs a secret, add its name to deploy.secretEnv`)
    for (const name of added)
      withheld.add(name)
    return [...withheld]
  }

  for (const [index, step] of deploy.steps.entries()) {
    const position = index + 1
    if (cancel.cancelled())
      return failed(position, 'the deploy was stopped')

    const withhold = withholdNow()
    // A step's `cwd` resolves against the entry's.
    const cwd = step.cwd === undefined ? baseCwd : path.resolve(baseCwd, step.cwd)
    const args = resolveTemplates(step.args, vars)
    const command = resolveCommand(step.command, cwd, projectDir)
    context.log('system', `${kind} ${position}/${deploy.steps.length}: ${step.command} ${args.join(' ')}`.trim())

    let env: Record<string, string> = {}
    const printed = new StepOutput()
    const failure = (how: Pick<DeployFailure, 'exitCode' | 'timedOut'> = {}): DeployFailure => {
      const configs = new Set([config, context.current?.() ?? config])
      const secrets = [...secretsInEnvironments(configs, env, withhold), ...context.secrets?.() ?? []]
      // Before the spaces are folded, or a secret holding two of them no longer matches.
      const line = maskSecrets([step.command, ...args].join(' '), secrets).replace(/\s+/g, ' ')
      return { step: position, steps: deploy.steps.length, command: safeLine(line, secrets), ...how, output: printed.tail(secrets) }
    }

    const emit = (stream: 'stdout' | 'stderr' | 'system', text: string, torn: TornLine): void => {
      if (text.trim().length === 0)
        return
      printed.push(text, torn)
      context.log(stream, `[${kind}] ${text}`)
    }
    const stdout = new LineSplitter(emit)
    const stderr = new LineSplitter(emit)

    let child: ChildProcess
    try {
      env = context.env(withhold)
      child = spawnImpl({ command, args, cwd, env, withhold })
    }
    catch (error) {
      const message = (error as Error).message
      context.log('system', `${kind} step ${position} could not start: ${message}`)
      return failed(position, message, failure())
    }
    cancel.onChild?.(child)
    child.stdout?.on('data', chunk => stdout.push('stdout', chunk))
    child.stderr?.on('data', chunk => stderr.push('stderr', chunk))
    const flush = (): void => {
      stdout.flush('stdout')
      stderr.flush('stderr')
    }
    const closed = new Promise<void>((resolve) => {
      child.once('close', () => {
        flush()
        resolve()
      })
    })
    /** `exit` can come before the last output; an unfinished last line counts too. */
    const drain = async (): Promise<void> => {
      let timer: ReturnType<typeof setTimeout> | undefined
      await Promise.race([closed, new Promise<void>((resolve) => {
        timer = setTimeout(resolve, DRAIN_MS)
      })])
      clearTimeout(timer)
      flush()
    }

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
      context.log('system', `${kind} stopped`)
      return failed(position, 'the deploy was stopped')
    }
    if (timedOut) {
      await drain()
      const message = `step ${position} timed out after ${step.timeoutMs}ms`
      context.log('system', `${kind} failed: ${message}`)
      return failed(position, message, failure({ timedOut: true }))
    }
    if (spawnError !== null && exitCode === null) {
      context.log('system', `${kind} step ${position} did not run: ${spawnError}`)
      return failed(position, spawnError, failure())
    }
    if (exitCode !== 0) {
      await drain()
      const message = `step ${position} exited with code ${exitCode}`
      context.log('system', `${kind} failed: ${message}`)
      return failed(position, message, failure(exitCode === null ? {} : { exitCode }))
    }
    context.log('system', `${kind} step ${position}/${deploy.steps.length} finished`)
  }

  return { ok: true, durationMs: now() - started }
}
