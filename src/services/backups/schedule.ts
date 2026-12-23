import type { ArchiveStore } from '#src/services/backups/archives'
import type { BackupOutcome } from '#src/services/backups/capture'
import type { OffsiteCopies } from '#src/services/backups/offsite'
import type { BackupsConfig } from '#src/shared/contracts'
import { logger } from '#src/helpers/logger'
import { restoreLockHolder } from '#src/helpers/restore-lock'
import { isAutomatic } from '#src/services/backups/archives'
import { scopeSelection } from '#src/shared/backup-scope'
import { errorMessage } from '#src/shared/error-message'

/** Hears how each scheduled pass ended. `BackupAlerts` turns it into one message per change of state. */
export interface ScheduleReporter {
  /**
   * How one part stands: `reason` is why it fails, `null` that it works. Saying the same again is fine.
   * `archive` is the scheduled pass on this machine; each part is tracked on its own.
   */
  report: (part: string, reason: string | null) => void
  /** Drops one part without a message, or every part when none is named: it is no longer scheduled. */
  forget: (part?: string) => void
}

/** When an automatic archive is due, how the last pass ended, and what is told about it. */
export class BackupSchedule {
  /** One scheduled pass at a time: a slow archive must not stack up behind itself. */
  private running = false
  private disposed = false
  /** When this instance last attempted an automatic pass; bounds retries of a pass that wrote nothing. */
  private lastAttemptAt: number | null = null
  /** Logs a pass deferred by a running restore once, not on every tick. */
  private deferredForRestore = false
  /** Why the most recent scheduled pass failed, cleared by the next that works. */
  private scheduleError: { message: string, at: number } | null = null
  private copyResumed = false

  constructor(
    private readonly archives: ArchiveStore,
    private readonly offsite: OffsiteCopies,
    private readonly options: {
      dataRoot: string
      getConfig: () => BackupsConfig
      reporter?: ScheduleReporter
      /** The stored password for scheduled archives; read only when one is about to be written. */
      getPassword?: () => string | null
      create: (options: { password?: string, include?: string[], exclude?: string[], automatic: true }) => Promise<BackupOutcome>
    },
  ) {}

  /** Why the most recent pass failed, or `null`. */
  get error(): { message: string, at: number } | null {
    return this.scheduleError
  }

  dispose(): void {
    this.disposed = true
  }

  /** Runs one scheduled pass when it is due: cheap on every panel tick, never blocking, never two at once. */
  tick(now = Date.now()): void {
    if (this.disposed || this.running)
      return
    const config = this.options.getConfig()
    if (!config.enabled || config.schedule.intervalMs <= 0) {
      this.options.reporter?.forget()
      return
    }
    this.reportCopies(config)
    this.resumeCopy(config)

    // The newest archive is the durable clock; the last attempt bounds a pass that wrote none.
    const last = this.archives.lastAutomatic()
    const latest = last === null ? this.lastAttemptAt : Math.max(last, this.lastAttemptAt ?? 0)
    if (latest !== null && now - latest < config.schedule.intervalMs)
      return

    // A pass now would capture a half-restored tree; wait for the restore, without spending the attempt.
    const restoring = restoreLockHolder(this.options.dataRoot)
    if (restoring !== null) {
      if (!this.deferredForRestore)
        logger.info(`the scheduled backup is waiting for the restore that is running (pid ${restoring.pid})`)
      this.deferredForRestore = true
      return
    }
    this.deferredForRestore = false

    this.running = true
    this.lastAttemptAt = now
    // The configured scope; omitted is the full default. A scope that lost everything meets `create`'s
    // "nothing was selected" refusal, so it shows on the page instead of writing empty archives.
    void this.createScheduled(config)
      .then((result) => {
        // Remembered for the page: a silent failure looks like a schedule not yet due.
        if (result.ok) {
          this.scheduleError = null
          this.options.reporter?.report('archive', null)
          for (const warning of result.warnings ?? [])
            logger.warn('the scheduled backup', warning)
          return
        }
        this.scheduleError = { message: result.error ?? 'the scheduled backup failed', at: Date.now() }
        this.options.reporter?.report('archive', result.publicError ?? this.scheduleError.message)
        logger.warn('the scheduled backup failed', result.error)
      })
      .catch((error: unknown) => {
        this.scheduleError = { message: errorMessage(error), at: Date.now() }
        this.options.reporter?.report('archive', this.scheduleError.message)
        logger.error('the scheduled backup failed', error)
      })
      .finally(() => {
        this.running = false
      })
  }

  /** Sends the newest automatic archive again when the panel stopped before its copy ended. Once per start. */
  private resumeCopy(config: BackupsConfig): void {
    if (this.copyResumed || config.offsite?.enabled !== true)
      return
    this.copyResumed = true
    const newest = this.archives.scan().find(isAutomatic)
    if (newest === undefined || !this.offsite.interrupted(newest.name))
      return
    // Whether it is encrypted is read from the archive, and decides if it may leave.
    void this.archives.refresh().then(() => {
      const file = this.archives.resolve(newest.name)
      if (file !== null)
        this.offsite.submit({ name: newest.name, file, encrypted: this.archives.isEncrypted(newest.name), automatic: true })
    }).catch((error: unknown) => logger.warn(`the interrupted off-site copy was not sent again: ${errorMessage(error)}`))
  }

  /** Read from the stored state on every tick, so a failure no message got out for is told after a restart too. */
  private reportCopies(config: BackupsConfig): void {
    const reporter = this.options.reporter
    if (config.offsite?.enabled !== true) {
      reporter?.forget('off-site copy')
      return
    }
    const failing = this.offsite.view().failing
    // Never the stored reason: it can quote what the command printed, and this leaves the machine.
    reporter?.report('off-site copy', failing === undefined ? null : `${failing.archive} was not copied off this machine; Global settings → Backups says why`)
  }

  /** One scheduled archive. A missing password fails the pass: it never falls back to a plain archive. */
  private async createScheduled(config: BackupsConfig): Promise<BackupOutcome> {
    const encrypt = config.schedule.encrypt === true
    const password = encrypt ? this.options.getPassword?.() ?? null : null
    if (encrypt && password === null)
      return { ok: false, error: 'automatic backups are set to be encrypted, but no backup password is stored on this machine — set it again in Global settings → Backups' }
    return await this.options.create({ automatic: true, ...(password === null ? {} : { password }), ...scopeSelection(config.schedule.scope) })
  }
}
