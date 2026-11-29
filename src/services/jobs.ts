import type { ResolvedSpawn } from '#src/services/supervisor/entry'
import type { JobConfig, JobEntryView, LogLine, LogsConfig } from '#src/shared/contracts'
import path from 'node:path'
import process from 'node:process'
import { JobStore } from '#src/config/jobs'
import { logger } from '#src/helpers/logger'
import { projectDir, workspaceJobsLogsDir, workspaceJobsPath } from '#src/helpers/paths'
import { resolveRecord, resolveTemplates } from '#src/helpers/template'
import { resolveCommand, resolveCwd } from '#src/providers/process'
import { LogFiles } from '#src/services/log-files'
import { JobScheduler } from '#src/services/scheduler'
import { spawnJobRun, stopJobRun } from '#src/services/supervisor/job-run'
import { nextCronRun, parseCron } from '#src/shared/cron'

/**
 * A workspace's **jobs**: short-lived commands on cron schedules, whose exit code is the outcome. No
 * readiness wait, health probe, restart policy or nanny — a job has none of the service lifecycle.
 */

/** The `logs` defaults, spelled here so a service can be built with no settings store. */
const DEFAULT_JOB_LOGS: LogsConfig = { persist: true, maxBytes: 2_000_000, keep: 3 }

export interface JobRunRecord {
  startedAt: number
  endedAt: number | null
  exitCode: number | null
  signal: string | null
  cancelled: boolean
}

/** What the jobs service needs from the panel; nothing wider. */
export interface JobsServiceOptions {
  workspaceId: string
  /** Where the jobs file is; passed rather than via `HHOSTED_HOME`, since `dataRoot` is fixed at import. */
  file?: string
  /** The workspace's `logs` group; omitted, the contract's defaults. */
  logs?: () => LogsConfig
  /** The log directory; omitted, the workspace's own job-log directory. */
  logDir?: string
  onStateChange?: () => void
  /** A run finished: the caller records it in the workspace history and notifies on failure. */
  onRunFinished?: (job: JobConfig, record: JobRunRecord) => void
  /** Stored secret values for a job; only names in the job's `secretEnv` are ever passed (consent). */
  serverEnv?: (jobId: string) => Record<string, string>
}

/** Which of a job's declared names have a stored value — sorted, and **never** the values. */
function secretEnvSetFor(reader: ((jobId: string) => Record<string, string>) | undefined, job: JobConfig): string[] {
  if (reader === undefined || job.secretEnv.length === 0)
    return []
  const stored = reader(job.id)
  return job.secretEnv.filter(name => stored[name] !== undefined).sort()
}

export class JobsService {
  private readonly store: JobStore
  private readonly scheduler: JobScheduler
  /** One file per job id, in a directory of its own: job and server ids are separate namespaces. */
  private readonly logs: LogFiles
  /** One run in flight per job id. `cancelled` is a flag because two runs can share a `startedAt`. */
  private readonly running = new Map<string, { startedAt: number, cancelled: boolean, stop: () => Promise<void> }>()
  private readonly history = new Map<string, JobRunRecord>()
  private disposed = false

  constructor(private readonly options: JobsServiceOptions) {
    this.store = new JobStore(options.file ?? workspaceJobsPath(options.workspaceId))
    this.logs = new LogFiles(options.logDir ?? workspaceJobsLogsDir(options.workspaceId), () => options.logs?.() ?? DEFAULT_JOB_LOGS)
    this.scheduler = new JobScheduler({
      // Every job, enabled or not: the scheduler skips a disabled one itself.
      servers: () => this.store.listOrEmpty(),
      isRunning: id => this.running.has(id),
      run: async (id) => {
        const record = await this.run(id)
        return { exitCode: record?.exitCode ?? null }
      },
      noteOverlap: (id, occurrence) => {
        logger.warn(`job "${id}": skipped the run due at ${new Date(occurrence).toLocaleString()} — the previous one is still going`)
      },
      lastRunAt: id => this.history.get(id)?.endedAt ?? null,
      onStateChange: () => this.options.onStateChange?.(),
    })
  }

  list(): JobEntryView[] {
    const now = Date.now()
    return this.store.listOrEmpty().map((job) => {
      const record = this.history.get(job.id)
      const parsed = parseCron(job.schedule)
      return {
        id: job.id,
        ...(job.label === undefined || job.label === null ? {} : { label: job.label }),
        enabled: job.enabled,
        command: job.command,
        args: job.args,
        schedule: job.schedule,
        nextRunAt: parsed.ok ? nextCronRun(parsed.spec, new Date(now)) : null,
        ...(record?.endedAt === undefined || record?.endedAt === null ? {} : { lastRunAt: record.endedAt }),
        ...(record === undefined ? {} : { lastExitCode: record.exitCode }),
        running: this.running.has(job.id),
        // Names and which have a stored value; never the values.
        secretEnv: job.secretEnv,
        secretEnvSet: secretEnvSetFor(this.options.serverEnv, job),
        ...(job.timeoutMs === undefined ? {} : { timeoutMs: job.timeoutMs }),
        ...(job.cwd === undefined ? {} : { cwd: job.cwd }),
        ...(job.env === undefined ? {} : { env: job.env }),
        logPath: this.logPath(job.id),
      }
    })
  }

  get jobs(): JobStore {
    return this.store
  }

  /** The jobs file actually in use — a backup captures this, not a path re-derived from the id. */
  get path(): string {
    return this.store.path
  }

  get(id: string): JobConfig | null {
    return this.store.listOrEmpty().find(job => job.id === id) ?? null
  }

  /**
   * Runs a job now and resolves when it has ended. Never throws for a failed run (the exit code is the
   * outcome); `null` when the job is already running or does not exist.
   */
  async run(id: string): Promise<JobRunRecord | null> {
    if (this.disposed || this.running.has(id))
      return null
    const job = this.get(id)
    if (job === null)
      return null

    const startedAt = Date.now()
    let markStarted: () => void = () => undefined
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    const current = { startedAt, cancelled: false, stop: async () => {
      // Wait for the child to exist, so a stop in the first milliseconds is not a no-op.
      await started
      const child = this.children.get(id)
      if (child !== undefined)
        await stopJobRun(child)
    } }
    this.running.set(id, current)

    try {
      const spawned = spawnJobRun(this.resolve(job), {
        log: (stream, text) => this.log(id, stream, text),
        cancelled: () => current.cancelled,
        timeoutMs: job.timeoutMs,
      })
      this.children.set(id, spawned)
      markStarted()
      const outcome = await spawned.done
      const cancelled = current.cancelled
      const record: JobRunRecord = {
        startedAt,
        endedAt: Date.now(),
        exitCode: outcome.exitCode,
        signal: outcome.signal,
        cancelled,
      }
      this.history.set(id, record)
      this.options.onRunFinished?.(job, record)
      const seconds = Math.round(((record.endedAt ?? Date.now()) - startedAt) / 1000)
      this.log(id, 'system', cancelled
        ? 'run stopped'
        : outcome.exitCode === 0
          ? `run finished in ${seconds}s`
          : `run failed with exit code ${outcome.exitCode ?? outcome.signal ?? 'unknown'}`)
      // `LogFiles` batches on a 250 ms timer; flush so a caller reading the log next sees this run.
      this.logs.flush()
      return record
    }
    catch (error) {
      // A spawn that throws synchronously (an unusable command or cwd): a failed run, not a crash.
      const record: JobRunRecord = { startedAt, endedAt: Date.now(), exitCode: null, signal: null, cancelled: false }
      this.history.set(id, record)
      this.log(id, 'system', `run could not start: ${error instanceof Error ? error.message : String(error)}`)
      this.logs.flush()
      this.options.onRunFinished?.(job, record)
      return record
    }
    finally {
      this.children.delete(id)
      this.running.delete(id)
      this.options.onStateChange?.()
    }
  }

  private readonly children = new Map<string, { child: import('node:child_process').ChildProcess, done: Promise<unknown> }>()

  /** `false` when nothing was running. */
  async stop(id: string): Promise<boolean> {
    const running = this.running.get(id)
    if (running === undefined)
      return false
    running.cancelled = true
    await running.stop()
    return true
  }

  /** When an expression next comes due, for the servers view and the `ls` column. */
  nextRunAt(schedule: string | undefined): number | null {
    if (schedule === undefined)
      return null
    const parsed = parseCron(schedule)
    return parsed.ok ? nextCronRun(parsed.spec, new Date()) : null
  }

  /** One scheduler pass — the panel's own 1 Hz tick. */
  tick(now = Date.now()): void {
    if (this.disposed)
      return
    try {
      this.scheduler.tick(now)
    }
    catch (error) {
      // A broken jobs file must not take the tick loop (and every other workspace) down with it.
      logger.error(`workspace "${this.options.workspaceId}": the jobs file could not be read`, error)
    }
  }

  dispose(): void {
    this.disposed = true
    this.scheduler.dispose()
    // Write the still-buffered lines of a run that just ended.
    this.logs.dispose()
    for (const running of this.running.values())
      void running.stop().catch(() => undefined)
  }

  /** A job's own env and argv: no `port`, `bind` or `envFile`, so only the template vars it can have. */
  private resolve(job: JobConfig): ResolvedSpawn {
    const cwd = resolveCwd(job.cwd)
    const vars = {
      id: job.id,
      label: job.label ?? job.id,
      cwd,
      projectDir,
      dataRoot: process.env.HHOSTED_HOME ?? '',
      home: process.env.HOME ?? '',
    }
    const args = resolveTemplates(job.args, vars)
    const env: Record<string, string> = { ...process.env as Record<string, string>, ...resolveRecord(job.env, vars) }
    // The declared secrets and nothing else from the store — the same consent rule as a server's spawn.
    if (job.secretEnv.length > 0 && this.options.serverEnv !== undefined) {
      const stored = this.options.serverEnv(job.id)
      for (const name of job.secretEnv) {
        if (stored[name] !== undefined)
          env[name] = stored[name]
      }
    }
    return {
      command: resolveCommand(job.command, cwd, projectDir),
      args,
      cwd,
      env,
      loggedArgs: resolveTemplates(job.args, vars),
    }
  }

  /** Output goes to the job's own file; only the system lines also go to the panel log. */
  private log(id: string, stream: 'stdout' | 'stderr' | 'system', text: string): void {
    this.logs.append(id, { ts: Date.now(), stream, text })
    if (stream === 'system')
      logger.info(`job "${id}": ${text}`)
  }

  /** A job's own log, newest last. */
  async readLog(id: string, tail: number): Promise<LogLine[]> {
    return await this.logs.readTail(id, tail)
  }

  logInfo(id: string): { enabled: boolean, sizeBytes: number, files: Array<{ name: string, sizeBytes: number }>, directory: string } {
    return { ...this.logs.info(id), directory: this.logs.directory }
  }

  /** The path a person would open on disk, whether or not a run has written one yet. */
  logPath(id: string): string {
    return path.join(this.logs.directory, `${id}.log`)
  }

  clearLog(id: string): void {
    this.logs.clear(id)
  }
}
