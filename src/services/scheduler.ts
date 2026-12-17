import { logger } from '#src/helpers/logger'
import { nextCronRun, parseCron, previousCronRun } from '#src/shared/cron'

/**
 * When a workspace's jobs run, driven by the panel's 1 Hz tick in the host's local timezone.
 *
 * - **One run per occurrence**, decided from the occurrence, not the tick; a stall across several
 *   occurrences runs only the one due when it resumes.
 * - **An overlapping run is skipped**, not queued.
 * - **Only the boot catch-up runs a past occurrence**: on the first tick, a `catchUp` job whose
 *   durable last run predates its most recent occurrence runs that one, once. A job first seen later
 *   — declared, re-enabled, or given a new schedule — waits for its next occurrence.
 */

export interface ScheduledJob {
  id: string
  schedule: string
  enabled: boolean
  catchUp: boolean
}

export interface JobSchedulerOptions {
  /** The runnable jobs; a broken entry is not listed. */
  jobs: () => readonly ScheduledJob[]
  isRunning: (id: string) => boolean
  /** Starts one run; it is not awaited. */
  start: (id: string, trigger: 'schedule' | 'catch-up', occurrence: number) => void
  /** An occurrence came due while the previous run was still going. */
  skipped: (id: string, occurrence: number) => void
  /** When this job last started, from its **durable** run history; `null` when it never ran. */
  lastStartedAt: (id: string) => number | null
}

interface JobClock {
  /** The schedule this clock follows: a new one is a first sight. */
  schedule: string
  /** The occurrence (epoch ms) this job was last started for, or skipped, or found already covered. */
  coveredUntil: number
  /** Why this job's expression cannot come due, so a standing problem is logged once. */
  reportedProblem: string | null
  /** The minute the look-ahead last ran: it scans years, so at most once a minute. */
  checkedMinute: number
}

export class JobScheduler {
  private readonly clocks = new Map<string, JobClock>()
  /** This minute's due occurrence per expression — cleared when the minute changes. */
  private dueBySchedule = new Map<string, number | null>()
  private dueMinute = -1
  private disposed = false
  private booted = false

  constructor(private readonly options: JobSchedulerOptions) {}

  /** One pass over every job, from memory. */
  tick(now = Date.now()): void {
    if (this.disposed)
      return
    const booting = !this.booted
    // Set first: a job that throws below must not make every later sight look like boot.
    this.booted = true
    const jobs = this.options.jobs()
    const seen = new Set<string>()
    for (const job of jobs) {
      // A manual-only or disabled job has no clock, so enabling it again is a first sight.
      if (!job.enabled || job.schedule === '')
        continue
      seen.add(job.id)
      this.consider(job, now, booting)
    }
    // A removed, broken or disabled job forgets its clock.
    for (const id of [...this.clocks.keys()]) {
      if (!seen.has(id))
        this.clocks.delete(id)
    }
  }

  dispose(): void {
    this.disposed = true
    this.clocks.clear()
  }

  private consider(job: ScheduledJob, now: number, booting: boolean): void {
    let clock = this.clocks.get(job.id)
    if (clock !== undefined && clock.schedule !== job.schedule)
      clock = undefined

    const due = this.dueAt(job.schedule, now)
    if (due === 'invalid')
      return
    const firstSight = clock === undefined
    if (clock === undefined) {
      // Whatever is due at first sight is covered: only the boot catch-up below may run it.
      clock = { schedule: job.schedule, coveredUntil: due ?? Number.NEGATIVE_INFINITY, reportedProblem: null, checkedMinute: -1 }
      this.clocks.set(job.id, clock)
    }

    if (due === null) {
      this.reportUnreachable(job, clock, now)
      return
    }
    clock.reportedProblem = null
    if (firstSight) {
      // Never ran means nothing was missed: an upgrade or a fresh declaration does not fire at boot.
      const last = booting && job.catchUp ? this.options.lastStartedAt(job.id) : null
      if (last !== null && last < due)
        this.fire(job.id, clock, 'catch-up', due)
      return
    }
    if (due > clock.coveredUntil)
      this.fire(job.id, clock, 'schedule', due)
  }

  /** The most recent occurrence at or before `now`; the answer cannot change within a minute. */
  private dueAt(schedule: string, now: number): number | null | 'invalid' {
    const minute = Math.floor(now / 60_000)
    if (this.dueMinute !== minute) {
      this.dueMinute = minute
      this.dueBySchedule.clear()
    }
    if (this.dueBySchedule.has(schedule))
      return this.dueBySchedule.get(schedule)!
    const parsed = parseCron(schedule)
    if (!parsed.ok)
      return 'invalid'
    const due = previousCronRun(parsed.spec, new Date(now))
    this.dueBySchedule.set(schedule, due)
    return due
  }

  private fire(id: string, clock: JobClock, trigger: 'schedule' | 'catch-up', occurrence: number): void {
    clock.coveredUntil = occurrence
    if (this.options.isRunning(id)) {
      this.options.skipped(id, occurrence)
      return
    }
    this.options.start(id, trigger, occurrence)
  }

  /** No occurrence in the past year: fine while one is ahead (a leap day), a problem when none is. */
  private reportUnreachable(job: ScheduledJob, clock: JobClock, now: number): void {
    const minute = Math.floor(now / 60_000)
    if (clock.checkedMinute === minute)
      return
    clock.checkedMinute = minute
    const parsed = parseCron(job.schedule)
    if (!parsed.ok || nextCronRun(parsed.spec, new Date(now)) !== null) {
      clock.reportedProblem = null
      return
    }
    // `null` is "not within the search limit", not proof of "never", so the message says what was checked.
    const problem = `the schedule has no occurrence in the past year and none within eight years (${job.schedule}) — check it is not an impossible date like 31 April`
    if (clock.reportedProblem === problem)
      return
    clock.reportedProblem = problem
    logger.warn(`job "${job.id}": ${problem}`)
  }
}
