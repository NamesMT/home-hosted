import type { BackupOutcome } from '#src/services/backups/capture'
import type { RestoreHooks } from '#src/services/backups/restore'
import type { RestoreCommandOptions } from '#src/services/backups/restore-plan'
import type { ScheduleReporter } from '#src/services/backups/schedule'
import type { BackupSources } from '#src/services/backups/sources'
import type { BackupFile, BackupsConfig, BackupSelection, BackupsView, BackupTest, RestorePlan } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { copyTree } from '#src/helpers/copy-tree'
import { acquireRestoreLock } from '#src/helpers/restore-lock'
import { createZip } from '#src/providers/archive'
import { archiveName, ArchiveStore, isAutomatic } from '#src/services/backups/archives'
import { captureSelection } from '#src/services/backups/capture'
import { backupEntries } from '#src/services/backups/entries'
import { OffsiteCopies } from '#src/services/backups/offsite'
import { restoreArchive } from '#src/services/backups/restore'
import { pruneArchives, stagingDirName, sweepStaging } from '#src/services/backups/retention'
import { BackupSchedule } from '#src/services/backups/schedule'
import { testArchive } from '#src/services/backups/trial-restore'
import { errorMessage } from '#src/shared/error-message'

/**
 * Archives of the control plane's own state plus whatever paths the configs declare. Restore stays
 * safe by two rules: the archive layout is an allowlist, and a data path is written back only when a
 * config (current, or one the same restore applies) declares it. A password makes the zip WinZip-AES.
 */
export class BackupService {
  private readonly archives: ArchiveStore
  private readonly offsite: OffsiteCopies
  private readonly schedule: BackupSchedule

  constructor(
    private readonly options: RestoreHooks & {
      /** Relative `backups.dir` values resolve against it (the panel passes `$HHOSTED_HOME/.hh`). */
      dataRoot: string
      getConfig: () => BackupsConfig
      scheduleReporter?: ScheduleReporter
      getSources: () => BackupSources
      /** The stored password for scheduled archives; read only when one is about to be written. */
      getSchedulePassword?: () => string | null
    },
  ) {
    this.archives = new ArchiveStore({
      dataRoot: options.dataRoot,
      getDir: () => options.getConfig().dir,
    })
    this.offsite = new OffsiteCopies({
      dataRoot: options.dataRoot,
      getConfig: () => options.getConfig().offsite,
    })
    this.schedule = new BackupSchedule(this.archives, this.offsite, {
      dataRoot: options.dataRoot,
      getConfig: () => options.getConfig(),
      reporter: options.scheduleReporter,
      getPassword: options.getSchedulePassword,
      create: request => this.create(request),
    })
  }

  /** Reads every archive once, so the first `list()` is already accurate. */
  async warm(): Promise<void> {
    await this.archives.refresh()
  }

  dispose(): void {
    this.schedule.dispose()
    this.offsite.dispose()
  }

  /** Sends one stored archive off the machine again, in the background. Answers why it cannot, or `null`. */
  async copyNow(name: string): Promise<{ code: 'BACKUP_NOT_FOUND' | 'OFFSITE_UNAVAILABLE', message: string } | null> {
    const file = this.resolve(name)
    if (file === null)
      return { code: 'BACKUP_NOT_FOUND', message: `no backup named "${name}"` }
    if (this.options.getConfig().offsite?.enabled !== true)
      return { code: 'OFFSITE_UNAVAILABLE', message: 'copying archives off this machine is switched off — set it up in Global settings → Backups' }
    if (this.offsite.holds(name))
      return { code: 'OFFSITE_UNAVAILABLE', message: `${name} is already being copied` }
    await this.archives.refresh()
    // Only the newest automatic archive says whether automatic copies work again.
    const automatic = this.archives.scan().find(isAutomatic)?.name === name
    this.offsite.submit({ name, file, encrypted: this.archives.isEncrypted(name), automatic, asked: true })
    return null
  }

  /** Resolves once no off-site copy is queued or running, for a process that ends after its backup. */
  async copiesIdle(): Promise<void> {
    await this.offsite.idle()
  }

  get directory(): string {
    return this.archives.directory
  }

  /**
   * The policy and the status, carried in the state frame. Not the selection model: that reads every
   * secrets file and stats every archive, which is too costly per frame.
   */
  view(): BackupsView {
    const config = this.options.getConfig()
    const sources = this.options.getSources()
    return {
      enabled: config.enabled,
      dir: this.directory,
      keep: config.keep,
      schedule: { ...config.schedule },
      schedulePasswordSet: (this.options.getSchedulePassword?.() ?? null) !== null,
      lastAutomaticAt: this.archives.lastAutomatic(),
      ...(config.offsite === undefined ? {} : { offsite: { ...config.offsite } }),
      copies: this.offsite.view(),
      ...(this.schedule.error === null ? {} : { scheduleError: { ...this.schedule.error } }),
      includePaths: [...sources.includePaths],
    }
  }

  /** The selection model: every capturable entry and every archive on disk. Never on a per-frame path. */
  selection(): BackupSelection {
    return {
      dir: this.directory,
      entries: backupEntries(this.options.getSources(), this.archives),
      files: this.list(),
    }
  }

  list(): BackupFile[] {
    return this.archives.list().map((file) => {
      const copy = this.offsite.of(file.name)
      return {
        ...file,
        ...(copy === undefined ? {} : { copy }),
      }
    })
  }

  /** Validated absolute path for a download, or null when the name is not a backup. */
  resolve(name: string): string | null {
    return this.archives.resolve(name)
  }

  /**
   * `password` encrypts the archive; this service never stores it. `automatic` keeps the two retention counts
   * apart, so a scheduled pass never prunes a manual backup.
   */
  async create(options: { password?: string, include?: string[], exclude?: string[], automatic?: boolean } = {}): Promise<BackupOutcome> {
    const config = this.options.getConfig()
    if (!config.enabled)
      return { ok: false, error: 'backups are disabled' }

    const password = options.password !== undefined && options.password.length > 0 ? options.password : null
    const automatic = options.automatic === true
    const dir = this.archives.directory
    const sources = this.options.getSources()
    // The pid lets a later run reclaim a tree a SIGKILL left behind.
    const staging = path.join(dir, stagingDirName('staging'))
    const createdAt = Date.now()
    const name = archiveName(createdAt, automatic)
    const destination = path.join(dir, name)

    try {
      const captured = await captureSelection(staging, this.archives, sources, options, createdAt)
      if (!captured.ok)
        return captured

      await createZip(staging, destination, password === null ? {} : { password })

      await fs.promises.rm(staging, { recursive: true, force: true })
      this.prune()
      // A successful run is the one moment this service knows a dead run's tree is not in use.
      sweepStaging(this.archives.directory)

      const file: BackupFile = { name, sizeBytes: fs.statSync(destination).size, createdAt, encrypted: password !== null }
      this.archives.added(file, dir, automatic)
      this.offsite.submit({ name, file: destination, encrypted: password !== null, automatic })
      const { warnings } = captured
      return { ok: true, file, ...(warnings.length === 0 ? {} : { warnings }) }
    }
    catch (error) {
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {})
      await fs.promises.rm(destination, { force: true }).catch(() => {})
      return { ok: false, error: errorMessage(error) }
    }
  }

  remove(name: string): boolean {
    return this.archives.remove(name)
  }

  /**
   * Validates an archive, then (when `confirm`) applies the selected items. Data paths come from the
   * current sources or a servers file the same restore applies — never from the manifest alone.
   */
  async restore(archivePath: string, options: RestoreCommandOptions): Promise<RestorePlan> {
    // The lock is taken here so every caller (route, control channel, offline CLI) holds it; a dry run
    // writes nothing and needs none.
    const lock = options.confirm ? acquireRestoreLock(this.options.dataRoot) : null
    if (lock !== null && 'heldBy' in lock) {
      throw new DetailedError(
        `another restore is running (pid ${lock.heldBy.pid}, since ${new Date(lock.heldBy.startedAt).toISOString()}) — wait for it, or remove ${path.join(this.options.dataRoot, 'restore.lock')} if it is stale`,
        { statusCode: 409, code: 'RESTORE_IN_PROGRESS' },
      )
    }
    try {
      return await restoreArchive(archivePath, options, {
        place: this.archives,
        getSources: () => this.options.getSources(),
        copyData: copyTree,
        encryptsSchedule: () => this.options.getConfig().schedule.encrypt === true,
        ensureWorkspace: this.options.ensureWorkspace,
        onRestored: this.options.onRestored,
        onLoadPending: this.options.onLoadPending,
      })
    }
    finally {
      if (lock !== null && !('heldBy' in lock))
        lock.release()
    }
  }

  /** Restores an archive into a temporary folder and says what would not come back. Changes nothing. */
  async test(archivePath: string, password?: string): Promise<BackupTest> {
    return await testArchive(archivePath, password || null, { place: this.archives, sources: this.options.getSources() })
  }

  private prune(): void {
    const { schedule, keep } = this.options.getConfig()
    pruneArchives(this.archives, { automatic: schedule.keep, manual: keep }, name => this.offsite.holds(name))
  }

  /** Runs one scheduled pass when it is due: cheap on every panel tick, never blocking, never two at once. */
  tick(now = Date.now()): void {
    this.schedule.tick(now)
  }
}
