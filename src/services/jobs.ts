import type { JobEntry } from '#src/config/jobs'
import type { JobRunHandle } from '#src/services/supervisor/job-run'
import type { ActionOrigin, JobConfig, JobCreate, JobEntryView, JobRun, JobRunDetail, JobTrigger, LogLine, LogsConfig } from '#src/shared/contracts'
import { randomBytes } from 'node:crypto'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { JobStore } from '#src/config/jobs'
import { ConfigError } from '#src/config/settings'
import { logger } from '#src/helpers/logger'
import { dataRoot, projectDir, workspaceJobsLogsDir, workspaceJobsPath, workspaceStateDir } from '#src/helpers/paths'
import { resolveRecord, resolveTemplates } from '#src/helpers/template'
import { resolveCommand, resolveCwd } from '#src/providers/process'
import { ConfigWatch } from '#src/services/config-watch'
import { JobRunLedger } from '#src/services/job-ledger'
import { LogFiles } from '#src/services/log-files'
import { JobScheduler } from '#src/services/scheduler'
import { spawnJobRun, stopJobRun } from '#src/services/supervisor/job-run'
import { jobSchema } from '#src/shared/contracts'
import { nextCronRun, parseCron } from '#src/shared/cron'
import { errorMessage } from '#src/shared/error-message'
import { formatClock, formatDuration } from '#src/shared/ui-format'

/**
 * A workspace's **jobs**: short-lived commands run manually or on a schedule, whose exit code is the outcome. No
 * readiness wait, health probe, restart policy or nanny — a job has none of the service lifecycle.
 * Every change to a job goes through here, so the state frame and the scheduler see it at once.
 */

/** The `logs` defaults, spelled here so a service can be built with no settings store. */
const DEFAULT_JOB_LOGS: LogsConfig = { persist: true, maxBytes: 2_000_000, keep: 3 }
/** How long a removal or a panel stop waits for a run to end before going ahead. */
const STOP_DEADLINE_MS = 10_000
/** Lines read back for one run's output; older lines of a very chatty run are left out. */
const RUN_LINES = 5000

const TRIGGER_WORDS: Record<JobTrigger, string> = {
  'schedule': 'on schedule',
  'manual': 'by hand',
  'catch-up': 'catching up a run missed while the panel was down',
}

export interface JobsServiceOptions {
  workspaceId: string
  /** Where the jobs file is; passed rather than via `HHOSTED_HOME`, since `dataRoot` is fixed at import. */
  file?: string
  /** The workspace's `logs` group; omitted, the contract's defaults. `persist` is ignored: a job's output is always kept. */
  logs?: () => LogsConfig
  /** The log directory; omitted, the workspace's own job-log directory. */
  logDir?: string
  /** Where each job's run history lives; omitted, `<workspace>/.state/jobs`. */
  stateDir?: string
  /** Watch the jobs file for hand edits (default `true`). */
  watch?: boolean
  onStateChange?: () => void
  /** A run ended: the caller notifies on failure. */
  onRunFinished?: (job: JobConfig, run: JobRun) => void
  /** A job's stored secret values (only names in its `secretEnv` are ever used — consent), and their removal. */
  secrets?: { read: (jobId: string) => Record<string, string>, forget: (jobId: string) => void }
}

export type StartResult
  = | { ok: true, runId: string, finished: Promise<JobRun> }
    | { ok: false, reason: 'unknown' | 'running' | 'stopped' }

interface ActiveRun {
  run: JobRun
  job: JobConfig
  handle: JobRunHandle | null
  /** Why the run is being ended: a person's stop, or the panel shutting down. */
  stopping: 'stop' | 'shutdown' | null
  finished: Promise<JobRun>
}

export class JobsService {
  private readonly store: JobStore
  private readonly ledger: JobRunLedger
  private readonly scheduler: JobScheduler
  /** One file per job id, in a directory of its own: job and server ids are separate namespaces. */
  private readonly logs: LogFiles
  private readonly watch: ConfigWatch | null
  private readonly running = new Map<string, ActiveRun>()
  /** `nextRunAt` per expression, recomputed when the minute changes: the view is built every second. */
  private nextBySchedule = new Map<string, number | null>()
  private nextMinute = -1
  private reportedFileError: string | null = null
  private disposed = false

  constructor(private readonly options: JobsServiceOptions) {
    this.store = new JobStore(options.file ?? workspaceJobsPath(options.workspaceId))
    this.ledger = new JobRunLedger(options.stateDir ?? path.join(workspaceStateDir(options.workspaceId), 'jobs'))
    this.logs = new LogFiles(options.logDir ?? workspaceJobsLogsDir(options.workspaceId), () => ({ ...(options.logs?.() ?? DEFAULT_JOB_LOGS), persist: true }))
    this.scheduler = new JobScheduler({
      jobs: () => this.store.list(),
      isRunning: id => this.running.has(id),
      start: (id, trigger, occurrence) => {
        this.start(id, trigger, occurrence)
      },
      skipped: (id, occurrence) => {
        const current = this.running.get(id)?.run.runId ?? 'the previous run'
        this.log(id, 'system', `skipped the run due at ${formatClock(occurrence)}: ${current} is still going`)
      },
      lastStartedAt: id => this.ledger.latest(id)?.startedAt ?? null,
    })
    this.reportFileError()
    this.watch = options.watch === false
      ? null
      : new ConfigWatch({ file: this.store.path, onChange: () => this.reload(), onError: error => logger.warn(`cannot watch ${path.basename(this.store.path)}: ${errorMessage(error)}`) })
    this.watch?.start()
  }

  /** The jobs file actually in use — a backup captures this, not a path re-derived from the id. */
  get path(): string {
    return this.store.path
  }

  /** The jobs file itself and what changed in it, for undoing a change. */
  get config(): Pick<JobStore, 'changeLog' | 'document'> {
    return this.store
  }

  /** Why the jobs file cannot be read as a whole; `null` when it can. */
  get fileError(): string | null {
    return this.store.read().fileError
  }

  /** Every entry, broken ones included, from memory: the state frame calls this every second. */
  list(now = Date.now()): JobEntryView[] {
    return this.store.read().entries.map(entry => this.view(entry, now))
  }

  viewOf(id: string): JobEntryView | null {
    const entry = this.store.read().entries.find(candidate => (candidate.ok ? candidate.job.id : candidate.id) === id)
    return entry === undefined ? null : this.view(entry, Date.now())
  }

  /** A runnable job, or `null` (unknown or broken). */
  get(id: string): JobConfig | null {
    return this.store.get(id)
  }

  /** Whether the file has an entry with this id, runnable or not. */
  has(id: string): boolean {
    return this.viewOf(id) !== null
  }

  /** Re-reads the jobs file if it changed on disk (a hand edit, a restore). */
  reload(): void {
    if (this.disposed)
      return
    if (this.store.refresh()) {
      this.reportFileError()
      this.changed()
    }
  }

  create(input: JobCreate): JobEntryView {
    // The schema's defaults fill what the caller omitted, so the stored entry is complete.
    const entry = jobSchema(input)
    if (entry instanceof type.errors)
      throw new ConfigError(entry.summary, 'INVALID_JOB')
    this.store.add(entry)
    this.changed()
    return this.viewOf(entry.id)!
  }

  /** `null` when no job has the id. */
  update(id: string, patch: Record<string, unknown>): JobEntryView | null {
    if (this.store.update(id, patch) === null)
      return null
    this.changed()
    return this.viewOf(id)
  }

  /**
   * Removes a job and everything kept under its id: a run in flight is stopped first (bounded), then
   * the entry, its run history, its log and its stored secrets go, so a re-declared id starts clean.
   */
  async remove(id: string): Promise<boolean> {
    if (!this.has(id))
      return false
    await this.stopWithin(id, 'stop', STOP_DEADLINE_MS)
    if (!this.store.remove(id))
      return false
    this.ledger.forget(id)
    this.logs.clear(id)
    this.options.secrets?.forget(id)
    this.changed()
    return true
  }

  /** Starts a run now and answers at once; `finished` resolves (never rejects) when it ends. */
  start(id: string, trigger: JobTrigger = 'manual', scheduledFor?: number, origin?: ActionOrigin): StartResult {
    if (this.disposed)
      return { ok: false, reason: 'stopped' }
    const job = this.get(id)
    if (job === null)
      return { ok: false, reason: 'unknown' }
    if (this.running.has(id))
      return { ok: false, reason: 'running' }

    const startedAt = Date.now()
    const run: JobRun = {
      runId: `${startedAt.toString(36)}${randomBytes(2).toString('hex')}`,
      trigger,
      ...(scheduledFor === undefined ? {} : { scheduledFor }),
      ...origin,
      startedAt,
      endedAt: null,
      outcome: 'running',
      exitCode: null,
      signal: null,
    }
    const active: ActiveRun = { run, job, handle: null, stopping: null, finished: Promise.resolve(run) }
    this.running.set(id, active)
    this.ledger.record(id, run)
    this.log(id, 'system', `run ${run.runId} started (${TRIGGER_WORDS[trigger]})`, startedAt)
    active.finished = this.execute(active)
    this.changed()
    return { ok: true, runId: run.runId, finished: active.finished }
  }

  /** Starts a run and waits for it; `null` when it could not start. For tests and the CLI's wait. */
  async run(id: string, trigger: JobTrigger = 'manual'): Promise<JobRun | null> {
    const started = this.start(id, trigger)
    return started.ok ? await started.finished : null
  }

  /** Ends the run in flight; `false` when nothing was running. */
  async stop(id: string): Promise<boolean> {
    return await this.stopWithin(id, 'stop', null)
  }

  isRunning(id: string): boolean {
    return this.running.has(id)
  }

  /** A job's runs, newest first. */
  runs(id: string): JobRun[] {
    return this.ledger.runs(id)
  }

  /** One run and the lines bounded by its supervisor markers. */
  async runDetail(id: string, runId: string): Promise<JobRunDetail | null> {
    const run = this.ledger.run(id, runId)
    if (run === null)
      return null
    this.logs.flush()
    const tail = await this.logs.readTail(id, RUN_LINES)
    // Cut at the run's own start and end lines, not by time: a run ending and the next one starting
    // in the same millisecond would otherwise share lines. One run per job at a time, appended in order.
    const marker = `run ${run.runId} `
    const start = tail.findIndex(line => line.stream === 'system' && line.text.startsWith(`${marker}started`))
    if (start < 0) {
      // The retry may own the entire tail. Only an end marker identifies a completed run here.
      const end = tail.findIndex(line => line.stream === 'system' && line.text.startsWith(marker))
      if (end >= 0)
        return { run, lines: tail.slice(0, end + 1), truncated: true }
      if (this.running.get(id)?.run.runId === runId && tail.length === RUN_LINES && tail.every(line => line.ts >= run.startedAt))
        return { run, lines: tail, truncated: true }
      return { run, lines: [] }
    }
    // An interrupted run can lack an end marker. Stop before the next run starts.
    const next = tail.findIndex((line, index) => index > start && line.stream === 'system' && line.text.startsWith('run '))
    const until = next < 0 ? tail.length : tail[next]!.text.startsWith(marker) ? next + 1 : next
    return { run, lines: tail.slice(start, until) }
  }

  /** A job's own log, newest last. */
  async readLog(id: string, tail: number): Promise<LogLine[]> {
    this.logs.flush()
    return await this.logs.readTail(id, tail)
  }

  logInfo(id: string): { enabled: boolean, sizeBytes: number, files: Array<{ name: string, sizeBytes: number }>, directory: string } {
    return { ...this.logs.info(id), directory: this.logs.directory }
  }

  /** The path a person would open on disk, whether or not a run has written one yet. */
  logPath(id: string): string {
    return path.join(this.logs.directory, `${id}.log`)
  }

  /** One scheduler pass — the panel's own 1 Hz tick. */
  tick(now = Date.now()): void {
    if (this.disposed)
      return
    try {
      this.scheduler.tick(now)
    }
    catch (error) {
      // A job must never take the tick loop (and every other workspace) down with it.
      logger.error(`workspace "${this.options.workspaceId}": the job scheduler failed`, error)
    }
  }

  /** Stops every run (bounded), then closes the logs: a run's last lines are written before they close. */
  async shutdown(deadlineMs = STOP_DEADLINE_MS): Promise<void> {
    if (this.disposed)
      return
    this.disposed = true
    this.scheduler.dispose()
    this.watch?.dispose()
    await Promise.all([...this.running.keys()].map(id => this.stopWithin(id, 'shutdown', deadlineMs)))
    this.logs.dispose()
  }

  /** The synchronous fallback when `shutdown` was not awaited: runs are signalled, not waited for. */
  dispose(): void {
    if (this.disposed)
      return
    void this.shutdown(0).catch(() => undefined)
  }

  private async stopWithin(id: string, why: 'stop' | 'shutdown', deadlineMs: number | null): Promise<boolean> {
    const active = this.running.get(id)
    if (active === undefined)
      return false
    active.stopping ??= why
    const stopping = (async () => {
      if (active.handle !== null)
        await stopJobRun(active.handle).catch(() => undefined)
      await active.finished
    })()
    if (deadlineMs === null) {
      await stopping
    }
    else {
      let timer: NodeJS.Timeout | undefined
      await Promise.race([stopping, new Promise<void>((resolve) => {
        timer = setTimeout(resolve, deadlineMs)
        timer.unref()
      })])
      clearTimeout(timer)
    }
    return true
  }

  private async execute(active: ActiveRun): Promise<JobRun> {
    const { job, run } = active
    let exit: { exitCode: number | null, signal: string | null, spawnError?: string }
    try {
      active.handle = spawnJobRun(this.resolve(job), {
        log: (stream, text) => this.log(job.id, stream, text),
        timeoutMs: job.timeoutSeconds * 1000,
      })
      exit = await active.handle.done
    }
    catch (error) {
      // A spawn that throws synchronously (an unusable command or cwd): a failed run, not a crash.
      exit = { exitCode: null, signal: null, spawnError: errorMessage(error) }
    }

    const endedAt = Math.max(Date.now(), run.startedAt)
    const outcome: JobRun['outcome'] = exit.spawnError !== undefined
      ? 'spawn-error'
      : active.stopping === 'shutdown'
        ? 'interrupted'
        : active.stopping === 'stop'
          ? 'cancelled'
          : active.handle?.timedOut() === true
            ? 'timeout'
            : exit.exitCode === 0 ? 'ok' : 'failed'
    const finished: JobRun = {
      ...run,
      endedAt,
      outcome,
      exitCode: exit.exitCode,
      signal: exit.signal,
      ...(exit.spawnError === undefined ? {} : { error: exit.spawnError }),
    }
    this.log(job.id, 'system', endLine(finished, job), endedAt)
    // `LogFiles` batches on a timer; flush so a reader of this run sees all of it.
    this.logs.flush()
    this.ledger.record(job.id, finished)
    this.running.delete(job.id)
    try {
      this.options.onRunFinished?.(job, finished)
    }
    catch (error) {
      logger.error(`job "${job.id}": reporting the finished run failed`, error)
    }
    this.changed()
    return finished
  }

  private view(entry: JobEntry, now: number): JobEntryView {
    if (!entry.ok) {
      const raw = entry.raw
      return {
        id: entry.id,
        enabled: raw.enabled !== false,
        command: typeof raw.command === 'string' ? raw.command : '',
        args: Array.isArray(raw.args) ? raw.args.filter((arg): arg is string => typeof arg === 'string') : [],
        schedule: typeof raw.schedule === 'string' ? raw.schedule : '',
        nextRunAt: null,
        running: this.running.has(entry.id),
        problem: entry.problem,
        ...this.history(entry.id),
      }
    }
    const job = entry.job
    const active = this.running.get(job.id)
    return {
      id: job.id,
      ...(job.label === undefined || job.label === null ? {} : { label: job.label }),
      ...(job.description === undefined ? {} : { description: job.description }),
      enabled: job.enabled,
      command: job.command,
      args: job.args,
      schedule: job.schedule,
      nextRunAt: job.enabled && job.schedule !== '' ? this.nextRunAt(job.schedule, now) : null,
      running: active !== undefined,
      ...(active === undefined ? {} : { current: { runId: active.run.runId, startedAt: active.run.startedAt, trigger: active.run.trigger } }),
      ...this.history(job.id),
      // Names and which have a stored value; never the values.
      secretEnv: job.secretEnv,
      secretEnvSet: this.secretEnvSet(job),
      timeoutSeconds: job.timeoutSeconds,
      catchUp: job.catchUp,
      cwd: job.cwd,
      env: job.env,
      logPath: this.logPath(job.id),
    }
  }

  private history(id: string): Pick<JobEntryView, 'last' | 'lastRunAt' | 'lastExitCode'> {
    const last = this.ledger.latestFinished(id)
    if (last === null)
      return {}
    // A run the panel never saw end has no end time, but it is still the job's last run.
    const ended = last.endedAt
    return {
      last: {
        runId: last.runId,
        outcome: last.outcome,
        exitCode: last.exitCode,
        signal: last.signal,
        startedAt: last.startedAt,
        ...(ended === null ? {} : { endedAt: ended, durationMs: ended - last.startedAt }),
      },
      ...(ended === null ? {} : { lastRunAt: ended }),
      lastExitCode: last.exitCode,
    }
  }

  private nextRunAt(schedule: string, now: number): number | null {
    const minute = Math.floor(now / 60_000)
    if (minute !== this.nextMinute) {
      this.nextMinute = minute
      this.nextBySchedule = new Map()
    }
    if (!this.nextBySchedule.has(schedule)) {
      const parsed = parseCron(schedule)
      this.nextBySchedule.set(schedule, parsed.ok ? nextCronRun(parsed.spec, new Date(now)) : null)
    }
    return this.nextBySchedule.get(schedule)!
  }

  /** Which of a job's declared names have a stored value — sorted, and **never** the values. */
  private secretEnvSet(job: JobConfig): string[] {
    if (this.options.secrets === undefined || job.secretEnv.length === 0)
      return []
    const stored = this.options.secrets.read(job.id)
    return job.secretEnv.filter(name => stored[name] !== undefined).sort()
  }

  /** A job's own env and argv: no `port`, `bind` or `envFile`, so only the template vars it can have. */
  private resolve(job: JobConfig): { command: string, args: string[], cwd: string, env: Record<string, string> } {
    const cwd = resolveCwd(job.cwd)
    const vars = {
      id: job.id,
      label: job.label ?? job.id,
      cwd,
      projectDir,
      dataRoot,
      home: os.homedir(),
    }
    const env: Record<string, string> = { ...process.env as Record<string, string>, ...resolveRecord(job.env, vars) }
    // The declared secrets and nothing else from the store — the same consent rule as a server's spawn.
    if (job.secretEnv.length > 0 && this.options.secrets !== undefined) {
      const stored = this.options.secrets.read(job.id)
      for (const name of job.secretEnv) {
        if (stored[name] !== undefined)
          env[name] = stored[name]
      }
    }
    return { command: resolveCommand(job.command, cwd, projectDir), args: resolveTemplates(job.args, vars), cwd, env }
  }

  /** Output goes to the job's own file; only the system lines also go to the panel log. */
  private log(id: string, stream: 'stdout' | 'stderr' | 'system', text: string, ts = Date.now()): void {
    this.logs.append(id, { ts, stream, text })
    if (stream === 'system')
      logger.info(`job "${id}": ${text}`)
  }

  /** A file that cannot be read is logged when it breaks and when its reason changes, not every tick. */
  private reportFileError(): void {
    const error = this.store.read().fileError
    if (error !== null && error !== this.reportedFileError)
      logger.error(`workspace "${this.options.workspaceId}": ${error} — no job in it runs until it is fixed`)
    this.reportedFileError = error
  }

  /** Something the view shows changed outside this service (a job's stored secrets). */
  notifyChanged(): void {
    this.changed()
  }

  private changed(): void {
    this.options.onStateChange?.()
  }
}

function endLine(run: JobRun, job: JobConfig): string {
  const took = formatDuration((run.endedAt ?? run.startedAt) - run.startedAt)
  switch (run.outcome) {
    case 'ok':
      return `run ${run.runId} finished in ${took}`
    case 'timeout':
      return `run ${run.runId} timed out: it was still going after ${formatDuration(job.timeoutSeconds * 1000)}`
    case 'cancelled':
      return `run ${run.runId} stopped after ${took}`
    case 'interrupted':
      return `run ${run.runId} ended after ${took}: the panel stopped`
    case 'spawn-error':
      return `run ${run.runId} could not start: ${run.error ?? 'unknown error'}`
    default:
      return `run ${run.runId} failed after ${took}: ${run.signal === null ? `exit code ${run.exitCode ?? 'unknown'}` : `killed by ${run.signal}`}`
  }
}
