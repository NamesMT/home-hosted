import type { ResolvedGlobalConfig } from '#src/config/schema'
import type { SecretScope } from '#src/config/secret-parts'
import type { TemplateVars } from '#src/helpers/template'
import type { BackupEntry, BackupFile, BackupsConfig, BackupSelection, BackupsView, RestoreItem, RestorePlan, RestoreSkip, ServerConfig } from '#src/shared/contracts'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { jobProblems } from '#src/config/jobs'
import { applyConfigMigrations, CONFIG_SCHEMA, planConfigMigrations } from '#src/config/migrations'
import { parseGlobalSettings, parseServersFile, parseWorkspaceSettings, stampConfig } from '#src/config/parse'
import { KNOWN_SECRET_KEYS, mergeSecrets, parseSecrets, pickSecrets, presentSecretKeys, secretParts, withoutInitialPassword } from '#src/config/secret-parts'
import { parseWorkspacesFile } from '#src/config/workspaces'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { copyTree } from '#src/helpers/copy-tree'
import { expandEnv } from '#src/helpers/env-file'
import { logger } from '#src/helpers/logger'
import { ensureStateDir, projectDir, resolveUserPath } from '#src/helpers/paths'
import { acquireRestoreLock, restoreLockHolder } from '#src/helpers/restore-lock'
import { resolveTemplate } from '#src/helpers/template'
import { appVersion } from '#src/helpers/version'
import { createZip, extractZip, isInvalidPassword, isZipArchive, listZip } from '#src/providers/archive'
import { hookFailure, runBackupHook } from '#src/providers/backup-hook'
import { isProcessAlive } from '#src/providers/port'
import { serverTemplateVars } from '#src/providers/server-vars'
import { GLOBAL_RESTORE_ITEMS, scopeSelection, selectedBy, selectionOf } from '#src/shared/backup-scope'
import { jobsFileSchema, serverSchema, workspaceIdSchema } from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'
import { isGeneratedPath } from '#src/shared/generated'
import { isRecord } from '#src/shared/shape'

const MANIFEST = 'manifest.json'
const serverIdSchema = serverSchema.get('id')
/** The workspace registry inside an archive, under `global/`. */
const REGISTRY = 'workspaces.json'
/**
 * Every file name the panel writes a secret into. A secrets document reaches an archive only through
 * `copySecrets`, so the raw data copy refuses these names wherever a declared tree holds them.
 */
const SECRET_FILE_NAMES = ['.control-secrets.json', '.secrets.json'] as const

/** The live name, or the temp name `writeFileAtomic` leaves behind if it crashed before the rename. */
const SECRET_DOCUMENT_NAMES = new RegExp(
  // `i`, because a case-insensitive filesystem can give the hex suffix back in either case.
  `^(?:${SECRET_FILE_NAMES.map(name => name.replaceAll('.', '\\.')).join('|')})(?:\\.\\d+\\.[0-9a-f]{8}\\.tmp)?$`,
  'i',
)

function isSecretDocument(name: string): boolean {
  return SECRET_DOCUMENT_NAMES.test(name)
}
const ALLOWED_ROOTS = new Set(['global', 'workspaces', 'data', 'dumps'])
/** Every archive this service writes is a zip, encrypted or not. */
const SUFFIX = '.zip'
/** Where a restore parks a dump until the entry's next start can load it. */
const PENDING_LOAD = 'pending-load'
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
/** A workspace leaf that carries state the panel re-reads after a restore. */
const RELOADABLE = /^global:settings$|^workspace:[^:]+:(?:settings|servers)$/

/** A staging tree's name, carrying the owning pid so a later run can tell dead debris from a live capture. */
function stagingDirName(kind: 'staging' | 'restore'): string {
  return `.${kind}-${process.pid}-${Date.now()}`
}

/** The pid a staging directory belongs to, or null — a name with no pid is never guessed at. */
function stagingOwner(name: string): number | null {
  const match = /^\.[a-z]+-(\d+)-\d+$/.exec(name)
  if (match === null)
    return null
  const pid = Number.parseInt(match[1]!, 10)
  return Number.isInteger(pid) && pid > 0 ? pid : null
}

/** Wording and catalog key of each known secret; an unlisted key reads as its own name. */
const SECRET_LABELS: Record<string, { en: string, key?: string }> = {
  accounts: { en: 'Accounts' },
  apiTokens: { en: 'API tokens' },
  serverEnv: { en: 'Server secret environment' },
  jobEnv: { en: 'Job secret environment' },
  password: { en: 'Password (before 0.14)', key: 'settings.backup.secretPassword' },
  apiToken: { en: 'API token (before 0.14)', key: 'settings.backup.secretApiToken' },
  telegram: { en: 'Telegram bot token', key: 'settings.backup.secretTelegram' },
  ddns: { en: 'DDNS credentials', key: 'settings.backup.secretDdns' },
  accounts: { en: 'Accounts', key: 'settings.backup.secretAccounts' },
  apiTokens: { en: 'API tokens (pre-0.14)', key: 'settings.backup.secretApiTokens' },
  serverEnv: { en: 'Server secret environment', key: 'settings.backup.secretServerEnv' },
  jobEnv: { en: 'Job secret environment', key: 'settings.backup.secretJobEnv' },
}

/** Pre-accounts slots: an upgraded file no longer has them, so an absent one is not worth a row. */
const LEGACY_SECRET_SLOTS = new Set(['password', 'apiToken'])

/**
 * The servers an archive carries for one workspace, from its staged config — the live config is
 * the old one at this point. An unparseable config yields no servers.
 */
function readArchivedServers(staging: string, workspaceId: string, defaults: Record<string, unknown> = {}): ServerConfig[] {
  const text = readText(path.join(staging, 'workspaces', workspaceId, 'servers.config.json'))
  if (text === null)
    return []
  try {
    // `parseServersFile`, not `JSON.parse`: the template vars need the defaults it fills in.
    return parseServersFile(JSON.parse(text), defaults).servers
  }
  catch {
    return []
  }
}

/**
 * Whether one archive path segment is a name a filesystem will accept as-is: no separator (`\` on
 * Windows), no `:` (drive/stream), no control character.
 */
function isPortableSegment(segment: string): boolean {
  for (const character of segment) {
    const code = character.codePointAt(0) ?? 0
    if (character === '\\' || character === ':' || code < 0x20 || code === 0x7F)
      return false
  }
  return true
}

/**
 * Structural allowlist for archive entries. A regex alone is not enough: `..`
 * is made of allowed characters, so segments are checked explicitly and any
 * entry that could resolve outside the staging directory aborts the restore.
 */
export function isSafeArchiveEntry(entry: string): boolean {
  if (entry.startsWith('/') || entry.includes('\0'))
    return false

  const cleaned = entry.replace(/^\.\//, '').replace(/\/+$/, '')
  if (cleaned.length === 0)
    return true
  if (cleaned === MANIFEST)
    return true

  const segments = cleaned.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..'))
    return false
  if (!ALLOWED_ROOTS.has(segments[0]!))
    return false
  // Not a character allowlist: a declared tree holds arbitrary names; only a segment that could move
  // the path is refused.
  return segments.every(isPortableSegment)
}

/**
 * The gates an archive passes before a restore is planned from it: it is a zip, and every entry is
 * inside the layout this service writes. Shared by the upload route and `backup restore --from`.
 */
export type ArchiveAdmission
  = | { ok: true, entries: Awaited<ReturnType<typeof listZip>> }
    | { ok: false, error: string }

export async function admitArchive(archivePath: string): Promise<ArchiveAdmission> {
  if (!isZipArchive(archivePath))
    return { ok: false, error: 'the archive is not a home-hosted backup (a zip file was expected)' }

  // The central directory is readable without a password, so a backup can be listed and its
  // selection offered before the password is ever entered.
  let entries: Awaited<ReturnType<typeof listZip>>
  try {
    entries = await listZip(archivePath)
  }
  catch (error) {
    return { ok: false, error: `the archive could not be read: ${errorMessage(error)}` }
  }

  if (entries.length === 0)
    return { ok: false, error: 'the archive is empty' }
  if (entries.length > 100_000)
    return { ok: false, error: 'the archive has too many entries' }

  const invalid = entries.filter(entry => !isSafeArchiveEntry(entry.name))
  if (invalid.length > 0)
    return { ok: false, error: `the archive contains unexpected entries (e.g. ${invalid.slice(0, 3).map(entry => entry.name).join(', ')})` }

  return { ok: true, entries }
}

/** True when `child` is `parent` itself or lives underneath it. */
export function isInside(parent: string, child: string): boolean {
  if (parent === child)
    return true
  // `path.relative` is case-insensitive on Windows and empty for a case-only difference.
  const relative = path.relative(parent, child)
  return !path.isAbsolute(relative) && (relative.length === 0 || !relative.startsWith('..'))
}

/** Resolves symlinks on the deepest existing ancestor, keeping the rest verbatim. */
function resolveExisting(target: string): string {
  let prefix = target
  const rest: string[] = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(prefix), ...rest)
    }
    catch {
      const parent = path.dirname(prefix)
      if (parent === prefix)
        return target
      rest.unshift(path.basename(prefix))
      prefix = parent
    }
  }
}

/**
 * `isInside` after resolving symlinks, so a link inside a declared path cannot stand for somewhere
 * else on either capture or restore.
 */
export function isInsideResolved(parent: string, child: string): boolean {
  // Both sides resolve, so a symlinked ancestor (`/var` on macOS) cancels out.
  return isInside(resolveExisting(path.resolve(parent)), resolveExisting(path.resolve(child)))
}

/** One declared data path, with the verdict the UI shows. */
export interface BackupPath {
  path: string
  origin: string
  included: boolean
  note: string | null
  /** The verdict as a catalog key; `note` stays for older UIs and `noc-console`. */
  noteKey?: string
  noteParams?: Record<string, string>
  ignoreGenerated: boolean
}

/** The `{…}` placeholders a *global* declared path may use. */
export interface BackupVars {
  projectDir: string
  dataRoot: string
  home: string
}

interface DeclaredPath {
  path: string
  origin: string
  depth: number
  order: number
  ignoreGenerated: boolean
}

/**
 * Every path a backup should capture: the global list, then each server's `backupPaths` and
 * `dataEnvs` values. A path covered by a declared parent is reported but not captured.
 * `vars` only feeds the global list.
 */
export function resolveBackupPaths(servers: ServerConfig[], includePaths: string[] = [], vars?: Partial<BackupVars>): BackupPath[] {
  const declared: DeclaredPath[] = []
  const globalVars: TemplateVars = {
    projectDir: vars?.projectDir ?? projectDir,
    dataRoot: vars?.dataRoot ?? (servers[0] === undefined ? projectDir : String(serverTemplateVars(servers[0]).dataRoot ?? projectDir)),
    home: vars?.home ?? os.homedir(),
  }

  const add = (value: string, origin: string, templateVars: TemplateVars, ignoreGenerated: boolean): void => {
    if (value.trim().length === 0)
      return
    // Normalized, so a trailing or doubled slash cannot defeat the parent/child comparison.
    const resolved = path.normalize(resolveUserPath(expandEnv(resolveTemplate(value, templateVars), process.env)))
    declared.push({
      path: resolved,
      origin,
      depth: path.normalize(resolved).split(path.sep).filter(Boolean).length,
      order: declared.length,
      ignoreGenerated,
    })
  }

  // A global extra path is named by hand, so it is captured as it stands.
  for (const value of includePaths) add(value, 'global', globalVars, false)

  for (const config of servers) {
    const templateVars = serverTemplateVars(config)
    const ignoreGenerated = config.backupIgnoreGenerated !== false
    for (const [name, value] of Object.entries(config.dataEnvs)) add(value, `${config.id}:${name}`, templateVars, ignoreGenerated)
    for (const value of config.backupPaths) add(value, `${config.id}:backupPaths`, templateVars, ignoreGenerated)
  }

  // Shallowest first, so a parent absorbs its descendants; ties keep declaration order.
  const sorted = [...declared].sort((a, b) => a.depth - b.depth || a.order - b.order)

  return sorted.map((entry, index) => {
    const parent = sorted.slice(0, index).find(candidate => isInside(candidate.path, entry.path))
    if (parent === undefined)
      return { path: entry.path, origin: entry.origin, included: true, note: null, ignoreGenerated: entry.ignoreGenerated }
    const note = parent.path === entry.path
      ? `already declared by ${parent.origin}`
      : `covered by ${parent.path}`
    const noteKey = parent.path === entry.path
      ? 'settings.backup.noteAlreadyDeclared'
      : 'settings.backup.noteCovered'
    const noteParams: Record<string, string> = parent.path === entry.path
      ? { origin: parent.origin }
      : { path: parent.path }
    return { path: entry.path, origin: entry.origin, included: false, note, noteKey, noteParams, ignoreGenerated: entry.ignoreGenerated }
  })
}

/** One workspace's state, as the backup and restore sides both read it. */
export interface BackupWorkspaceSource {
  id: string
  label: string
  settingsPath: string
  serversPath: string
  /** The workspace's `jobs.config.json`. */
  jobsPath: string
  secretsPath: string
  servers: ServerConfig[]
}

/** One workspace the registry names, whether or not this host has it. */
interface ArchivedWorkspace {
  id: string
  label: string
}

export interface BackupSources {
  globalSettingsPath: string
  globalSecretsPath: string
  tlsDir: string
  /**
   * The workspace registry. Never written back whole: a restore only creates the workspaces missing here.
   */
  registryPath: string
  /** Extra paths in every backup, in addition to each server's own. */
  includePaths: string[]
  workspaces: BackupWorkspaceSource[]
  /**
   * The servers running now, so a restore can name whose data it replaced under them. Optional.
   */
  runningServers?: () => Array<{ workspaceId: string, serverId: string }>
}

/** A workspace as the source builder needs it: identity, its file locations, its loaded servers. */
export interface BackupWorkspaceInput {
  id: string
  label: string
  settingsPath: string
  serversPath: string
  jobsPath: string
  secretsPath: string
  servers: ServerConfig[]
}

/**
 * What a backup captures. The one implementation, shared by the panel and the offline CLI so both
 * capture the same thing.
 */
export function buildBackupSources(input: {
  globalSettingsPath: string
  globalSecretsPath: string
  tlsDir: string
  registryPath: string
  includePaths: string[]
  workspaces: BackupWorkspaceInput[]
  runningServers?: () => Array<{ workspaceId: string, serverId: string }>
}): BackupSources {
  return {
    globalSettingsPath: input.globalSettingsPath,
    globalSecretsPath: input.globalSecretsPath,
    tlsDir: input.tlsDir,
    registryPath: input.registryPath,
    includePaths: [...input.includePaths],
    ...(input.runningServers === undefined ? {} : { runningServers: input.runningServers }),
    // Paths are inputs, never re-derived: they must be the files the supervisor actually reads.
    workspaces: input.workspaces.map(workspace => ({
      id: workspace.id,
      label: workspace.label,
      settingsPath: workspace.settingsPath,
      serversPath: workspace.serversPath,
      jobsPath: workspace.jobsPath,
      secretsPath: workspace.secretsPath,
      servers: workspace.servers,
    })),
  }
}

export interface BackupManifest {
  version: 1
  createdAt: number
  hostname: string
  /** The release that wrote the archive and its config schema; absent in older archives. */
  writtenBy?: string
  schema?: number
  /** `origin` and `workspace` are what let a restore land under *this* machine's paths. */
  data: Array<{ slug: string, path: string, origin?: string, workspace?: string }>
  /** Entries whose `dump` hook ran, and whose dump is under `dumps/<workspace>/<server>/`. */
  dumps?: Array<{ workspaceId: string, serverId: string }>
}

export interface RestoreCommandOptions {
  confirm: boolean
  /** Required for, and ignored by, archives that are not password-protected. */
  password?: string
  /** Item ids to restore; omitted means every restorable item. */
  include?: string[]
  /** Item ids to leave out, applied after `include` (e.g. `--exclude global:secrets`). */
  exclude?: string[]
}

export type { RestorePlan }

/** One place a restore may write a data path to, and what declared it. */
interface DataTarget {
  workspace: string
  path: string
  origin: string
}

/**
 * Pairs each archived data path with the declaration that will receive it. Stateful: one target is
 * claimed by one entry, so same-origin declarations pair in resolve order. Never crosses a
 * workspace boundary.
 */
function dataTargetMatcher(archiveTargets: DataTarget[], instanceTargets: DataTarget[]): (
  origin: string | undefined,
  workspace: string | undefined,
  archivedPath: string,
) => DataTarget | undefined {
  const usedArchive = new Set<DataTarget>()
  const usedInstance = new Set<DataTarget>()

  const take = (list: DataTarget[], used: Set<DataTarget>, test: (target: DataTarget) => boolean): DataTarget | undefined => {
    const found = list.find(target => !used.has(target) && test(target))
    if (found === undefined)
      return undefined
    used.add(found)
    return found
  }

  return (origin, workspace, archivedPath) => {
    const inScope = (target: DataTarget): boolean => workspace === undefined || target.workspace === workspace
    const archive = archiveTargets.filter(inScope)
    const instance = instanceTargets.filter(inScope)
    if (origin !== undefined) {
      return take(archive, usedArchive, target => target.origin === origin)
        ?? take(instance, usedInstance, target => target.origin === origin)
        ?? take(archive, usedArchive, target => target.path === archivedPath)
        ?? take(instance, usedInstance, target => target.path === archivedPath)
    }
    return take(archive, usedArchive, target => target.path === archivedPath)
      ?? take(instance, usedInstance, target => target.path === archivedPath)
  }
}

/**
 * An archived config, lifted to the schema this release reads (an archive is often older than the
 * release restoring it). Lifting needs an explicit numeric `meta.schema`: an unstamped file is a seed
 * or damage, not an older release. `null` means this release cannot read it.
 */
function liftArchived(raw: unknown): Record<string, unknown> | null {
  if (!isRecord(raw))
    return null
  const meta = isRecord(raw.meta) ? raw.meta as { schema?: unknown } : {}
  if (typeof meta.schema !== 'number')
    return null
  const plan = planConfigMigrations(meta.schema)
  if (plan.tooNew || plan.reached !== plan.to)
    return null
  if (plan.steps.length === 0)
    return raw
  const lifted = applyConfigMigrations(raw, meta.schema).config
  // Stamped, so the file records the release that actually wrote this shape.
  return isRecord(lifted) ? stampConfig(lifted as { $schema?: string, meta?: unknown }) : null
}

/**
 * A restored settings file is accepted when this release can read it through the stores' tolerant
 * parser. The lifted value is returned, so the caller writes a config this release can load.
 */
function readableGlobalSettings(text: string | null): Record<string, unknown> | null {
  if (text === null)
    return null
  try {
    const lifted = liftArchived(JSON.parse(text))
    return lifted !== null && parseGlobalSettings(lifted).config !== null ? lifted : null
  }
  catch {
    return null
  }
}

/** The workspaces an archive's registry names. Tolerant: the registry only contributes labels. */
function readArchivedRegistry(file: string): ArchivedWorkspace[] {
  const text = readText(file)
  if (text === null)
    return []
  try {
    return parseWorkspacesFile(JSON.parse(text)).workspaces ?? []
  }
  catch {
    return []
  }
}

/**
 * Where a workspace created by a restore keeps its leaves, under the service's own `dataRoot` rather
 * than the import-time path helpers.
 */
function workspacePathsFor(dataRoot: string, id: string): Pick<BackupWorkspaceSource, 'settingsPath' | 'serversPath' | 'jobsPath' | 'secretsPath'> {
  const dir = path.join(dataRoot, id)
  return {
    settingsPath: path.join(dir, 'settings.json'),
    serversPath: path.join(dir, 'servers.config.json'),
    jobsPath: path.join(dir, 'jobs.config.json'),
    secretsPath: path.join(dir, '.secrets.json'),
  }
}

/**
 * The manifest is written by us, but an uploaded archive's copy is attacker
 * controlled: never join an unvalidated slug into a path.
 */
function safeSlug(slug: unknown): string | null {
  if (typeof slug !== 'string' || slug.length === 0 || slug.length > 80)
    return null
  if (!/^[\w.-]+$/.test(slug) || slug === '.' || slug === '..')
    return null
  return slug
}

/** A flag is valid for one exact file revision, not for the name alone. */
function cacheKey(file: { sizeBytes: number, createdAt: number }): string {
  return `${file.sizeBytes}:${file.createdAt}`
}

/** True when the tree at `root` contains at least one file (stops at the first). */
function holdsAnyFile(root: string): boolean {
  let stats: fs.Stats | undefined
  try {
    stats = fs.lstatSync(root)
  }
  catch {
    return false
  }
  if (!stats.isDirectory())
    return stats.isFile()
  let names: string[]
  try {
    names = fs.readdirSync(root)
  }
  catch {
    return false
  }
  return names.some(name => holdsAnyFile(path.join(root, name)))
}

/**
 * Stable, filesystem-safe name for a data path inside the archive. The hash keeps paths whose
 * readable parts collide apart; a restore reads the slug from the manifest.
 */
export function slugifyPath(target: string): string {
  const hash = createHash('sha256').update(path.resolve(target)).digest('hex').slice(0, 8)
  return `${legacySlug(target).slice(-71)}-${hash}`
}

/** The hashless slug archives were written with before; only a manifest without a slug falls back to it. */
function legacySlug(target: string): string {
  const cleaned = target.replace(/[^A-Z0-9]+/gi, '-').replace(/^-+|-+$/g, '')
  return cleaned.length > 0 ? cleaned.slice(-80) : 'path'
}

/**
 * A state file's text, decoded by `readStateFile`: a BOM must not make a secrets file unparseable,
 * because that is what would let it fall through to a raw copy.
 */
function readText(file: string): string | null {
  try {
    return readStateFile(file)
  }
  catch {
    return null
  }
}

/** What every phase of a restore reads and writes, passed explicitly so each phase shows what it touches. */
interface RestoreContext {
  plan: AppRestorePlan
  options: RestoreCommandOptions
  sources: BackupSources
  /** Where the archive was unpacked; removed by `applyRestore`'s `finally`. */
  staging: string
  manifest: BackupManifest
  selects: ReturnType<typeof selectionOf>
  /** The writes to run, keyed by item id; insertion order is the apply order. */
  actions: Map<string, () => void | Promise<void>>
  /** Every archived servers file this release can read, selected or not. Written by `planWorkspaceItems`. */
  archivedServers: Map<string, ServerConfig[]>
  /** Workspaces the archive names that this host lacks. Written by `planWorkspaceItems`. */
  createdWorkspaces: Map<string, BackupWorkspaceSource>
}

/** The plan, narrowed to the fields this side always fills. */
type AppRestorePlan = RestorePlan & { appliedIds: string[], skippedItems: RestoreSkip[], createdWorkspaces: string[], replacedUnderRunning: NonNullable<RestorePlan['replacedUnderRunning']> }

/** The two facts about the archive's own settings that the data and restart phases need. */
interface ArchivedGlobal {
  /** The archive's `settings.json` text, or null when it carried none. */
  settingsText: string | null
  /** The archive's settings, lifted to this release's schema, or null when unreadable. */
  parsedGlobal: ResolvedGlobalConfig | null
}

/** What `openArchive` returns once the archive is admitted, unpacked and validated. */
interface OpenedArchive {
  ok: true
  manifest: BackupManifest
}

/** The plan a restore starts from: every field filled, so a refusal is a plan and not a throw. */
function newRestorePlan(options: RestoreCommandOptions): AppRestorePlan {
  return {
    dryRun: !options.confirm,
    encrypted: false,
    needsPassword: false,
    items: [],
    applied: [],
    appliedIds: [],
    skipped: [],
    skippedItems: [],
    restartRequired: false,
    reloaded: false,
    createdWorkspaces: [],
    replacedUnderRunning: [],
  }
}

/**
 * Archives of the control plane's own state plus whatever paths the configs declare. Restore stays
 * safe by two rules: the archive layout is an allowlist, and a data path is written back only when a
 * config (current, or one the same restore applies) declares it. A password makes the zip WinZip-AES.
 */
export class BackupService {
  /** Encrypted flags, cached because reading a central directory is async; refreshed in the background. */
  private readonly flags = new Map<string, { key: string, encrypted: boolean }>()
  private refreshing: Promise<void> | null = null
  /** One scheduled pass at a time: a slow archive must not stack up behind itself. */
  private running = false
  private disposed = false
  /** When this instance last attempted an automatic pass; bounds retries of a pass that wrote nothing. */
  private lastAttemptAt: number | null = null
  /** The newest automatic archive, cached so the per-second `tick()`/`view()` do not rescan the directory. */
  private lastAutomaticSeen: { dir: string, at: number | null } | null = null
  /** Logs a pass deferred by a running restore once, not on every tick. */
  private deferredForRestore = false
  /** Why the most recent scheduled pass failed, cleared by the next that works. */
  private scheduleError: { message: string, at: number } | null = null

  constructor(
    private readonly options: {
      /** Relative `backups.dir` values resolve against it (the panel passes `$HHOSTED_HOME/.hh`). */
      dataRoot: string
      getConfig: () => BackupsConfig
      getSources: () => BackupSources
      /** Creates a workspace the archive brought and this host lacks (registry entry and runtime). */
      ensureWorkspace?: (input: { id: string, label: string }) => void
      /** Called after a restore wrote settings/server files; the panel re-reads everything. */
      onRestored?: () => void
      /** Records a dump this entry still has to load, so its next start runs the hook. */
      onLoadPending?: (workspaceId: string, serverId: string, dumpDir: string) => void
    },
  ) {}

  /** Reads every archive once, so the first `list()` is already accurate. */
  async warm(): Promise<void> {
    await this.refresh()
  }

  dispose(): void {
    this.disposed = true
  }

  get directory(): string {
    return this.resolveDir()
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
      lastAutomaticAt: this.lastAutomatic(),
      ...(this.scheduleError === null ? {} : { scheduleError: { ...this.scheduleError } }),
      includePaths: [...sources.includePaths],
    }
  }

  /** The selection model: every capturable entry and every archive on disk. Never on a per-frame path. */
  selection(): BackupSelection {
    return {
      dir: this.directory,
      entries: this.entries(this.options.getSources()),
      files: this.list(),
    }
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

  /** Validated absolute path for a download, or null when the name is not a backup. */
  resolve(name: string): string | null {
    if (!/^[A-Z0-9][\w.-]*$/i.test(name) || name.includes('..'))
      return null
    const file = path.join(this.resolveDir(), name)
    return fs.existsSync(file) ? file : null
  }

  /**
   * `password` encrypts the archive; it is never stored. `automatic` keeps the two retention counts
   * apart, so a scheduled pass never prunes a manual backup.
   */
  async create(options: { password?: string, include?: string[], exclude?: string[], automatic?: boolean } = {}): Promise<{ ok: boolean, file?: BackupFile, error?: string, warnings?: string[] }> {
    const config = this.options.getConfig()
    if (!config.enabled)
      return { ok: false, error: 'backups are disabled' }

    const password = options.password !== undefined && options.password.length > 0 ? options.password : null
    const selects = selectionOf(options)
    // `wanted` answers which fields were named, for the secrets narrowing below.
    const wanted = options.include === undefined ? null : new Set(options.include)
    const capturesGlobal = (id: string): boolean => selects(id)
    // A workspace id alone means every leaf of that workspace.
    const capturesWorkspace = (id: string, suffix: string): boolean => selects(`workspace:${id}:${suffix}`)
    /** The secrets of one scope the request asked for; `null` means every one of them. */
    const selectedSecretFields = (entryId: string, path: string, scope: SecretScope, workspaceId?: string): string[] | null => {
      const present = presentSecretKeys(parseSecrets(readText(path) ?? ''))
      const parts = secretParts(scope, present)
      // Per field: `--include global:secrets:password` names one field, not its siblings.
      const picked = parts.filter((part) => {
        if (selects.isExcluded(entryId) || selects.isExcluded(`${entryId}:${part.key}`))
          return false
        const wantedField = wanted === null
          || wanted.has(entryId)
          || (workspaceId !== undefined && wanted.has(`workspace:${workspaceId}`))
          || wanted.has(`${entryId}:${part.key}`)
          || part.fields.some(field => wanted.has(`${entryId}:${field}`))
        return wantedField
      })
      return picked.length === parts.length ? null : picked.flatMap(part => part.fields)
    }

    const dir = this.resolveDir()
    const sources = this.options.getSources()
    // The pid lets a later run reclaim a tree a SIGKILL left behind.
    const staging = path.join(dir, stagingDirName('staging'))
    const createdAt = Date.now()
    // Milliseconds matter: two backups in the same second must not collide.
    const prefix = options.automatic === true ? AUTO_PREFIX : MANUAL_PREFIX
    const name = `${prefix}-${new Date(createdAt).toISOString().replace(/[:T]/g, '-').replace(/\.\d+Z$/, '')}-${createdAt % 1000}${SUFFIX}`
    const destination = path.join(dir, name)

    try {
      ensureStateDir(staging)
      let captured = 0
      const copy = async (relative: string, source: string, ignoreGenerated = false): Promise<void> => {
        if (await this.copyInto(staging, relative, source, ignoreGenerated))
          captured++
      }
      /**
       * Captures one secrets file, narrowed to the picked secrets; the restore side merges by field.
       */
      const copySecrets = async (relative: string, source: string, entryId: string, scope: SecretScope, workspaceId?: string): Promise<void> => {
        const text = readText(source)
        if (text === null)
          return
        const fields = selectedSecretFields(entryId, source, scope, workspaceId)
        // A whole selection still strips the plaintext first-run password. Never fall back to copying the
        // original bytes: unreadable is not safe to copy verbatim.
        const chosen = fields === null ? withoutInitialPassword(text) : pickSecrets(parseSecrets(text), fields)
        if (chosen === null)
          return
        const target = path.join(staging, relative)
        ensureStateDir(path.dirname(target))
        // 0600, as the live file: the archive must not be more readable than its source.
        fs.writeFileSync(target, chosen.endsWith('\n') ? chosen : `${chosen}\n`, { mode: 0o600 })
        captured++
      }

      // True when the request touches a secrets entry, one of its leaves, or (for a workspace) the
      // workspace id. Upwards too: a named leaf still needs its file captured.
      const touchesSecrets = (entryId: string, workspaceId?: string): boolean =>
        selects(entryId)
        || (wanted !== null && [...wanted].some(id => id.startsWith(`${entryId}:`)))
        || (workspaceId !== undefined && selects(`workspace:${workspaceId}:secrets`))

      if (capturesGlobal('global:settings'))
        await copy('global/settings.json', sources.globalSettingsPath)
      if (touchesSecrets('global:secrets'))
        await copySecrets('global/secrets.json', sources.globalSecretsPath, 'global:secrets', 'global')
      if (capturesGlobal('global:tls'))
        await copy('global/tls', sources.tlsDir)
      // Always: the registry is how a restore onto a blank host learns a workspace exists. Not counted as
      // a capture, so an empty selection is still refused below.
      await this.copyInto(staging, `global/${REGISTRY}`, sources.registryPath)

      /**
       * The dump phase, before anything is copied: the dump is the authoritative artifact, and a failed
       * one must not leave an archive that looks complete. Output lands in `dumps/<workspace>/<server>/`.
       */
      const dumped: Array<{ workspaceId: string, serverId: string }> = []
      for (const workspace of sources.workspaces) {
        for (const server of workspace.servers) {
          const hook = server.dump
          if (hook === undefined || hook === null)
            continue
          // The dump belongs to the entry: an exclusion of the entry or its dump skips running the hook.
          if (!selects(`workspace:${workspace.id}:dump:${server.id}`)) {
            continue
          }
          const relative = path.join('dumps', workspace.id, server.id)
          const dumpDir = path.join(staging, relative)
          const result = await runBackupHook(hook, server, dumpDir)
          if (!result.ok) {
            await fs.promises.rm(staging, { recursive: true, force: true })
            return { ok: false, error: hookFailure('dump', server, result) }
          }
          dumped.push({ workspaceId: workspace.id, serverId: server.id })
        }
      }

      const data: BackupManifest['data'] = []
      const warnings: string[] = []
      for (const workspace of sources.workspaces) {
        const root = `workspaces/${workspace.id}`
        if (capturesWorkspace(workspace.id, 'settings'))
          await copy(`${root}/settings.json`, workspace.settingsPath)
        if (capturesWorkspace(workspace.id, 'servers'))
          await copy(`${root}/servers.config.json`, workspace.serversPath)
        // Skipped when absent, so a workspace with no jobs gains no empty `jobs.config.json` on restore.
        if (capturesWorkspace(workspace.id, 'jobs'))
          await copy(`${root}/jobs.config.json`, workspace.jobsPath)
        if (touchesSecrets(`workspace:${workspace.id}:secrets`, workspace.id))
          await copySecrets(`${root}/secrets.json`, workspace.secretsPath, `workspace:${workspace.id}:secrets`, 'workspace', workspace.id)

        for (const declared of this.declaredData(workspace.servers, sources.includePaths)) {
          if (!declared.included)
            continue
          if (!capturesWorkspace(workspace.id, `data:${declared.path}`))
            continue
          if (!fs.existsSync(declared.path))
            continue
          // The same directory declared by two workspaces (a global include path) is captured once.
          const resolved = path.resolve(declared.path)
          if (data.some(entry => path.resolve(entry.path) === resolved))
            continue
          const slug = slugifyPath(declared.path)
          if (!await this.copyInto(staging, path.join('data', slug), declared.path, declared.ignoreGenerated))
            continue
          captured++
          data.push({ slug, path: declared.path, origin: declared.origin, workspace: workspace.id })
          // Captured but empty (an unmounted volume?): still written, but not silently.
          if (!holdsAnyFile(path.join(staging, 'data', slug)))
            warnings.push(`"${declared.path}" was captured but holds no files`)
        }
      }

      // A selection (an exclusion is one too) that captured nothing would only produce a manifest.
      if ((wanted !== null || (options.exclude?.length ?? 0) > 0) && captured === 0) {
        await fs.promises.rm(staging, { recursive: true, force: true })
        return { ok: false, error: 'nothing was selected to back up' }
      }

      const manifest: BackupManifest = {
        version: 1,
        createdAt,
        hostname: os.hostname(),
        writtenBy: appVersion(),
        schema: CONFIG_SCHEMA,
        data,
        // Distinguishes "no dump for it" from "taken before the hook existed".
        ...(dumped.length === 0 ? {} : { dumps: dumped }),
      }
      fs.writeFileSync(path.join(staging, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)

      await createZip(staging, destination, password === null ? {} : { password })

      await fs.promises.rm(staging, { recursive: true, force: true })
      this.prune()
      // A successful run is the one moment this service knows a dead run's tree is not in use.
      this.sweepStaging()

      const stats = fs.statSync(destination)
      this.flags.set(name, { key: cacheKey({ sizeBytes: stats.size, createdAt }), encrypted: password !== null })
      if (options.automatic === true && this.lastAutomaticSeen !== null && this.lastAutomaticSeen.dir === dir)
        this.lastAutomaticSeen = { dir, at: Math.max(this.lastAutomaticSeen.at ?? 0, createdAt) }
      return { ok: true, file: { name, sizeBytes: stats.size, createdAt, encrypted: password !== null }, ...(warnings.length === 0 ? {} : { warnings }) }
    }
    catch (error) {
      await fs.promises.rm(staging, { recursive: true, force: true }).catch(() => {})
      await fs.promises.rm(destination, { force: true }).catch(() => {})
      return { ok: false, error: errorMessage(error) }
    }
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
      return await this.applyRestore(archivePath, options)
    }
    finally {
      if (lock !== null && !('heldBy' in lock))
        lock.release()
    }
  }

  // ------------------------------------------------------------- restore

  private async applyRestore(archivePath: string, options: RestoreCommandOptions): Promise<RestorePlan> {
    const password = options.password !== undefined && options.password.length > 0 ? options.password : null
    const plan = newRestorePlan(options)

    const admitted = await admitArchive(archivePath)
    if (!admitted.ok)
      return { ...plan, error: admitted.error }

    const staging = path.join(this.resolveDir(), stagingDirName('restore'))

    try {
      const opened = await this.openArchive(plan, admitted.entries, archivePath, staging, password)
      // A refusal before anything is written is answered, not thrown: the plan is the answer.
      if (!('ok' in opened))
        return opened

      const ctx = this.restoreContext(plan, options, opened.manifest, staging)

      const global = this.planGlobalItems(ctx)
      this.planWorkspaceItems(ctx)
      this.planDataItems(ctx, global)
      this.noteRestartRequired(ctx, global)

      if (!options.confirm) {
        // A dry run reports what would happen, before anything is written.
        plan.applied = [...ctx.actions.keys()].map(id => labelOf(plan, id))
        plan.appliedIds = [...ctx.actions.keys()]
        return plan
      }

      const failure = await this.runApply(ctx)
      this.registerCreatedWorkspaces(ctx)

      // A restore that failed partway still reloads what it wrote, so memory matches the disk.
      if (failure !== null) {
        this.reloadRestored(plan)
        throw failure
      }

      await this.stagePendingLoads(ctx)

      this.reloadRestored(plan)
      return plan
    }
    catch (error) {
      // Extraction precedes every write, so a rejected password changed nothing.
      if (isInvalidPassword(error))
        return { ...plan, encrypted: true, needsPassword: true, error: 'the password is wrong' }
      // Not transactional: say what already landed.
      const done = plan.applied.length > 0 ? ` — already applied: ${plan.applied.join(', ')}` : ''
      return { ...plan, error: `${errorMessage(error)}${done}` }
    }
    finally {
      fs.rmSync(staging, { recursive: true, force: true })
      // A killed restore leaves an unpacked tree; now the directory is known not to be in use.
      this.sweepStaging()
    }
  }

  /** The state every phase reads and writes, built once from the plan and the live sources. */
  private restoreContext(plan: AppRestorePlan, options: RestoreCommandOptions, manifest: BackupManifest, staging: string): RestoreContext {
    return {
      plan,
      options,
      sources: this.options.getSources(),
      staging,
      manifest,
      selects: selectionOf(options),
      actions: new Map<string, () => void | Promise<void>>(),
      archivedServers: new Map<string, ServerConfig[]>(),
      createdWorkspaces: new Map<string, BackupWorkspaceSource>(),
    }
  }

  /**
   * Unpacks the archive and refuses it before anything is written. A refusal is answered as a plan;
   * the one throw is a wrong password, which `applyRestore` maps to `needsPassword`.
   */
  private async openArchive(
    plan: AppRestorePlan,
    entries: Awaited<ReturnType<typeof listZip>>,
    archivePath: string,
    staging: string,
    password: string | null,
  ): Promise<OpenedArchive | RestorePlan> {
    plan.encrypted = entries.some(entry => entry.encrypted)
    if (plan.encrypted && password === null)
      return { ...plan, needsPassword: true, error: 'this backup is password-protected' }

    ensureStateDir(staging)
    const extracted = await extractZip(archivePath, staging, {
      names: entries.map(entry => entry.name),
      ...(password === null ? {} : { password }),
    })
    for (const name of extracted.skipped) {
      plan.skipped.push(`${name} (symbolic link, skipped)`)
      plan.skippedItems.push({ label: name, reasonKey: 'settings.restore.reasonSymbolicLink' })
    }

    const manifestPath = path.join(staging, MANIFEST)
    if (!fs.existsSync(manifestPath))
      return { ...plan, error: 'the archive has no manifest' }
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest

    // A newer schema is refused outright rather than reported as a half-restored setup.
    plan.archive = manifestInfo(manifest)
    if (manifest.schema !== undefined && manifest.schema > CONFIG_SCHEMA) {
      return {
        ...plan,
        error: `written by home-hosted ${manifest.writtenBy ?? 'a newer release'} (config schema ${manifest.schema}); this release understands schema ${CONFIG_SCHEMA}`,
      }
    }

    // The dump ids are joined into paths below, and an uploaded manifest is attacker controlled.
    const dumpsValid = manifest.dumps === undefined || (Array.isArray(manifest.dumps) && manifest.dumps.every(dump =>
      isRecord(dump) && !(workspaceIdSchema(dump.workspaceId) instanceof type.errors) && !(serverIdSchema(dump.serverId) instanceof type.errors)))
    if (!dumpsValid)
      return { ...plan, error: 'the archive\'s manifest names a dump with an invalid workspace or server id' }
    return { ok: true, manifest }
  }

  /**
   * The global slices: settings, secrets (plus one leaf per secret), and the TLS pair. Returns the
   * archive's own settings for the later phases.
   */
  private planGlobalItems(ctx: RestoreContext): ArchivedGlobal {
    const { plan, sources, staging, actions } = ctx
    const { secretsApply, addItem } = this.itemWriters(ctx)

    // ---------------------------------------------------------------- global
    const settingsText = readText(path.join(staging, 'global', 'settings.json'))
    const liftedGlobal = readableGlobalSettings(settingsText)
    const parsedGlobal = liftedGlobal === null ? null : parseGlobalSettings(liftedGlobal).config
    if (settingsText !== null && parsedGlobal === null) {
      plan.skipped.push('Global settings (the archive\'s settings are not valid)')
      plan.skippedItems.push({ label: 'Global settings', labelKey: 'settings.backup.entryGlobalSettings', reasonKey: 'settings.restore.reasonInvalidSettings' })
    }
    if (parsedGlobal !== null && liftedGlobal !== null) {
      // The lifted config is written: the archived file's stamp is one this release refuses.
      const globalText = `${JSON.stringify(liftedGlobal, null, 2)}\n`
      addItem({ id: GLOBAL_RESTORE_ITEMS.settings.id, label: 'Global settings', labelKey: 'settings.backup.entryGlobalSettings', kind: 'settings', restorable: true, note: null }, () => {
        writeFileAtomic(sources.globalSettingsPath, globalText)
      }, [...GLOBAL_RESTORE_ITEMS.settings.aliases])
    }

    const globalSecrets = readText(path.join(staging, 'global', 'secrets.json'))
    if (globalSecrets !== null) {
      addItem(
        { id: GLOBAL_RESTORE_ITEMS.credentials.id, label: 'Global secrets (accounts, API tokens)', labelKey: 'settings.backup.entryGlobalSecrets', kind: 'secrets', restorable: true, note: null },
        secretsApply('global', GLOBAL_RESTORE_ITEMS.credentials.id, sources.globalSecretsPath, globalSecrets),
        [...GLOBAL_RESTORE_ITEMS.credentials.aliases],
      )
      // One item per secret, so the password can come back without the API token; each merges by field.
      for (const part of secretParts('global', presentSecretKeys(parseSecrets(globalSecrets)))) {
        const leafId = `${GLOBAL_RESTORE_ITEMS.credentials.id}:${part.key}`
        addItem({
          id: leafId,
          label: `Global secrets: ${SECRET_LABELS[part.key]?.en ?? part.key}`,
          labelKey: 'settings.backup.restoreItemLabel',
          labelParams: { workspace: 'global', item: part.key },
          kind: 'secrets',
          restorable: true,
          note: null,
        }, () => {
          // The whole entry, when it is applied, already merges every field this one carries.
          if (actions.has(GLOBAL_RESTORE_ITEMS.credentials.id))
            return
          mergeIntoFile(sources.globalSecretsPath, globalSecrets, part.fields)
        },
        // The leaf's alias spelling (`secrets:password`), so `--exclude secrets` reaches it like its parent.
        GLOBAL_RESTORE_ITEMS.credentials.aliases.map(alias => `${alias}:${part.key}`))
      }
    }

    const tlsInArchive = path.join(staging, 'global', 'tls')
    if (fs.existsSync(tlsInArchive)) {
      const files = fs.readdirSync(tlsInArchive).filter(file => fs.statSync(path.join(tlsInArchive, file)).isFile())
      addItem({ id: GLOBAL_RESTORE_ITEMS.tls.id, label: 'TLS certificate', labelKey: 'settings.backup.entryTlsCertificate', kind: 'tls', restorable: true, note: null }, () => {
        ensureStateDir(sources.tlsDir)
        for (const file of files) {
          const mode = file.endsWith('.key.pem') ? { mode: 0o600 } : {}
          writeFileAtomic(path.join(sources.tlsDir, file), fs.readFileSync(path.join(tlsInArchive, file), 'utf8'), mode)
        }
      }, [...GLOBAL_RESTORE_ITEMS.tls.aliases])
    }
    return { settingsText, parsedGlobal }
  }

  /**
   * The two closures every planning phase writes through. `addItem` fills `actions` in call order and
   * `runApply` drains it in that order, so the sequence of `addItem` calls is the apply order.
   */
  private itemWriters(ctx: RestoreContext): {
    secretsApply: (scope: SecretScope, entryId: string, target: string, archived: string) => () => void
    addItem: (item: Omit<RestoreItem, 'selected'>, apply: (() => void | Promise<void>) | null, aliases?: string[]) => void
  } {
    const { plan, selects, actions } = ctx

    /**
     * Writes one archived secrets file, always by field: an archive carries only what its selection
     * captured, and the live file may hold secrets the archive predates.
     */
    const secretsApply = (scope: SecretScope, entryId: string, target: string, archived: string): (() => void) => {
      const parts = secretParts(scope, presentSecretKeys(parseSecrets(archived)))
      const take = parts.filter(part => !selects.isExcluded(`${entryId}:${part.key}`)
        && !part.fields.some(field => selects.isExcluded(`${entryId}:${field}`)))
      return (): void => {
        ensureStateDir(path.dirname(target))
        mergeIntoFile(target, archived, take.flatMap(part => part.fields))
      }
    }

    const addItem = (item: Omit<RestoreItem, 'selected'>, apply: (() => void | Promise<void>) | null, aliases: string[] = []): void => {
      if (apply === null) {
        plan.items.push({ ...item, selected: false })
        plan.skipped.push(`${item.label}${item.note === null ? '' : ` (${item.note})`}`)
        plan.skippedItems.push({
          label: item.label,
          ...(item.labelKey === undefined ? {} : { labelKey: item.labelKey }),
          ...(item.labelParams === undefined ? {} : { labelParams: item.labelParams }),
          // The note is the reason when there is one.
          reasonKey: item.noteKey ?? 'settings.restore.reasonUnrestorable',
          ...(item.noteParams === undefined ? {} : { reasonParams: item.noteParams }),
        })
        return
      }
      // `selectedBy`, the same rule the route's credential guard asks, so aliases are honoured alike.
      const selected = selectedBy(selects, aliases.length === 0 ? item : { ...item, aliases })
      plan.items.push({ ...item, selected })
      if (selected) {
        actions.set(item.id, apply)
      }
      else {
        plan.skipped.push(`${item.label} (not selected)`)
        plan.skippedItems.push({
          label: item.label,
          ...(item.labelKey === undefined ? {} : { labelKey: item.labelKey }),
          ...(item.labelParams === undefined ? {} : { labelParams: item.labelParams }),
          reasonKey: 'settings.restore.reasonNotSelected',
        })
      }
    }
    return { secretsApply, addItem }
  }

  /**
   * One item group per workspace the archive names. A workspace this host lacks is created, not
   * skipped; its directories are made only when a leaf applies, so a dry run writes nothing.
   */
  private planWorkspaceItems(ctx: RestoreContext): void {
    const { plan, sources, staging, actions, archivedServers, createdWorkspaces } = ctx
    // Optional: without a registry each workspace still restores under its own id.
    const archivedWorkspaces = new Map<string, ArchivedWorkspace>()
    for (const entry of readArchivedRegistry(path.join(staging, 'global', REGISTRY)))
      archivedWorkspaces.set(entry.id, entry)
    const { secretsApply, addItem } = this.itemWriters(ctx)

    const archiveWorkspaces = path.join(staging, 'workspaces')
    if (fs.existsSync(archiveWorkspaces)) {
      for (const entry of fs.readdirSync(archiveWorkspaces, { withFileTypes: true })) {
        if (!entry.isDirectory())
          continue
        const id = entry.name
        const dir = path.join(archiveWorkspaces, id)
        const settings = readText(path.join(dir, 'settings.json'))
        const servers = readText(path.join(dir, 'servers.config.json'))
        const jobs = readText(path.join(dir, 'jobs.config.json'))
        const secrets = readText(path.join(dir, 'secrets.json'))
        // The registry is the only place a label lives; fall back to the id.
        const archivedLabel = archivedWorkspaces.get(id)?.label ?? id

        // Created rather than skipped, so the data pass never matches across workspaces.
        const workspace = sources.workspaces.find(candidate => candidate.id === id)
          ?? createdWorkspaces.get(id)
          ?? (workspaceIdSchema(id) instanceof type.errors
            ? undefined
            : { id, label: archivedLabel, ...workspacePathsFor(this.options.dataRoot, id), servers: [] as ServerConfig[] })
        if (workspace === undefined) {
          plan.skipped.push(`${id} (not a usable workspace id)`)
          plan.skippedItems.push({ label: id, reasonKey: 'settings.restore.reasonInvalidWorkspace' })
          continue
        }
        if (!sources.workspaces.some(candidate => candidate.id === id))
          createdWorkspaces.set(id, workspace)

        if (settings !== null) {
          const liftedSettings = readableWorkspaceSettings(settings)
          if (liftedSettings !== null) {
            const settingsText = `${JSON.stringify(liftedSettings, null, 2)}\n`
            addItem({ id: `workspace:${id}:settings`, label: `${workspace.label}: Settings`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'settings' }, kind: 'settings', workspaceId: id, restorable: true, note: null }, () => {
              ensureStateDir(path.dirname(workspace.settingsPath))
              writeFileAtomic(workspace.settingsPath, settingsText)
            })
          }
          else {
            plan.skipped.push(`${workspace.label}: Settings (the archive's settings are not valid)`)
            plan.skippedItems.push({ label: `${workspace.label}: Settings`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'settings' }, reasonKey: 'settings.restore.reasonInvalidSettings' })
          }
        }

        if (servers !== null) {
          const parsed = readableServersFile(servers)
          const liftedServers = parsed === null ? null : liftArchived(JSON.parse(servers))
          if (parsed !== null && liftedServers !== null) {
            const serversText = `${JSON.stringify(liftedServers, null, 2)}\n`
            archivedServers.set(id, parsed)
            addItem({ id: `workspace:${id}:servers`, label: `${workspace.label}: Servers`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'servers' }, kind: 'servers', workspaceId: id, restorable: true, note: null }, () => {
              ensureStateDir(path.dirname(workspace.serversPath))
              writeFileAtomic(workspace.serversPath, serversText)
            })
          }
          else {
            plan.skipped.push(`${workspace.label}: Servers (the archive's servers are not valid)`)
            plan.skippedItems.push({ label: `${workspace.label}: Servers`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'servers' }, reasonKey: 'settings.restore.reasonInvalidServers' })
          }
        }

        if (jobs !== null) {
          const liftedJobs = readableJobsFile(jobs)
          if (liftedJobs !== null) {
            const jobsText = `${JSON.stringify(liftedJobs, null, 2)}\n`
            addItem({ id: `workspace:${id}:jobs`, label: `${workspace.label}: Jobs`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'jobs' }, kind: 'jobs', workspaceId: id, restorable: true, note: null }, () => {
              writeRestoredJobs(workspace.jobsPath, jobsText)
            })
          }
          else {
            plan.skipped.push(`${workspace.label}: Jobs (the archive's jobs are not valid)`)
            plan.skippedItems.push({ label: `${workspace.label}: Jobs`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'jobs' }, reasonKey: 'settings.restore.reasonInvalidJobs' })
          }
        }

        if (secrets !== null) {
          addItem({ id: `workspace:${id}:secrets`, label: `${workspace.label}: Secrets`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'secrets' }, kind: 'secrets', workspaceId: id, restorable: true, note: null }, secretsApply('workspace', `workspace:${id}:secrets`, workspace.secretsPath, secrets))
          for (const part of secretParts('workspace', presentSecretKeys(parseSecrets(secrets)))) {
            addItem({
              id: `workspace:${id}:secrets:${part.key}`,
              label: `${workspace.label}: ${SECRET_LABELS[part.key]?.en ?? part.key}`,
              labelKey: 'settings.backup.restoreItemLabel',
              labelParams: { workspace: workspace.label, item: part.key },
              kind: 'secrets',
              workspaceId: id,
              restorable: true,
              note: null,
            }, () => {
              if (actions.has(`workspace:${id}:secrets`))
                return
              ensureStateDir(path.dirname(workspace.secretsPath))
              mergeIntoFile(workspace.secretsPath, secrets, part.fields)
            })
          }
        }
      }
    }
  }

  /**
   * Data-path items and dumps. A data path is written only to a path a config declares. Runs after
   * the workspace phase: it reads `archivedServers` and the workspace items in `actions`.
   */
  private planDataItems(ctx: RestoreContext, global: ArchivedGlobal): void {
    const { plan, sources, staging, manifest, selects } = ctx
    const { addItem } = this.itemWriters(ctx)

    const { archiveAll, archiveTargets, instanceTargets } = this.collectDataTargets(ctx, global)

    const matchTarget = dataTargetMatcher(archiveTargets, instanceTargets)

    // Running entries, read at plan time so a dry run names the same paths the apply replaces.
    const runningOwners = new Set(
      (sources.runningServers?.() ?? []).map(entry => `${entry.workspaceId}:${entry.serverId}`),
    )

    this.planDumpItems(ctx)

    const archivedEntries = Array.isArray(manifest.data) ? manifest.data.filter(isRecord) : []
    for (const entry of archivedEntries) {
      const archivedPath = typeof entry.path === 'string' ? entry.path : ''
      const origin = typeof entry.origin === 'string' ? entry.origin : undefined
      const workspace = typeof entry.workspace === 'string' ? entry.workspace : undefined
      const from = path.join(staging, 'data', safeSlug(entry.slug) ?? legacySlug(archivedPath))
      const target = matchTarget(origin, workspace, archivedPath)
      const targetWorkspace = target?.workspace ?? workspace
      const base: Omit<RestoreItem, 'selected'> = {
        id: target === undefined ? `data:${archivedPath}` : `workspace:${target.workspace}:data:${target.path}`,
        label: target?.path ?? archivedPath,
        kind: 'data',
        restorable: false,
        note: null,
        ...(targetWorkspace === undefined ? {} : { workspaceId: targetWorkspace }),
      }
      const aliases = [`data:${archivedPath}`]

      if (target === undefined) {
        this.planUnplacedDataItem(ctx, archiveAll, { base, aliases, origin, workspace })
        continue
      }
      if (!fs.existsSync(from)) {
        addItem({ ...base, note: 'missing from the archive', noteKey: 'settings.backup.noteMissingFromArchive' }, null, aliases)
        continue
      }

      // Recorded at plan time, so a dry run shows what to stop before applying.
      const ownerId = target.origin.split(':')[0] ?? ''
      // The same rule as `addItem`, so an alias counts as covering the path.
      const covered = selectedBy(selects, { ...base, aliases })
      if (covered && runningOwners.has(`${target.workspace}:${ownerId}`))
        plan.replacedUnderRunning.push({ workspaceId: target.workspace, serverId: ownerId, path: target.path })

      addItem(
        { ...base, restorable: true, ...(target.path === archivedPath ? { note: null } : { note: `restored from ${archivedPath}`, noteKey: 'settings.backup.noteRestoredFrom', noteParams: { path: archivedPath } }) },
        // `cpSync` follows symlinks already in the destination, so each destination is checked where the
        // link resolves; links themselves are never recreated.
        () => copyTree(from, target.path, (_source, destination) => isInsideResolved(target.path, destination)),
        aliases,
      )
    }
  }

  /**
   * A dump is a restorable item so the selection can name it. Applying it writes nothing: the `load`
   * hook replays it after everything has landed.
   */
  private planDumpItems(ctx: RestoreContext): void {
    const { staging, manifest } = ctx
    const { addItem } = this.itemWriters(ctx)

    for (const dump of manifest.dumps ?? []) {
      const from = path.join(staging, 'dumps', dump.workspaceId, dump.serverId)
      if (!fs.existsSync(from))
        continue
      const id = `workspace:${dump.workspaceId}:dump:${dump.serverId}`
      addItem({
        id,
        label: `dump:${dump.serverId}`,
        kind: 'data',
        restorable: true,
        workspaceId: dump.workspaceId,
        note: null,
      }, () => {
        // Nothing to write here: the entry's `load` hook replays the dump.
      })
    }
  }

  /**
   * An archived data path nothing on this host will receive, reported with why: the backup's config
   * declares it but is not being restored, or neither config does.
   */
  private planUnplacedDataItem(
    ctx: RestoreContext,
    archiveAll: DataTarget[],
    placed: {
      base: Omit<RestoreItem, 'selected'>
      aliases: string[]
      origin: string | undefined
      workspace: string | undefined
    },
  ): void {
    const { addItem } = this.itemWriters(ctx)
    const { base, aliases, origin, workspace } = placed
    const declaredByBackup = archiveAll.some(candidate =>
      candidate.origin === origin && (workspace === undefined || candidate.workspace === workspace))
    addItem({
      ...base,
      note: declaredByBackup
        ? 'declared by the backup\'s config, which is not being restored'
        : 'not declared by this config, nor by the backup',
      noteKey: declaredByBackup
        ? 'settings.backup.noteDeclaredByBackup'
        : 'settings.backup.noteNotDeclared',
    }, null, aliases)
  }

  /**
   * Every data path a restore could write. `archiveAll` answers "did the backup's config declare it?"
   * for the report; `archiveTargets` holds only those from a servers file this restore applies.
   * An applied `global:settings` brings its own `includePaths`.
   */
  private collectDataTargets(ctx: RestoreContext, global: ArchivedGlobal): {
    archiveAll: DataTarget[]
    archiveTargets: DataTarget[]
    instanceTargets: DataTarget[]
  } {
    const { sources, actions, archivedServers } = ctx
    const { parsedGlobal } = global

    const instanceTargets: DataTarget[] = []
    for (const workspace of sources.workspaces) {
      for (const declared of this.declaredData(workspace.servers, sources.includePaths)) {
        if (!declared.included)
          continue
        instanceTargets.push({ workspace: workspace.id, path: declared.path, origin: declared.origin })
      }
    }

    const archivedIncludePaths = actions.has('global:settings') && parsedGlobal !== null
      ? parsedGlobal.backups.includePaths
      : sources.includePaths
    const archiveAll: DataTarget[] = []
    const archiveTargets: DataTarget[] = []
    for (const [id, servers] of archivedServers) {
      for (const declared of this.declaredData(servers, archivedIncludePaths)) {
        if (!declared.included)
          continue
        const target = { workspace: id, path: declared.path, origin: declared.origin }
        archiveAll.push(target)
        if (actions.has(`workspace:${id}:servers`))
          archiveTargets.push(target)
      }
    }

    return { archiveAll, archiveTargets, instanceTargets }
  }

  /** Whether the panel's own listener must restart — computed even for a dry run. */
  private noteRestartRequired(ctx: RestoreContext, global: ArchivedGlobal): void {
    const { plan, sources, actions } = ctx
    const { settingsText, parsedGlobal } = global

    if (parsedGlobal !== null && actions.has('global:settings') && settingsText !== null) {
      const currentText = readText(sources.globalSettingsPath)
      const current = readableGlobalSettings(currentText)
      plan.restartRequired = JSON.stringify(parsedGlobal.control) !== JSON.stringify(current === null ? null : (parseGlobalSettings(current).config?.control ?? null))
    }
  }

  /**
   * Runs every planned write in order, stopping at the first failure, which is returned for the
   * caller to reload what landed and rethrow.
   */
  private async runApply(ctx: RestoreContext): Promise<unknown> {
    const { plan, actions } = ctx

    let failure: unknown = null
    for (const [id, apply] of actions) {
      try {
        await apply()
      }
      catch (error) {
        failure = error
        break
      }
      plan.applied.push(labelOf(plan, id))
      plan.appliedIds.push(id)
    }
    return failure
  }

  /**
   * Registers the workspaces this restore created — last, and only those something was applied to:
   * a known but empty workspace is worse than an absent one.
   */
  private registerCreatedWorkspaces(ctx: RestoreContext): void {
    const { plan, createdWorkspaces } = ctx

    for (const workspace of createdWorkspaces.values()) {
      if (!plan.appliedIds.some(id => id.startsWith(`workspace:${workspace.id}:`)))
        continue
      this.options.ensureWorkspace?.({ id: workspace.id, label: workspace.label })
      plan.createdWorkspaces.push(workspace.id)
    }
  }

  /**
   * Stages each restored dump for its entry's own `load` hook, which runs on the entry's next start
   * (the hook needs a server that answers). Staged before the caller reloads, which reads `pendingLoad`.
   */
  private async stagePendingLoads(ctx: RestoreContext): Promise<void> {
    const { plan, staging, manifest, actions } = ctx
    const archivedDumps = manifest.dumps ?? []

    const pendingLoads: Array<{ workspaceId: string, serverId: string, staged: string }> = []
    for (const entry of archivedDumps) {
      if (!plan.appliedIds.some(id => id.startsWith(`workspace:${entry.workspaceId}:`)))
        continue
      // Deselecting `workspace:<id>:dump:<server>` must not load it.
      if (!actions.has(`workspace:${entry.workspaceId}:dump:${entry.serverId}`))
        continue
      // The archive's config, not the live one: `sources` still describes the host as it was.
      const archivedServers = readArchivedServers(staging, entry.workspaceId)
      const server = archivedServers.find(candidate => candidate.id === entry.serverId)
      // The dump is still restored as a file when the entry has no `load` hook; say so.
      if (server?.load === undefined || server.load === null) {
        plan.skipped.push(`the dump for "${entry.serverId}" was restored but this entry has no load hook`)
        continue
      }
      const dumpDir = path.join(staging, 'dumps', entry.workspaceId, entry.serverId)
      if (!fs.existsSync(dumpDir)) {
        plan.skipped.push(`the dump for "${entry.serverId}" is missing from the archive`)
        continue
      }
      const staged = path.join(this.options.dataRoot, PENDING_LOAD, entry.workspaceId, entry.serverId)
      await copyTree(dumpDir, staged, () => true)
      pendingLoads.push({ workspaceId: entry.workspaceId, serverId: entry.serverId, staged })
      plan.hooks = [...(plan.hooks ?? []), {
        serverId: entry.serverId,
        workspaceId: entry.workspaceId,
        action: 'load',
        ok: true,
        output: 'staged — runs when this entry next starts',
      }]
    }

    for (const load of pendingLoads)
      this.options.onLoadPending?.(load.workspaceId, load.serverId, load.staged)
  }

  /** The panel re-reads the restored settings and servers, so what the archive brought exists immediately. */
  private reloadRestored(plan: RestorePlan & { appliedIds: string[] }): void {
    if (this.options.onRestored === undefined || !plan.appliedIds.some(id => RELOADABLE.test(id)))
      return
    plan.reloaded = true
    this.options.onRestored()
  }

  /** Selectable entries: the three global slices, then one per workspace. */
  private entries(sources: BackupSources): BackupEntry[] {
    const missing = (path: string, key: string): Pick<BackupEntry, 'note' | 'noteKey'> => {
      const absent = this.missingNote(path)
      return absent === null ? { note: null } : { note: absent, noteKey: key }
    }
    const entries: BackupEntry[] = [
      { id: 'global:settings', label: 'Global settings', labelKey: 'settings.backup.entryGlobalSettings', kind: 'settings', ...missing(sources.globalSettingsPath, 'settings.backup.noteMissing'), items: [] },
      { id: 'global:secrets', label: 'Global secrets (accounts, API tokens)', labelKey: 'settings.backup.entryGlobalSecrets', kind: 'secrets', ...missing(sources.globalSecretsPath, 'settings.backup.noteMissing'), items: this.secretItems('global', 'global:secrets', sources.globalSecretsPath) },
      { id: 'global:tls', label: 'TLS certificate', labelKey: 'settings.backup.entryTlsCertificate', kind: 'tls', ...missing(sources.tlsDir, 'settings.backup.noteMissing'), items: [] },
    ]

    for (const workspace of sources.workspaces) {
      entries.push({
        id: `workspace:${workspace.id}`,
        label: workspace.label,
        kind: 'workspace',
        workspaceId: workspace.id,
        note: null,
        items: this.workspaceItems(workspace, sources.includePaths),
      })
    }

    return entries
  }

  /**
   * One leaf per secret, so one can come back without the others. Derived from the file's own keys,
   * so a secret added later appears without a second list.
   */
  private secretItems(scope: SecretScope, entryId: string, path: string): BackupEntry['items'] {
    const present = presentSecretKeys(parseSecrets(readText(path) ?? ''))
    const parts = secretParts(scope, present)
    // Every known slot is listed, set or not; an unknown key in the file is listed as its own name.
    const known = KNOWN_SECRET_KEYS[scope]
    const missing = known.filter(key => !parts.some(part => part.key === key) && !LEGACY_SECRET_SLOTS.has(key))
    return [
      ...parts.map(part => ({
        id: `${entryId}:${part.key}`,
        label: SECRET_LABELS[part.key]?.en ?? part.key,
        ...(SECRET_LABELS[part.key]?.key === undefined ? {} : { labelKey: SECRET_LABELS[part.key]!.key }),
        kind: 'secrets' as const,
        secret: part.key,
        included: true,
        note: null,
      })),
      ...missing.map(key => ({
        id: `${entryId}:${key}`,
        label: SECRET_LABELS[key]?.en ?? key,
        ...(SECRET_LABELS[key]?.key === undefined ? {} : { labelKey: SECRET_LABELS[key]!.key }),
        kind: 'secrets' as const,
        secret: key,
        included: false,
        // The same wording and key as a missing file.
        note: 'not set',
        noteKey: 'settings.backup.noteMissing',
      })),
    ]
  }

  private workspaceItems(workspace: BackupWorkspaceSource, includePaths: string[]): BackupEntry['items'] {
    const id = workspace.id
    const note = (path: string): Pick<BackupEntry['items'][number], 'note' | 'noteKey'> => {
      const absent = this.missingNote(path)
      return absent === null ? { note: null } : { note: absent, noteKey: 'settings.backup.noteMissing' }
    }
    const items: BackupEntry['items'] = [
      { id: `workspace:${id}:settings`, label: 'Settings', labelKey: 'settings.backup.leafSettings', kind: 'settings', included: true, ...note(workspace.settingsPath) },
      { id: `workspace:${id}:servers`, label: 'Servers', labelKey: 'settings.backup.leafServers', kind: 'servers', included: true, ...note(workspace.serversPath) },
      { id: `workspace:${id}:jobs`, label: 'Jobs', labelKey: 'settings.backup.leafJobs', kind: 'jobs', included: true, ...note(workspace.jobsPath) },
      // The whole-file leaf is what older clients send; the per-secret leaves follow it.
      { id: `workspace:${id}:secrets`, label: 'Secrets', labelKey: 'settings.backup.leafSecrets', kind: 'secrets', included: true, ...note(workspace.secretsPath) },
      ...this.secretItems('workspace', `workspace:${id}:secrets`, workspace.secretsPath),
    ]

    for (const declared of this.declaredData(workspace.servers, includePaths)) {
      items.push({
        id: `workspace:${id}:data:${declared.path}`,
        label: declared.path,
        kind: 'data',
        path: declared.path,
        origin: declared.origin,
        included: declared.included,
        note: declared.note,
        ...(declared.noteKey === undefined ? {} : { noteKey: declared.noteKey }),
        ...(declared.noteParams === undefined ? {} : { noteParams: declared.noteParams }),
        ignoreGenerated: declared.ignoreGenerated,
      })
    }

    return items
  }

  /** Declared data paths, vetoing any that contains the archive directory (it would contain itself). */
  private declaredData(servers: ServerConfig[], includePaths: string[]): BackupPath[] {
    const archiveDir = path.resolve(this.resolveDir())
    return resolveBackupPaths(servers, includePaths, this.backupVars(servers)).map((entry) => {
      if (entry.included && isInside(entry.path, archiveDir))
        return { ...entry, included: false, note: 'contains the backup directory', noteKey: 'settings.backup.noteContainsBackupDir' }
      return entry
    })
  }

  /** The `{dataRoot}` a config expands to, without a module-level state root. */
  private backupVars(servers: ServerConfig[]): BackupVars {
    const first = servers[0]
    return {
      projectDir,
      // The `.hh` directory the panel passes sits directly under the real `dataRoot`.
      dataRoot: first === undefined
        ? path.dirname(path.resolve(this.options.dataRoot))
        : String(serverTemplateVars(first).dataRoot ?? projectDir),
      home: os.homedir(),
    }
  }

  /**
   * Reclaims staging trees (capture or restore) a killed run left behind, where no `catch` ran. The
   * owner's pid decides, never an age: another live run's tree is a capture in progress.
   */
  private sweepStaging(): void {
    const dir = this.resolveDir()
    let names: string[]
    try {
      names = fs.readdirSync(dir)
    }
    catch {
      return
    }

    for (const name of names) {
      const owner = stagingOwner(name)
      if (owner === null || owner === process.pid || isProcessAlive(owner))
        continue
      try {
        fs.rmSync(path.join(dir, name), { recursive: true, force: true })
      }
      catch {
        // A tree this process may not remove is the next run's attempt, not a backup failure.
      }
    }
  }

  /** Newest-first listing, without the encryption flag, which needs a read. */
  private scan(): Array<Omit<BackupFile, 'encrypted'>> {
    const dir = this.resolveDir()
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

  /** Single-flight: a state frame must never queue a pile of reads. */
  private scheduleRefresh(): Promise<void> {
    this.refreshing ??= this.refresh().finally(() => {
      this.refreshing = null
    })
    return this.refreshing
  }

  private async refresh(): Promise<void> {
    const dir = this.resolveDir()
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

  private missingNote(target: string): string | null {
    return fs.existsSync(target) ? null : 'not set'
  }

  /** Copies one source into the staging tree; false when there was nothing there. */
  private async copyInto(staging: string, relative: string, source: string, ignoreGenerated = false): Promise<boolean> {
    if (!fs.existsSync(source))
      return false
    const target = path.join(staging, relative)
    ensureStateDir(path.dirname(target))
    // Never copy the archive directory into itself. Both sides resolved: `copyTree` walks the real path
    // of a declared root that is itself a link.
    const archiveDir = resolveExisting(path.resolve(this.resolveDir()))
    const root = resolveExisting(path.resolve(source))
    await copyTree(source, target, (from) => {
      const resolved = path.resolve(from)
      if (isInside(archiveDir, resolved))
        return false
      // Secrets never travel raw, nor the temp copy a crashed atomic write leaves.
      if (isSecretDocument(path.basename(resolved)))
        return false
      if (!ignoreGenerated || resolved === root)
        return true
      return !isGeneratedPath(path.relative(root, resolved))
    })
    return true
  }

  /**
   * Drops the oldest archives past their own limit: `schedule.keep` for automatic ones, `keep` for
   * the rest, so a scheduled pass never prunes a hand-taken archive.
   */
  private prune(): void {
    const config = this.options.getConfig()
    const files = this.list()
    const automatic = files.filter(isAutomatic)
    const manual = files.filter(file => ARCHIVE_NAME.exec(file.name)?.[1] === MANUAL_PREFIX)

    for (const file of automatic.slice(config.schedule.keep)) this.remove(file.name)
    for (const file of manual.slice(config.keep)) this.remove(file.name)
    this.sweepPartials()
  }

  /**
   * An archive killed mid-write leaves its `.<name>.partial` behind (`createZip` renames only on
   * success). An hour old is never a write in progress — a live one keeps touching its mtime.
   */
  private sweepPartials(now = Date.now()): void {
    const dir = this.resolveDir()
    let names: string[] = []
    try {
      names = fs.readdirSync(dir)
    }
    catch {
      return
    }
    for (const name of names.filter(entry => entry.startsWith('.') && entry.endsWith(`${SUFFIX}.partial`))) {
      const file = path.join(dir, name)
      try {
        if (now - fs.statSync(file).mtimeMs > 60 * 60_000)
          fs.rmSync(file, { force: true })
      }
      catch {
        // gone already, or not ours to remove
      }
    }
  }

  /** When the newest automatic archive was written, or null when there is none. */
  private lastAutomatic(): number | null {
    const dir = this.resolveDir()
    if (this.lastAutomaticSeen?.dir !== dir)
      this.lastAutomaticSeen = { dir, at: this.scan().find(isAutomatic)?.createdAt ?? null }
    return this.lastAutomaticSeen.at
  }

  /** Runs one scheduled pass when it is due: cheap on every panel tick, never blocking, never two at once. */
  tick(now = Date.now()): void {
    if (this.disposed || this.running)
      return
    const config = this.options.getConfig()
    if (!config.enabled || config.schedule.intervalMs <= 0)
      return

    // The newest archive is the durable clock; the last attempt bounds a pass that wrote none.
    const last = this.lastAutomatic()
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
    void this.create({ automatic: true, ...scopeSelection(config.schedule.scope) })
      .then((result) => {
        // Remembered for the page: a silent failure looks like a schedule not yet due.
        if (result.ok) {
          this.scheduleError = null
          for (const warning of result.warnings ?? [])
            logger.warn('the scheduled backup', warning)
          return
        }
        this.scheduleError = { message: result.error ?? 'the scheduled backup failed', at: Date.now() }
        logger.warn('the scheduled backup failed', result.error)
      })
      .catch((error: unknown) => {
        this.scheduleError = { message: errorMessage(error), at: Date.now() }
        logger.error('the scheduled backup failed', error)
      })
      .finally(() => {
        this.running = false
      })
  }

  private resolveDir(): string {
    const configured = this.options.getConfig().dir
    return path.isAbsolute(configured) ? configured : path.resolve(this.options.dataRoot, configured)
  }
}

/** Whether an archive came from the schedule rather than from a person. */
function isAutomatic(file: { name: string }): boolean {
  return ARCHIVE_NAME.exec(file.name)?.[1] === AUTO_PREFIX
}

/** The label of one item, for `applied`; items are built before actions run. */
function labelOf(plan: RestorePlan, id: string): string {
  return plan.items.find(item => item.id === id)?.label ?? id
}

/**
 * Restores only `fields` from an archived secrets document into a live one, leaving other keys alone
 * and clearing a selected field the archive does not carry.
 */
function mergeIntoFile(target: string, archived: string, fields: string[]): void {
  const current = parseSecrets(readText(target) ?? '')
  const merged = mergeSecrets(current, parseSecrets(archived), fields)
  writeFileAtomic(target, `${JSON.stringify(merged, null, 2)}\n`, { mode: 0o600 })
}

/** What an archive says about where it came from; both fields absent on older archives. */
function manifestInfo(manifest: BackupManifest): NonNullable<RestorePlan['archive']> {
  return {
    ...(manifest.writtenBy === undefined ? {} : { writtenBy: manifest.writtenBy }),
    ...(manifest.schema === undefined ? {} : { schema: manifest.schema }),
  }
}

/**
 * `servers.config.json` as a readability gate, lifted first when older; the store applies the
 * workspace's own defaults on the next load. `null` means unreadable.
 */
function readableServersFile(text: string): ServerConfig[] | null {
  try {
    const lifted = liftArchived(JSON.parse(text))
    if (lifted === null)
      return null
    const result = parseServersFile(lifted, {})
    return result.errors.length === 0 ? result.servers : null
  }
  catch {
    return null
  }
}

/** A workspace settings file is adopted only when this release can read it, lifted when older. */
function readableWorkspaceSettings(text: string): Record<string, unknown> | null {
  try {
    const lifted = liftArchived(JSON.parse(text))
    return lifted !== null && parseWorkspaceSettings(lifted).config !== null ? lifted : null
  }
  catch {
    return null
  }
}

/**
 * `jobs.config.json` under the same gate as the servers file. One unrunnable job refuses the file:
 * a half-applied schedule fires some jobs and says nothing about the rest.
 */
function readableJobsFile(text: string): Record<string, unknown> | null {
  try {
    const lifted = liftArchived(JSON.parse(text))
    if (lifted === null)
      return null
    const parsed = jobsFileSchema(lifted)
    if (parsed instanceof type.errors)
      return null
    for (const job of parsed.jobs) {
      if (jobProblems(job).length > 0)
        return null
    }
    return lifted
  }
  catch {
    return null
  }
}

/**
 * Writes a restored `jobs.config.json`, keeping the replaced file as `<file>.bak` (the name
 * `migrate` uses) when there was one.
 */
function writeRestoredJobs(file: string, text: string): void {
  if (fs.existsSync(file))
    fs.copyFileSync(file, `${file}.bak`)
  writeFileAtomic(file, text)
}
