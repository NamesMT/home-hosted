import type { ConfigMigration } from '#src/config/migrations'
import type { ResolvedServersFile, ResolvedWorkspaceConfig, ResolvedWorkspaceSettings } from '#src/config/schema'
import type {
  DdnsConfig,
  DdnsPatch,
  LogsConfig,
  NotificationsConfig,
  ServerConfig,
  ServerDefaults,
  ServerPatch,
  WorkspaceSettingsPatch,
} from '#src/shared/contracts'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { invocation } from '#src/cli/io'
import { ConfigChangeLog } from '#src/config/change-log'
import { planConfigMigrations, UNSTAMPED_SCHEMA } from '#src/config/migrations'
import { parseServersFile, parseWorkspaceSettings, stampConfig } from '#src/config/parse'
import { applyPatch, DDNS_MERGE_KEYS, EMPTY_MERGE_KEYS, keepDeployExtras, NOTIFICATION_MERGE_KEYS, SERVER_MERGE_KEYS } from '#src/config/patch'
import {
  ddnsConfigSchema,
  defaultsSchema,
  logsSchema,
  mergeDefaults,
  notificationsSchema,
  serverSchema,
  serversFileSchema,
  workspaceSettingsSchema,
} from '#src/config/schema'
import { SEED_SERVERS_FILE, SEED_WORKSPACE_SETTINGS } from '#src/config/seed'
import { assertSaveable, ConfigError, draftGroup } from '#src/config/settings'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { validateDdnsConfig } from '#src/providers/ddns'
import { targetProblem } from '#src/providers/webhook'
import { deploySecretProblem, duplicateWebhookIds, entryHasJobFields } from '#src/shared/contracts'
import { isRecord } from '#src/shared/shape'

export { ConfigError }
export type { ResolvedServersFile, ResolvedWorkspaceSettings }

interface ReadResult {
  text: string | null
  parsed: unknown
  missing: boolean
  /** Set when the file is there but not JSON; `parsed` is null then. */
  parseError: string | null
}

function readFile(file: string): ReadResult {
  let text: string
  try {
    // A Windows editor saves a BOM, which `JSON.parse` refuses.
    text = readStateFile(file)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return { text: null, parsed: null, missing: true, parseError: null }
    return { text: null, parsed: null, missing: false, parseError: (error as Error).message }
  }
  try {
    return { text, parsed: JSON.parse(text), missing: false, parseError: null }
  }
  catch (error) {
    return { text, parsed: null, missing: false, parseError: (error as Error).message }
  }
}

/**
 * One workspace's settings file and servers file. Reads are tolerant (unknown keys are reported,
 * not fatal), and a revision that cannot be parsed never replaces what is already running.
 */
export class WorkspaceStore {
  private rawSettings: Record<string, unknown> = {}
  private rawServers: Record<string, unknown> = {}
  private liveSettings: unknown = null
  private liveServers: unknown = null
  /** The last revision that parsed. */
  private liveSettingsText: string | null = null
  private liveServersText: string | null = null
  /** The bytes a save patches, and so may replace. */
  private trustedSettingsText: string | null = null
  private trustedServersText: string | null = null
  /** The bytes last looked at, so an unchanged file (ours, or a broken edit) is not re-read. */
  private seenSettingsText: string | null = null
  private seenServersText: string | null = null
  private resolvedConfig!: ResolvedWorkspaceConfig
  /** A JSON parse failure, kept apart from a schema problem so `apply()` cannot clear it. */
  private settingsParseError: string | null = null
  private serversParseError: string | null = null
  private settingsError: string | null = null
  private serversError: string | null = null
  private warnings: string[] = []
  private settingsSchemaVersion = UNSTAMPED_SCHEMA
  private serversSchemaVersion = UNSTAMPED_SCHEMA
  private readonly listeners = new Set<() => void>()
  private readonly conflictListeners = new Set<() => void>()
  readonly changeLog: ConfigChangeLog

  constructor(
    private readonly workspaceId: string,
    private readonly settingsFile: string,
    private readonly serversFile: string,
    private readonly seedSettings: Record<string, unknown> = SEED_WORKSPACE_SETTINGS,
    private readonly seedServers: Record<string, unknown> = SEED_SERVERS_FILE,
  ) {
    this.changeLog = ConfigChangeLog.beside(serversFile)
  }

  /** The files as they would be saved now, for undoing a change. */
  get raw(): { settings: Record<string, unknown>, servers: Record<string, unknown> } {
    return { settings: this.rawSettings, servers: this.rawServers }
  }

  get id(): string {
    return this.workspaceId
  }

  get path(): string {
    return this.serversFile
  }

  get settingsPath(): string {
    return this.settingsFile
  }

  get config(): ResolvedWorkspaceConfig {
    return this.resolvedConfig
  }

  get servers(): ServerConfig[] {
    return this.resolvedConfig.servers
  }

  get defaults(): ServerDefaults {
    return this.resolvedConfig.defaults
  }

  get logs(): LogsConfig {
    return this.resolvedConfig.logs
  }

  get notifications(): NotificationsConfig {
    return this.resolvedConfig.notifications
  }

  get ddns(): DdnsConfig {
    return this.resolvedConfig.ddns
  }

  get configError(): string | null {
    return [
      this.settingsParseError ?? this.settingsError,
      this.serversParseError ?? this.serversError,
    ].filter(error => error !== null).join('; ') || null
  }

  /** The files behind `configError`, so a refusal can name the one to edit. */
  get brokenConfigFiles(): string[] {
    const broken: string[] = []
    if (this.settingsParseError !== null || this.settingsError !== null)
      broken.push(this.settingsFile)
    if (this.serversParseError !== null || this.serversError !== null)
      broken.push(this.serversFile)
    return broken
  }

  get configWarnings(): string[] {
    return [...this.warnings]
  }

  get configSchemaVersion(): number {
    return Math.max(this.settingsSchemaVersion, this.serversSchemaVersion)
  }

  /**
   * Pending steps for both files, each planned from its own schema version. A file that cannot be
   * parsed is not a candidate: it belongs in `configError` alone.
   */
  get pendingMigrations(): ConfigMigration[] {
    if (this.settingsParseError !== null || this.serversParseError !== null)
      return []
    return [...new Set([
      ...planConfigMigrations(this.settingsSchemaVersion, { kind: 'workspace-settings' }).steps,
      ...planConfigMigrations(this.serversSchemaVersion, { kind: 'servers' }).steps,
    ])].sort((a, b) => a.to - b.to)
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Told when a save was refused because a file changed on disk, so its owner can reload it. */
  onConflict(listener: () => void): () => void {
    this.conflictListeners.add(listener)
    return () => this.conflictListeners.delete(listener)
  }

  get listenerCount(): number {
    return this.listeners.size
  }

  getServer(id: string): ServerConfig | undefined {
    return this.servers.find(server => server.id === id)
  }

  /** Reads both files, seeding a missing one; `{ write: false }` reads a missing file as its seed without creating it. */
  load(options: { write?: boolean } = {}): void {
    this.read(options.write !== false)
    this.apply({ edited: true })
    this.notify()
  }

  /** Re-reads only when the bytes changed. An unparseable revision is reported while the running config is kept. */
  reloadFromDisk(): { changed: boolean, applied: boolean, error: string | null } {
    const settings = readFile(this.settingsFile)
    const servers = readFile(this.serversFile)
    if (settings.missing || servers.missing) {
      this.markGone(settings.missing ? this.settingsFile : this.serversFile)
      return { changed: false, applied: false, error: this.configError }
    }

    let changed = false
    let applied = false

    for (const side of ['settings', 'servers'] as const) {
      const read = side === 'settings' ? settings : servers
      const seen = side === 'settings' ? this.seenSettingsText : this.seenServersText
      const file = side === 'settings' ? this.settingsFile : this.serversFile

      if (read.text === seen)
        continue
      changed = true
      if (side === 'settings')
        this.seenSettingsText = read.text
      else
        this.seenServersText = read.text

      if (read.parseError !== null) {
        const message = `cannot parse ${path.basename(file)}: ${read.parseError}`
        if (side === 'settings')
          this.settingsParseError = message
        else
          this.serversParseError = message
        continue
      }

      if (side === 'settings') {
        this.settingsParseError = null
        this.liveSettings = read.parsed
        this.liveSettingsText = read.text
      }
      else {
        this.serversParseError = null
        this.liveServers = read.parsed
        this.liveServersText = read.text
      }
      applied = true
    }

    if (!changed && !applied && this.configError === null)
      return { changed: false, applied: false, error: null }

    this.apply({ edited: true })
    this.notify()
    return { changed, applied, error: this.configError }
  }

  private markGone(file: string): void {
    const message = `${path.basename(file)} is gone`
    if (file === this.settingsFile)
      this.settingsError = message
    else
      this.serversError = message
  }

  private read(write = true): void {
    let settings = readFile(this.settingsFile)
    if (settings.missing) {
      const seed = stampConfig(structuredClone(this.seedSettings))
      const text = `${JSON.stringify(seed, null, 2)}\n`
      if (write)
        writeFileAtomic(this.settingsFile, text)
      settings = { text, parsed: seed, missing: false, parseError: null }
    }
    let servers = readFile(this.serversFile)
    if (servers.missing) {
      const seed = stampConfig(structuredClone(this.seedServers))
      const text = `${JSON.stringify(seed, null, 2)}\n`
      if (write)
        writeFileAtomic(this.serversFile, text)
      servers = { text, parsed: seed, missing: false, parseError: null }
    }

    this.seenSettingsText = settings.text
    this.seenServersText = servers.text
    this.settingsParseError = settings.parseError === null ? null : `cannot parse ${path.basename(this.settingsFile)}: ${settings.parseError}`
    this.serversParseError = servers.parseError === null ? null : `cannot parse ${path.basename(this.serversFile)}: ${servers.parseError}`
    if (settings.parseError === null) {
      this.liveSettings = settings.parsed
      this.liveSettingsText = settings.text
    }
    if (servers.parseError === null) {
      this.liveServers = servers.parsed
      this.liveServersText = servers.text
    }
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  updateServer(id: string, patch: ServerPatch, options: { dryRun?: boolean } = {}): ServerConfig {
    return this.editServer(id, patch, options).server
  }

  editServer(id: string, patch: ServerPatch, options: { dryRun?: boolean, ifPreview?: string } = {}) {
    const list = (this.rawServers.servers as Record<string, unknown>[] | undefined) ?? []
    const index = list.findIndex(entry => entry.id === id)
    if (index < 0)
      throw new ConfigError(`unknown server "${id}"`, 'UNKNOWN_SERVER')

    const draft = structuredClone(this.rawServers)
    const entry = (draft.servers as Record<string, unknown>[])[index]!
    const before = { ...entry }
    applyPatch(entry, patch as Record<string, unknown>, SERVER_MERGE_KEYS)
    keepDeployExtras(before, entry)

    const validated = this.validateServer(entry, `servers[${index}]`)
    if (options.dryRun || options.ifPreview !== undefined) {
      const previewId = editFingerprint(this.path, this.getServer(id)!, before, patch, validated)
      if (options.ifPreview !== undefined && options.ifPreview !== previewId)
        throw new ConfigError('This edit no longer matches the preview. Preview again and confirm the revised change.', 'STALE_PREVIEW')
      if (options.dryRun)
        return { server: validated, previewId }
    }
    return { server: validated, changeId: this.commitServers(draft) }
  }

  updateDefaults(patch: NonNullable<WorkspaceSettingsPatch['defaults']>): ServerDefaults {
    const draft = structuredClone(this.rawSettings)
    const defaults = draftGroup<ServerDefaults>(draft, 'defaults', patch, SERVER_MERGE_KEYS, defaultsSchema)
    this.commitSettings(draft)
    return defaults
  }

  updateLogs(patch: NonNullable<WorkspaceSettingsPatch['logs']>): LogsConfig {
    const draft = structuredClone(this.rawSettings)
    const logs = draftGroup<LogsConfig>(draft, 'logs', patch, EMPTY_MERGE_KEYS, logsSchema)
    this.commitSettings(draft)
    return logs
  }

  updateNotifications(patch: NonNullable<WorkspaceSettingsPatch['notifications']>): NotificationsConfig {
    const draft = structuredClone(this.rawSettings)
    const notifications = this.draftNotifications(draft, patch)
    this.commitSettings(draft)
    return notifications
  }

  /**
   * `defaults`, `logs` and `notifications` in one write: every group is validated before any is saved,
   * so a refusal changes nothing.
   */
  updateSettingsGroups(patch: Pick<WorkspaceSettingsPatch, 'defaults' | 'logs' | 'notifications'>): void {
    const draft = structuredClone(this.rawSettings)
    if (patch.defaults !== undefined)
      draftGroup(draft, 'defaults', patch.defaults, SERVER_MERGE_KEYS, defaultsSchema)
    if (patch.logs !== undefined)
      draftGroup(draft, 'logs', patch.logs, EMPTY_MERGE_KEYS, logsSchema)
    if (patch.notifications !== undefined)
      this.draftNotifications(draft, patch.notifications)
    this.commitSettings(draft)
  }

  private draftNotifications(draft: Record<string, unknown>, patch: NonNullable<WorkspaceSettingsPatch['notifications']>): NotificationsConfig {
    const notifications = draftGroup<NotificationsConfig>(draft, 'notifications', patch, NOTIFICATION_MERGE_KEYS, notificationsSchema)

    // Ids key the cooldown and last result; refused here because a schema predicate breaks `toJsonSchema`.
    const duplicates = duplicateWebhookIds(notifications.destinations)
    if (duplicates.length > 0)
      throw new ConfigError(`notifications: duplicate webhook id ${duplicates.map(id => `"${id}"`).join(', ')}`)

    if (notifications.quietHours !== undefined && notifications.quietHours.from === notifications.quietHours.to)
      throw new ConfigError('notifications: quietHours.from and quietHours.to are the same time — leave the hours out to switch them off')

    // The API is a second door to the list the page already guards.
    for (const target of notifications.destinations) {
      // A Telegram destination's token may arrive later, so only a webhook URL is refused here.
      if (target.kind !== 'webhook')
        continue
      const problem = targetProblem(target, { requireUrl: true })
      if (problem !== null)
        throw new ConfigError(`notifications: webhook "${target.id}" ${problem}`)
    }
    return notifications
  }

  /** Merges the nested groups and replaces the `accounts` and `domains` lists whole. */
  updateDdns(patch: DdnsPatch): DdnsConfig {
    const draft = structuredClone(this.rawSettings)
    const parsed = draftGroup<DdnsConfig>(draft, 'ddns', patch, DDNS_MERGE_KEYS, ddnsConfigSchema)

    const problems = validateDdnsConfig(parsed)
    if (problems.length > 0)
      throw new ConfigError(`ddns: ${problems.join('; ')}`)

    this.commitSettings(draft)
    return parsed
  }

  addServer(input: Record<string, unknown>): ServerConfig {
    const draft = structuredClone(this.rawServers)
    const list = (draft.servers as Record<string, unknown>[] | undefined) ?? (draft.servers = [])
    if (list.some(entry => entry.id === input.id))
      throw new ConfigError(`server "${String(input.id)}" already exists`)

    const index = list.length
    list.push(structuredClone(input))
    const validated = this.validateServer(list[index]!, `servers[${index}]`)
    this.commitServers(draft)
    return validated
  }

  /** Creates the entry, or replaces a same-id one outright; `created` lets the route answer 201 or 200. */
  putServer(input: Record<string, unknown>): { server: ServerConfig, created: boolean } {
    const draft = structuredClone(this.rawServers)
    const list = (draft.servers as Record<string, unknown>[] | undefined) ?? (draft.servers = [])
    const found = list.findIndex(entry => entry.id === input.id)
    const created = found < 0

    // Replace in place to keep the list order; a create appends.
    const index = created ? list.length : found
    list[index] = structuredClone(input)
    const validated = this.validateServer(list[index]!, `servers[${index}]`)
    this.commitServers(draft)
    return { server: validated, created }
  }

  removeServer(id: string): void {
    const draft = structuredClone(this.rawServers)
    const list = (draft.servers as Record<string, unknown>[] | undefined) ?? []
    const before = list.length
    draft.servers = list.filter(entry => entry.id !== id)
    if ((draft.servers as unknown[]).length === before)
      throw new ConfigError(`unknown server "${id}"`, 'UNKNOWN_SERVER')
    this.commitServers(draft)
  }

  /** Writes both JSON schemas beside this store's own files, never under a module-level default. */
  writeJsonSchema(): void {
    this.writeSchema(path.join(path.dirname(this.settingsFile), 'settings.schema.json'), workspaceSettingsSchema)
    this.writeSchema(path.join(path.dirname(this.serversFile), `${path.basename(this.serversFile, '.json')}.schema.json`), serversFileSchema)
  }

  private writeSchema(file: string, schema: { toJsonSchema: () => unknown }): void {
    const text = JSON.stringify(schema.toJsonSchema(), null, 2)
    const current = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null
    if (current !== text)
      writeFileAtomic(file, text)
  }

  /** One entry against the schema and `serverKindProblems`, which sees the entry's own keys before defaults merge in. */
  private validateServer(entry: Record<string, unknown>, label: string): ServerConfig {
    const parsed = serverSchema(mergeDefaults(this.defaults as unknown as Record<string, unknown>, entry))
    if (parsed instanceof type.errors)
      throw new ConfigError(`${label}: ${parsed.summary}`)
    const server = { ...parsed, port: parsed.port ?? null }
    const leftover = entryHasJobFields(entry, invocation())
    if (leftover !== null)
      throw new ConfigError(`${label}: ${leftover}`)
    const secrets = deploySecretProblem(server)
    if (secrets !== null)
      throw new ConfigError(`${label}: ${secrets}`)
    return server
  }

  private commitSettings(draft: Record<string, unknown>): void {
    // A save patches the last trusted read, so an unloaded hand edit would be overwritten.
    assertSaveable(this.settingsFile, { trusted: this.trustedSettingsText, seen: this.seenSettingsText, unusable: this.settingsParseError ?? this.settingsError }, this.conflictListeners)
    const stamped = stampConfig(draft)
    const text = `${JSON.stringify(stamped, null, 2)}\n`
    writeFileAtomic(this.settingsFile, text)
    this.seenSettingsText = text
    this.liveSettingsText = text
    this.liveSettings = stamped
    this.settingsParseError = null
    this.apply()
    this.notify()
  }

  private commitServers(draft: Record<string, unknown>): string | undefined {
    assertSaveable(this.serversFile, { trusted: this.trustedServersText, seen: this.seenServersText, unusable: this.serversParseError ?? this.serversError }, this.conflictListeners)
    const stamped = stampConfig(draft)
    const text = `${JSON.stringify(stamped, null, 2)}\n`
    writeFileAtomic(this.serversFile, text)
    this.seenServersText = text
    this.liveServersText = text
    this.liveServers = stamped
    this.serversParseError = null
    const changeId = this.apply()
    this.notify()
    return changeId
  }

  /** `edited`: the files were read again, not saved here. */
  private apply(options: { edited?: boolean } = {}): string | undefined {
    const settings = parseWorkspaceSettings(this.liveSettings)
    const haveResolved = this.resolvedConfig !== undefined
    // A settings file that fails the schema keeps the defaults already in force.
    const defaults = settings.config?.defaults ?? (haveResolved ? this.resolvedConfig.defaults : undefined)
    const servers = parseServersFile(this.liveServers, defaults as unknown as Record<string, unknown> ?? {})

    this.settingsError = this.settingsParseError ?? (settings.errors.length > 0 ? settings.errors.join('; ') : null)
    this.serversError = this.serversParseError ?? (servers.errors.length > 0 ? servers.errors.join('; ') : null)
    this.settingsSchemaVersion = settings.schemaVersion
    this.serversSchemaVersion = servers.schemaVersion
    this.warnings = [
      ...settings.warnings,
      ...servers.warnings,
      ...(settings.unknownKeys.length === 0 && servers.unknownKeys.length === 0
        ? []
        : [`this workspace carries ${settings.unknownKeys.length + servers.unknownKeys.length} unrecognized key(s) this release ignores: ${[...settings.unknownKeys, ...servers.unknownKeys].join(', ')}`]),
    ]

    // A side this release cannot read keeps the values already running; only a
    // first load falls back to the schema defaults.
    const settingsConfig: ResolvedWorkspaceSettings = settings.config ?? (haveResolved
      ? {
          defaults: this.resolvedConfig.defaults,
          logs: this.resolvedConfig.logs,
          notifications: this.resolvedConfig.notifications,
          ddns: this.resolvedConfig.ddns,
        }
      : this.resolveSettingsFallback())
    const nextServers = servers.errors.length === 0
      ? servers.servers
      : haveResolved ? this.resolvedConfig.servers : []
    this.resolvedConfig = { ...settingsConfig, servers: nextServers }

    if (settings.config !== null) {
      if (haveResolved)
        this.changeLog.record('settings', this.rawSettings, this.liveSettings, options)
      this.rawSettings = structuredClone(this.liveSettings) as Record<string, unknown>
      this.trustedSettingsText = this.liveSettingsText
    }
    if (servers.errors.length === 0) {
      const changeId = haveResolved ? this.changeLog.record('servers', this.rawServers, this.liveServers, options) : undefined
      this.rawServers = structuredClone(this.liveServers) as Record<string, unknown>
      this.trustedServersText = this.liveServersText
      return changeId
    }
    return undefined
  }

  private resolveSettingsFallback(): ResolvedWorkspaceSettings {
    const defaults = defaultsSchema({})
    const logs = logsSchema({})
    const notifications = notificationsSchema({})
    const ddns = ddnsConfigSchema({})
    if (defaults instanceof type.errors || logs instanceof type.errors || notifications instanceof type.errors || ddns instanceof type.errors)
      throw new ConfigError('internal: default workspace settings failed validation')
    return { defaults, logs, notifications, ddns }
  }
}

/** Bind the proposal to the fields it can overwrite, including explicit overrides of defaults. */
function editFingerprint(file: string, current: ServerConfig, raw: Record<string, unknown>, patch: ServerPatch, proposed: ServerConfig) {
  function select(value: unknown, change: unknown): unknown {
    if (!isRecord(change))
      return value
    const group = isRecord(value) ? value : {}
    return Object.fromEntries(Object.entries(change).map(([name, leaf]) => [name, select(group[name], leaf)]))
  }
  const fields = Object.entries(patch).map(([key, value]) => {
    const read = (record: Record<string, unknown>) => SERVER_MERGE_KEYS.has(key) ? select(record[key], value) : record[key]
    return [key, [value, read(raw), read(current), read(proposed)]]
  })
  const input = JSON.stringify([file, current.id, Object.fromEntries(fields)], (_, value) =>
    isRecord(value) ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value)
  return createHash('sha256').update(input).digest('hex')
}
