import { logger } from '#src/helpers/logger'
import { cronDueAt, nextCronRun, parseCron, previousCronRun } from '#src/shared/cron'

/**
 * When a workspace's jobs run, driven by the panel's 1 Hz tick in the host's local timezone.
 *
 * - **One run per occurrence**, decided from the occurrence, not the tick; a stall across several
 *   occurrences runs only the one due when it resumes.
 * - **An overlapping run is skipped**, not queued.
 * - **A missed occurrence runs once, at boot**, for the most recent one only, judged against the
 *   durable last run. A panel restarted in a loop does not replay.
 */

export interface JobSchedulerOptions {
  servers: () => readonly ScheduledEntry[]
  isRunning: (id: string) => boolean
  /** Starts one run and resolves when it ends. */
  run: (id: string, occurrence: number) => Promise<{ exitCode: number | null }>
  noteOverlap: (id: string, occurrence: number) => void
  /** When this job last ran, from **durable** history — the boot catch-up's only input. */
  lastRunAt: (id: string) => number | null
  onStateChange: () => void
}

export interface ScheduledEntry {
  id: string
  schedule?: string
  enabled: boolean
}

interface JobClock {
  /** The occurrence (epoch ms, floored to the minute) this job was last started for. */
  lastStartedFor: number | null
  lastRunAt: number | null
  lastExitCode: number | null
  lastOverlapAt: number | null
  /** Why this job's expression is unusable, so a standing typo is logged once, not every tick. */
  reportedProblem: string | null
  due: number | null
  /** Whether this job existed on the **first** tick: only such a job can have missed an occurrence. */
  seenAtBoot: boolean
}

export class JobScheduler {
  private readonly clocks = new Map<string, JobClock>()
  /** This minute's due occurrence per expression — cleared when the minute changes. */
  private dueBySchedule = new Map<string, number | null>()
  private dueMinute = -1
  private disposed = false
  private booted = false

  constructor(private readonly options: JobSchedulerOptions) {}

  clock(id: string): Readonly<JobClock> | undefined {
    return this.clocks.get(id)
  }

  /** One pass over every job: memory only, plus the history store once per job per boot. */
  tick(now = Date.now()): void {
    if (this.disposed)
      return
    const jobs = this.options.servers()
    // Drop clocks of removed jobs, so a renamed entry cannot inherit an occurrence and skip its first run.
    const known = new Set(jobs.map(job => job.id))
    for (const id of [...this.clocks.keys()]) {
      if (!known.has(id))
        this.clocks.delete(id)
    }

    for (const job of jobs) {
      if (!job.enabled)
        continue
      this.consider(job.id, job.schedule, now)
    }
    this.booted = true
  }

  private consider(id: string, schedule: string | undefined, now: number): void {
    const clock = this.clockFor(id)
    if (schedule === undefined) {
      this.reportOnce(clock, id, 'a job has no `schedule`')
      return
    }
    const parsed = parseCron(schedule)
    if (!parsed.ok) {
      this.reportOnce(clock, id, parsed.problem)
      return
    }

    // The answer cannot change within a minute, and a rare expression's look-back scan is expensive.
    const minute = Math.floor(now / 60_000)
    if (this.dueMinute !== minute) {
      this.dueMinute = minute
      this.dueBySchedule.clear()
    }
    let due: number | null
    if (this.dueBySchedule.has(schedule)) {
      due = this.dueBySchedule.get(schedule)!
    }
    else {
      due = previousCronRun(parsed.spec, new Date(now))
      this.dueBySchedule.set(schedule, due)
    }
    clock.due = due
    // No occurrence in the past year can still be valid (a leap day): a future one means nothing is due yet.
    if (due === null && nextCronRun(parsed.spec, new Date(now)) !== null) {
      clock.reportedProblem = null
      return
    }
    if (due === null) {
      // `null` is "not within the search limit", not proof of "never", so the message says what was checked.
      this.reportOnce(clock, id, `the schedule has no occurrence in the past year and none within eight years (${schedule}) — check it is not an impossible date like 31 April`)
      return
    }

    // Cleared only after both "nothing due" branches, or the un-runnable case re-logs every tick.
    clock.reportedProblem = null

    if (clock.lastStartedFor !== null && due <= clock.lastStartedFor)
      return

    // First sight of this job: one run is owed only if it existed at boot and the durable last run
    // predates this occurrence. A job declared while the panel is up owes nothing.
    if (clock.lastStartedFor === null) {
      const lastRun = clock.lastRunAt ?? this.options.lastRunAt(id)
      clock.lastRunAt = lastRun
      if (!clock.seenAtBoot || (lastRun !== null && lastRun >= due)) {
        clock.lastStartedFor = due
        return
      }
    }

    this.start(id, clock, due, now)
  }

  private start(id: string, clock: JobClock, occurrence: number, now: number): void {
    if (this.options.isRunning(id)) {
      clock.lastStartedFor = occurrence
      clock.lastOverlapAt = now
      this.options.noteOverlap(id, occurrence)
      this.options.onStateChange()
      logger.warn(`the scheduled run of job "${id}" was skipped: the previous run is still going`)
      return
    }

    clock.lastStartedFor = occurrence
    // Not awaited: the tick must return.
    void this.options
      .run(id, occurrence)
      .then((outcome) => {
        clock.lastRunAt = Date.now()
        clock.lastExitCode = outcome.exitCode
        this.options.onStateChange()
      })
      .catch((error: unknown) => {
        // An unhandled rejection ends Node 24.
        logger.error(`the scheduled run of job "${id}" failed unexpectedly`, error)
      })
  }

  /** `null` for a job that cannot run (no schedule, a broken one, a day that never occurs). */
  nextRunAt(schedule: string | undefined, from = Date.now()): number | null {
    if (schedule === undefined)
      return null
    const parsed = parseCron(schedule)
    return parsed.ok ? nextCronRun(parsed.spec, new Date(from)) : null
  }

  dueNow(schedule: string, now = Date.now()): boolean {
    const parsed = parseCron(schedule)
    return parsed.ok && cronDueAt(parsed.spec, new Date(now))
  }

  dispose(): void {
    this.disposed = true
    this.clocks.clear()
  }

  private clockFor(id: string): JobClock {
    const existing = this.clocks.get(id)
    if (existing !== undefined)
      return existing
    const clock: JobClock = { lastStartedFor: null, lastRunAt: null, lastExitCode: null, lastOverlapAt: null, reportedProblem: null, due: null, seenAtBoot: !this.booted }
    this.clocks.set(id, clock)
    return clock
  }

  /** A standing problem is logged when it appears and when it changes, not on every tick. */
  private reportOnce(clock: JobClock, id: string, problem: string): void {
    if (clock.reportedProblem === problem)
      return
    clock.reportedProblem = problem
    logger.warn(`job "${id}": ${problem}`)
  }
}
