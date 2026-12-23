import type { ArchivePlace } from '#src/services/backups/paths'
import type { BackupFile } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { listZip } from '#src/providers/archive'

/** The archives on disk: their names, the listing, and what is remembered about each. */

/** Every archive this service writes is a zip, encrypted or not. */
export const SUFFIX = '.zip'
/**
 * An archive the schedule wrote. The prefix is the only durable marker: a filename is the one
 * thing that survives a restart, and it is what lets the two retention counts stay independent.
 */
const AUTO_PREFIX = 'auto'
const MANUAL_PREFIX = 'backup'
/** The names `create()` writes; retention counts and prunes only these, never a zip someone else put here. */
const ARCHIVE_NAME = new RegExp(`^(${AUTO_PREFIX}|${MANUAL_PREFIX})-\\d{4}(?:-\\d{2}){5}-\\d{1,3}\\.zip$`)
const ARCHIVE_STAMP = /-(\d{4})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{2})-(\d{1,3})\.zip$/

/**
 * When `create()` wrote an archive, read from its name (UTC, to the millisecond), or null for a name
 * it did not write. The name survives a copy; the mtime does not.
 */
function archiveStamp(name: string): number | null {
  if (!ARCHIVE_NAME.test(name))
    return null
  const parts = ARCHIVE_STAMP.exec(name)?.slice(1).map(Number)
  if (parts === undefined || parts.length !== 7)
    return null
  const [year, month, day, hour, minute, second, ms] = parts as [number, number, number, number, number, number, number]
  const at = Date.UTC(year, month - 1, day, hour, minute, second, ms)
  return Number.isFinite(at) ? at : null
}

/** The name of an archive written at `createdAt`. */
export function archiveName(createdAt: number, automatic: boolean): string {
  // Milliseconds matter: two backups in the same second must not collide.
  const prefix = automatic ? AUTO_PREFIX : MANUAL_PREFIX
  return `${prefix}-${new Date(createdAt).toISOString().replace(/[:T]/g, '-').replace(/\.\d+Z$/, '')}-${createdAt % 1000}${SUFFIX}`
}

/** Whether an archive came from the schedule rather than from a person. */
export function isAutomatic(file: { name: string }): boolean {
  return ARCHIVE_NAME.exec(file.name)?.[1] === AUTO_PREFIX
}

/** Whether a person took it. A zip someone else put here is neither. */
export function isManual(file: { name: string }): boolean {
  return ARCHIVE_NAME.exec(file.name)?.[1] === MANUAL_PREFIX
}

/** A flag is valid for one exact file revision, not for the name alone. */
function cacheKey(file: { sizeBytes: number, createdAt: number }): string {
  return `${file.sizeBytes}:${file.createdAt}`
}

export class ArchiveStore implements ArchivePlace {
  /** Encrypted flags, cached because reading a central directory is async; refreshed in the background. */
  private readonly flags = new Map<string, { key: string, encrypted: boolean }>()
  private refreshing: Promise<void> | null = null
  /** The newest automatic archive, cached so the per-second `tick()`/`view()` do not rescan the directory. */
  private lastAutomaticSeen: { dir: string, at: number | null } | null = null

  constructor(private readonly options: {
    dataRoot: string
    /** The configured directory, read on every use; a relative one resolves against `dataRoot`. */
    getDir: () => string
  }) {}

  get dataRoot(): string {
    return this.options.dataRoot
  }

  get directory(): string {
    const configured = this.options.getDir()
    return path.isAbsolute(configured) ? configured : path.resolve(this.options.dataRoot, configured)
  }

  list(): BackupFile[] {
    const files = this.scan()
    for (const file of files) {
      const cached = this.flags.get(file.name)
      if (cached === undefined || cached.key !== cacheKey(file))
        void this.scheduleRefresh()
    }

    return files.map((file) => {
      const cached = this.flags.get(file.name)
      return {
        ...file,
        encrypted: cached !== undefined && cached.key === cacheKey(file) ? cached.encrypted : false,
      }
    })
  }

  /** Whether an archive is known to be encrypted; accurate after `refresh()`. */
  isEncrypted(name: string): boolean {
    return this.flags.get(name)?.encrypted === true
  }

  /** Validated absolute path for a download, or null when the name is not a backup. */
  resolve(name: string): string | null {
    if (!/^[A-Z0-9][\w.-]*$/i.test(name) || name.includes('..'))
      return null
    const file = path.join(this.directory, name)
    try {
      // `uploads` and the staging folders live here too.
      return fs.statSync(file).isFile() ? file : null
    }
    catch {
      return null
    }
  }

  /** Remembers an archive just written into `dir`, so nothing has to read it back. */
  added(file: BackupFile, dir: string, automatic: boolean): void {
    this.flags.set(file.name, { key: cacheKey(file), encrypted: file.encrypted })
    if (automatic && this.lastAutomaticSeen !== null && this.lastAutomaticSeen.dir === dir)
      this.lastAutomaticSeen = { dir, at: Math.max(this.lastAutomaticSeen.at ?? 0, file.createdAt) }
  }

  remove(name: string): boolean {
    const file = this.resolve(name)
    if (file === null)
      return false
    fs.rmSync(file, { force: true })
    this.flags.delete(name)
    if (isAutomatic({ name }))
      this.lastAutomaticSeen = null
    return true
  }

  /** Newest-first listing, without the encryption flag, which needs a read. */
  scan(): Array<Omit<BackupFile, 'encrypted'>> {
    const dir = this.directory
    let names: string[] = []
    try {
      names = fs.readdirSync(dir)
    }
    catch {
      return []
    }

    return names
      .filter(name => name.endsWith(SUFFIX))
      .flatMap((name) => {
        try {
          const stats = fs.statSync(path.join(dir, name))
          return [{ name, sizeBytes: stats.size, createdAt: archiveStamp(name) ?? Math.round(stats.mtimeMs) }]
        }
        catch {
          return []
        }
      })
      .sort((a, b) => b.createdAt - a.createdAt)
  }

  /** When the newest automatic archive was written, or null when there is none. */
  lastAutomatic(): number | null {
    const dir = this.directory
    if (this.lastAutomaticSeen?.dir !== dir)
      this.lastAutomaticSeen = { dir, at: this.scan().find(isAutomatic)?.createdAt ?? null }
    return this.lastAutomaticSeen.at
  }

  /** Single-flight: a state frame must never queue a pile of reads. */
  private scheduleRefresh(): Promise<void> {
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  async refresh(): Promise<void> {
    const dir = this.directory
    const listed = this.scan()

    for (const file of listed) {
      const key = cacheKey(file)
      if (this.flags.get(file.name)?.key === key)
        continue
      try {
        const entries = await listZip(path.join(dir, file.name))
        this.flags.set(file.name, { key, encrypted: entries.some(entry => entry.encrypted) })
      }
      catch {
        // Unreadable stays unmarked here; restoring it reports the real reason.
        this.flags.set(file.name, { key, encrypted: false })
      }
    }

    const present = new Set(listed.map(file => file.name))
    for (const name of [...this.flags.keys()]) {
      if (!present.has(name))
        this.flags.delete(name)
    }
  }
}
