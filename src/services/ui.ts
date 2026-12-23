import type { ArchiveEntry } from '#src/providers/archive'
import type { UiMeta, UiStatus } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { ensureStateDir } from '#src/helpers/paths'
import { customUiInstalled, uiDirectory } from '#src/helpers/ui-dir'
import { extractZip, isZipArchive, listZip } from '#src/providers/archive'
import { uiMetaSchema } from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'
import { lazy } from '#src/shared/lazy'

/**
 * The stock SPA, or a user build in `$HHOSTED_HOME/.hh/.ui`. Served from `resolveDir()` per request, so
 * an install or revert applies on the next refresh.
 */

const META = 'ui.json'
/** A UI is static files; these caps keep a hostile or accidental archive harmless. */
const MAX_ENTRIES = 20_000
const MAX_BYTES = 512 * 1024 * 1024
const MAX_NAME = 120

/** What a UI author may declare in a root `ui.json` inside their archive. */
const manifestSchema = lazy(() => type({
  'name?': 'string',
  'version?': 'string',
  'repo?': 'string',
  'tag?': 'string',
  'asset?': 'string',
  'unix?': 'number.integer >= 0',
}))

/** Relative paths only: no traversal, absolute paths or drive letters. Symlinks are dropped by the extractor. */
export function isSafeUiEntry(entry: string): boolean {
  if (entry.length === 0 || entry.length > MAX_NAME)
    return false
  if (entry.startsWith('/') || entry.includes('\\') || entry.includes('\0'))
    return false

  const cleaned = entry.replace(/^\.\//, '').replace(/\/+$/, '')
  if (cleaned.length === 0)
    return false
  return cleaned.split('/').every(segment => segment !== '' && segment !== '.' && segment !== '..' && !segment.includes(':'))
}

export type UiInstallResult
  = | { ok: true, meta: UiMeta }
    | { ok: false, error: string }

/** The state frame reads `status()` every second; a change by another process shows within this. */
const STATUS_CACHE_MS = 5000

export class UiService {
  private statusCache: { at: number, status: UiStatus } | null = null

  constructor(private readonly options: { dataRoot: string, stockDir?: string }) {}

  /** `$HHOSTED_HOME/.hh/.ui` — the only place a user UI is ever read from. */
  get directory(): string {
    return uiDirectory(this.options.dataRoot)
  }

  get custom(): boolean {
    return customUiInstalled(this.options.dataRoot)
  }

  resolveDir(): string {
    if (this.custom)
      return this.directory
    return this.options.stockDir ?? this.directory
  }

  status(now = Date.now()): UiStatus {
    const cache = this.statusCache
    if (cache !== null && now >= cache.at && now - cache.at < STATUS_CACHE_MS)
      return cache.status
    const status = { custom: this.custom, dir: this.directory, meta: this.readMeta() }
    this.statusCache = { at: now, status }
    return status
  }

  readMeta(): UiMeta | null {
    try {
      // `readStateFile`: a UI author's Windows editor may add a BOM that `JSON.parse` rejects.
      const parsed = uiMetaSchema(JSON.parse(readStateFile(path.join(this.directory, META))))
      return parsed instanceof type.errors ? null : parsed
    }
    catch {
      return null
    }
  }

  /**
   * Extracts beside `.ui` and only then swaps in, so a failed upload leaves the previous UI serving.
   * `unlessChanged` runs inside the install lock just before the swap; non-null refuses it.
   */
  async install(archivePath: string, fallbackName = 'custom-ui', installedTag?: string, options: { unlessChanged?: () => string | null } = {}): Promise<UiInstallResult> {
    if (!isZipArchive(archivePath))
      return { ok: false, error: 'the upload is not a zip archive' }

    // Unique per attempt, so two concurrent installs never share a staging directory.
    const staging = path.join(this.options.dataRoot, `.ui-staging-${process.pid}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`)

    try {
      return await this.stage(archivePath, staging, fallbackName, installedTag, options.unlessChanged)
    }
    catch (error) {
      return { ok: false, error: errorMessage(error) }
    }
    finally {
      this.statusCache = null
      fs.rmSync(staging, { recursive: true, force: true })
    }
  }

  revert(): boolean {
    this.statusCache = null
    const existed = fs.existsSync(this.directory)
    fs.rmSync(this.directory, { recursive: true, force: true })
    return existed
  }

  private async stage(archivePath: string, staging: string, fallbackName: string, installedTag?: string, unlessChanged?: () => string | null): Promise<UiInstallResult> {
    let entries: ArchiveEntry[]
    try {
      entries = await listZip(archivePath)
    }
    catch (error) {
      return { ok: false, error: `the archive could not be read: ${errorMessage(error)}` }
    }

    if (entries.length === 0)
      return { ok: false, error: 'the archive is empty' }
    if (entries.length > MAX_ENTRIES)
      return { ok: false, error: `the archive has more than ${MAX_ENTRIES} entries` }

    const bytes = entries.reduce((total, entry) => total + entry.size, 0)
    if (bytes > MAX_BYTES)
      return { ok: false, error: `the archive is larger than ${Math.round(MAX_BYTES / 1024 / 1024)}MB uncompressed` }

    const unusable = entries.find(entry => !isSafeUiEntry(entry.name))
    if (unusable !== undefined)
      return { ok: false, error: `the archive contains an unusable path: ${unusable.name}` }

    ensureStateDir(staging)
    await extractZip(archivePath, staging, { names: entries.map(entry => entry.name) })

    const root = resolveRoot(staging)
    if (root === null)
      return { ok: false, error: 'the archive has no index.html at its root' }

    const manifest = readManifest(root)
    const meta: UiMeta = {
      name: manifest?.name ?? fallbackName,
      version: manifest?.version ?? null,
      uploadedAt: Date.now(),
      files: countFiles(root),
      ...(manifest?.repo === undefined ? {} : { repo: manifest.repo }),
      // The fetching caller's tag wins: a UI zip is built before its release is cut, so its own
      // `tag` is stale and would trigger a re-install on every boot.
      ...(installedTag !== undefined ? { tag: installedTag } : manifest?.tag === undefined ? {} : { tag: manifest.tag }),
      ...(manifest?.asset === undefined ? {} : { asset: manifest.asset }),
      ...(manifest?.unix === undefined ? {} : { unix: manifest.unix }),
    }

    // Written in staging, so the swap is two renames and `.ui` is absent only between them.
    writeFileAtomic(path.join(root, META), `${JSON.stringify(meta, null, 2)}\n`)

    return commitSwap(this.options.dataRoot, this.directory, root, meta, unlessChanged)
  }

  /**
   * Restores `.ui` from a `.previous-*` sibling when an install died between its two renames.
   * Safe to call on every boot.
   */
  recover(): { restored: string | null, swept: number } {
    const resting = this.directory
    let restored: string | null = null

    if (!fs.existsSync(path.join(resting, 'index.html'))) {
      const backup = newestBackup(this.options.dataRoot, resting)
      if (backup !== null) {
        fs.rmSync(resting, { recursive: true, force: true })
        fs.renameSync(backup, resting)
        restored = path.basename(backup)
      }
    }

    // Only after the live tree is whole again: a leftover backup is the last resort.
    return { restored, swept: sweepJunk(this.options.dataRoot) }
  }
}

/**
 * Serializes installs per data root (not per instance: every caller builds its own `UiService`).
 * In-process only; cross-process overlap is why the swap is crash-recoverable.
 */
const installLocks = new Map<string, Promise<unknown>>()

function withInstallLock<T>(dataRoot: string, run: () => Promise<T>): Promise<T> {
  const key = path.resolve(dataRoot)
  const previous = installLocks.get(key) ?? Promise.resolve()
  // Chain whether or not the predecessor succeeded: a failed install must not wedge the lock.
  const next = previous.then(run, run)
  installLocks.set(key, next.catch(() => {}))
  return next
}

/** Renames the staged tree into place, keeping the old one until that has certainly worked. */
function commitSwap(dataRoot: string, resting: string, staged: string, meta: UiMeta, unlessChanged?: () => string | null): Promise<UiInstallResult> {
  return withInstallLock(dataRoot, async () => {
    const refusal = unlessChanged?.() ?? null
    if (refusal !== null)
      return { ok: false, error: refusal }
    // No platform renames onto a non-empty directory, so the old tree steps aside first and is kept
    // until the new one is in place.
    const previous = `${resting}.previous-${process.pid}-${Date.now()}`
    const hadPrevious = fs.existsSync(resting)
    if (hadPrevious)
      fs.renameSync(resting, previous)

    try {
      fs.renameSync(staged, resting)
    }
    catch (error) {
      // Put the user's UI back; if that fails, keep the backup (the only copy) and say where.
      try {
        fs.rmSync(resting, { recursive: true, force: true })
        if (hadPrevious && fs.existsSync(previous))
          fs.renameSync(previous, resting)
        fs.rmSync(previous, { recursive: true, force: true })
      }
      catch {
        return { ok: false, error: `${errorMessage(error)} — the previous UI is kept at ${previous}` }
      }
      return { ok: false, error: errorMessage(error) }
    }

    fs.rmSync(previous, { recursive: true, force: true })

    sweepBackups(dataRoot, resting)
    return { ok: true, meta }
  })
}

function sweepBackups(dataRoot: string, resting: string): void {
  const prefix = `${path.basename(resting)}.previous-`
  for (const entry of readDataRoot(dataRoot)) {
    if (entry.startsWith(prefix))
      fs.rmSync(path.join(dataRoot, entry), { recursive: true, force: true })
  }
}

function newestBackup(dataRoot: string, resting: string): string | null {
  const prefix = `${path.basename(resting)}.previous-`
  let best: string | null = null
  let bestStamp = -1

  for (const entry of readDataRoot(dataRoot)) {
    if (!entry.startsWith(prefix))
      continue
    const full = path.join(dataRoot, entry)
    if (!fs.existsSync(path.join(full, 'index.html')))
      continue
    // `<name>.previous-<pid>-<stamp>`: the longest stamp is the newest attempt.
    const stamp = Number(entry.slice(prefix.length).split('-').pop() ?? '')
    if (Number.isFinite(stamp) && stamp > bestStamp) {
      bestStamp = stamp
      best = full
    }
  }
  return best
}

/** Dropped staging trees and superseded backups, once the live UI is whole. */
function sweepJunk(dataRoot: string): number {
  let swept = 0
  for (const entry of readDataRoot(dataRoot)) {
    if (!entry.startsWith('.ui-staging-') && !entry.startsWith(`.ui.previous-`) && !entry.startsWith('.ui-upload-'))
      continue
    fs.rmSync(path.join(dataRoot, entry), { recursive: true, force: true })
    swept += 1
  }
  return swept
}

function readDataRoot(dataRoot: string): string[] {
  try {
    return fs.readdirSync(dataRoot)
  }
  catch {
    return []
  }
}

/** The archive root, or a single wrapper directory (`zip -r ui.zip dist`). */
function resolveRoot(staging: string): string | null {
  if (fs.existsSync(path.join(staging, 'index.html')))
    return staging

  // A macOS zip carries `__MACOSX/` beside the real root, and dot-directories are never the site.
  const directories = fs.readdirSync(staging, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && entry.name !== '__MACOSX' && !entry.name.startsWith('.'))
  if (directories.length !== 1)
    return null

  const inner = path.join(staging, directories[0]!.name)
  return fs.existsSync(path.join(inner, 'index.html')) ? inner : null
}

function readManifest(root: string): typeof manifestSchema.infer | null {
  try {
    const parsed = manifestSchema(JSON.parse(readStateFile(path.join(root, META))))
    return parsed instanceof type.errors ? null : parsed
  }
  catch {
    return null
  }
}

function countFiles(root: string): number {
  let total = 0
  for (const entry of fs.readdirSync(root, { withFileTypes: true, recursive: true })) {
    if (entry.isFile() && entry.name !== META)
      total += 1
  }
  return Math.max(1, total)
}
