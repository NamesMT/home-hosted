import type { ResolvedGlobalConfig } from '#src/config/schema'
import type { BackupsConfig, ControlConfig, HostConfig, ProxyConfig, ProxyPatch, SettingsPatch } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { planConfigMigrations, UNSTAMPED_SCHEMA } from '#src/config/migrations'
import { parseGlobalSettings, parseTolerant, stampConfig } from '#src/config/parse'
import { applyPatch, BACKUP_MERGE_KEYS, CONTROL_MERGE_KEYS, EMPTY_MERGE_KEYS, PROXY_MERGE_KEYS } from '#src/config/patch'
import { backupsSchema, controlSchema, globalSettingsSchema, hostSchema, proxyConfigSchema } from '#src/config/schema'
import { SEED_GLOBAL_SETTINGS } from '#src/config/seed'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { globalSettingsPath } from '#src/helpers/paths'

export type ConfigErrorCode
  = | 'UNKNOWN_SERVER'
    | 'CONFIG_CHANGED_ON_DISK'
    /** A jobs file this release cannot use, or one job in it that cannot run. */
    | 'INVALID_CONFIG'
    | 'INVALID_JOB'
    | 'JOB_EXISTS'

export class ConfigError extends Error {
  override name = 'ConfigError'
  /** The kind of problem, when a caller branches on it (404 vs 400, 409 for a file changed on disk). */
  readonly code: ConfigErrorCode | undefined

  constructor(message: string, code?: ConfigErrorCode) {
    super(message)
    this.code = code
  }
}

/** A save that would overwrite an edit the panel has not read yet. */
function changedOnDisk(file: string): ConfigError {
  return new ConfigError(`${path.basename(file)} changed on disk since the panel last read it — the panel will reload it; retry the save`, 'CONFIG_CHANGED_ON_DISK')
}

/**
 * Refuses a save unless the file on disk holds `trusted`, the parsed bytes the patched object came
 * from. A missing file is not an edit to keep.
 */
export function assertSaveable(
  file: string,
  baseline: { trusted: string | null, seen: string | null, unusable: string | null },
  conflictListeners: Iterable<() => void>,
): void {
  let text: string | null
  try {
    text = readStateFile(file)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT')
      return
    text = null
  }
  if (text !== null && text === baseline.trusted)
    return
  for (const listener of conflictListeners) listener()
  if (text !== null && text === baseline.seen && baseline.unusable !== null)
    throw new ConfigError(`${path.basename(file)} on disk cannot be used (${baseline.unusable}) — fix or revert that edit; the panel will not save over it`, 'CONFIG_CHANGED_ON_DISK')
  throw changedOnDisk(file)
}

/** The panel-wide settings file (`$HHOSTED_HOME/.hh/settings.json`). */
export class GlobalSettingsStore {
  private raw: Record<string, unknown> = {}
  /** The bytes every save patches: only a parsed, adopted revision. */
  private trustedText: string | null = null
  /** The bytes last looked at, so an unchanged file (ours, or a broken edit) is not re-read. */
  private seenText: string | null = null
  private resolvedConfig!: ResolvedGlobalConfig
  private error: string | null = null
  /** A JSON parse failure, kept apart from a schema problem so `apply()` cannot clear it. */
  private parseError: string | null = null
  /** The file is gone or unreadable; cleared by the next read that finds it. */
  private diskError: string | null = null
  /** A hand edit the reload guard refused; the running settings are kept. */
  private refusedError: string | null = null
  private warnings: string[] = []
  private schemaVersion = UNSTAMPED_SCHEMA
  private readonly listeners = new Set<() => void>()
  private readonly conflictListeners = new Set<() => void>()

  constructor(private readonly file: string = globalSettingsPath, private readonly seed: Record<string, unknown> = SEED_GLOBAL_SETTINGS) {}

  get path(): string {
    return this.file
  }

  get config(): ResolvedGlobalConfig {
    return this.resolvedConfig
  }

  get control(): ControlConfig {
    return this.resolvedConfig.control
  }

  get host(): HostConfig {
    return this.resolvedConfig.host
  }

  get backups(): BackupsConfig {
    return this.resolvedConfig.backups
  }

  get proxy(): ProxyConfig {
    return this.resolvedConfig.proxy
  }

  get configError(): string | null {
    return this.diskError ?? this.parseError ?? this.refusedError ?? this.error
  }

  /** Keys a newer release wrote that this one ignores; nothing to refuse over. */
  get configWarnings(): string[] {
    return [...this.warnings]
  }

  get configSchemaVersion(): number {
    return this.schemaVersion
  }

  /** Steps needed before this release can use the file; none for a file that cannot be parsed. */
  get pendingMigrations() {
    if (this.parseError !== null)
      return []
    return planConfigMigrations(this.schemaVersion, { kind: 'global-settings' }).steps
  }

  get rawConfig(): Record<string, unknown> {
    return structuredClone(this.raw)
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** Told when a save was refused because the file changed on disk, so its owner can reload it. */
  onConflict(listener: () => void): () => void {
    this.conflictListeners.add(listener)
    return () => this.conflictListeners.delete(listener)
  }

  /** Reads the file, seeding it when missing; `{ write: false }` never creates it. */
  load(options: { write?: boolean } = {}): void {
    this.read(options.write !== false)
    this.notify()
  }

  /** Re-reads only when the bytes changed; a refused or unparseable revision keeps the running settings. */
  reloadFromDisk(guard?: (candidate: ResolvedGlobalConfig) => string | null): { changed: boolean, applied: boolean, error: string | null } {
    let text: string
    try {
      text = readStateFile(this.file)
    }
    catch (error) {
      this.diskError = (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? `${path.basename(this.file)} is gone`
        : `cannot read ${path.basename(this.file)}: ${(error as Error).message}`
      return { changed: false, applied: false, error: this.configError }
    }
    this.diskError = null

    if (text === this.seenText)
      return { changed: false, applied: false, error: this.configError }
    this.seenText = text

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    }
    catch (error) {
      this.parseError = `cannot parse ${path.basename(this.file)}: ${(error as Error).message}`
      return { changed: true, applied: false, error: this.configError }
    }
    this.parseError = null
    this.refusedError = null

    const candidate = parseGlobalSettings(parsed).config
    const refusal = candidate === null || guard === undefined ? null : guard(candidate)
    if (refusal !== null) {
      this.refusedError = `${path.basename(this.file)} was not applied: ${refusal}`
      return { changed: true, applied: false, error: this.configError }
    }

    const before = this.resolvedConfig
    if (this.apply(parsed))
      this.trustedText = text
    this.notify()
    return { changed: true, applied: this.resolvedConfig !== before, error: this.configError }
  }

  private read(write = true): void {
    this.parseError = null
    this.diskError = null
    this.refusedError = null
    if (!fs.existsSync(this.file)) {
      const seed = stampConfig(structuredClone(this.seed))
      const text = `${JSON.stringify(seed, null, 2)}\n`
      if (write)
        writeFileAtomic(this.file, text)
      this.trustedText = write ? text : null
      this.seenText = write ? text : null
      this.raw = seed
      this.apply(seed)
      return
    }

    let text: string
    let parsed: unknown
    try {
      text = readStateFile(this.file)
      this.seenText = text
      parsed = JSON.parse(text)
    }
    catch (error) {
      this.parseError = `cannot parse ${path.basename(this.file)}: ${(error as Error).message}`
      if (this.resolvedConfig === undefined) {
        this.raw = {}
        this.resolvedConfig = this.resolveFallback()
      }
      return
    }

    // A revision with schema problems never becomes the baseline, or the next save would restamp it.
    if (this.apply(parsed))
      this.trustedText = text
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }

  /** Several groups in one write: every group is validated before any is saved, so a refusal changes nothing. */
  updateGroups(patch: Pick<SettingsPatch, 'control' | 'host' | 'backups'>): void {
    const draft = structuredClone(this.raw)
    const groups = [
      ['host', patch.host, EMPTY_MERGE_KEYS, hostSchema],
      ['backups', patch.backups, BACKUP_MERGE_KEYS, backupsSchema],
      ['control', patch.control, CONTROL_MERGE_KEYS, controlSchema],
    ] as const
    for (const [key, value, mergeKeys, schema] of groups) {
      if (value === undefined)
        continue
      draft[key] = { ...(draft[key] as Record<string, unknown> ?? {}) }
      applyPatch(draft[key] as Record<string, unknown>, value as Record<string, unknown>, mergeKeys)
      this.parseGroup(schema as unknown as (input: unknown) => unknown, draft[key] as Record<string, unknown>, key)
    }
    this.commit(draft)
  }

  updateControl(patch: NonNullable<SettingsPatch['control']>): ControlConfig {
    const draft = structuredClone(this.raw)
    draft.control = { ...(draft.control as Record<string, unknown> ?? {}) }
    applyPatch(draft.control as Record<string, unknown>, patch as Record<string, unknown>, CONTROL_MERGE_KEYS)

    const control = this.parseGroup<ControlConfig>(controlSchema as unknown as (input: unknown) => unknown, draft.control as Record<string, unknown>, 'control')

    this.commit(draft)
    return control
  }

  updateHost(patch: NonNullable<SettingsPatch['host']>): HostConfig {
    const draft = structuredClone(this.raw)
    draft.host = { ...(draft.host as Record<string, unknown> ?? {}) }
    applyPatch(draft.host as Record<string, unknown>, patch as Record<string, unknown>, EMPTY_MERGE_KEYS)

    const host = this.parseGroup<HostConfig>(hostSchema as unknown as (input: unknown) => unknown, draft.host as Record<string, unknown>, 'host')

    this.commit(draft)
    return host
  }

  updateBackups(patch: NonNullable<SettingsPatch['backups']>): BackupsConfig {
    const draft = structuredClone(this.raw)
    draft.backups = { ...(draft.backups as Record<string, unknown> ?? {}) }
    applyPatch(draft.backups as Record<string, unknown>, patch as Record<string, unknown>, BACKUP_MERGE_KEYS)

    const backups = this.parseGroup<BackupsConfig>(backupsSchema as unknown as (input: unknown) => unknown, draft.backups as Record<string, unknown>, 'backups')

    this.commit(draft)
    return backups
  }

  /** The reverse proxy. `routes` is a list a patch replaces; `dns01` merges key by key. */
  updateProxy(patch: ProxyPatch): ProxyConfig {
    const draft = structuredClone(this.raw)
    draft.proxy = { ...(draft.proxy as Record<string, unknown> ?? {}) }
    applyPatch(draft.proxy as Record<string, unknown>, patch as Record<string, unknown>, PROXY_MERGE_KEYS)

    const proxy = this.parseGroup<ProxyConfig>(proxyConfigSchema as unknown as (input: unknown) => unknown, draft.proxy as Record<string, unknown>, 'proxy')

    this.commit(draft)
    return proxy
  }

  writeJsonSchema(): void {
    const target = path.join(path.dirname(this.file), 'settings.schema.json')
    const schema = JSON.stringify(globalSettingsSchema.toJsonSchema(), null, 2)
    const current = fs.existsSync(target) ? fs.readFileSync(target, 'utf8') : null
    if (current !== schema)
      writeFileAtomic(target, schema)
  }

  private parseGroup<T>(schema: (input: unknown) => unknown, value: Record<string, unknown>, label: string): T {
    const parsed = parseTolerant(value, schema, label, [])
    if (parsed.error !== null)
      throw new ConfigError(`${label}: ${parsed.error}`)
    return parsed.value as T
  }

  private commit(draft: Record<string, unknown>): void {
    // A save patches the last trusted read; an unloaded hand edit would be overwritten.
    assertSaveable(this.file, { trusted: this.trustedText, seen: this.seenText, unusable: this.parseError ?? this.refusedError ?? this.error }, this.conflictListeners)
    const stamped = stampConfig(draft)
    const text = `${JSON.stringify(stamped, null, 2)}\n`
    writeFileAtomic(this.file, text)
    this.trustedText = text
    this.seenText = text
    this.parseError = null
    this.diskError = null
    this.refusedError = null
    this.raw = stamped
    this.apply(stamped)
    this.notify()
  }

  private resolveFallback(): ResolvedGlobalConfig {
    const control = controlSchema({})
    const host = hostSchema({})
    const backups = backupsSchema({})
    const proxy = proxyConfigSchema({})
    if (control instanceof type.errors || host instanceof type.errors || backups instanceof type.errors || proxy instanceof type.errors)
      throw new ConfigError('internal: default settings failed validation')
    return { control, host, backups, proxy }
  }

  /** Adopts `raw` when it parses, and says whether it did; a file with errors only reports them. */
  private apply(raw: unknown): boolean {
    const parsed = parseGlobalSettings(raw)
    this.error = parsed.errors.length > 0 ? parsed.errors.join('; ') : null
    this.schemaVersion = parsed.schemaVersion
    this.warnings = [
      ...parsed.warnings,
      ...(parsed.unknownKeys.length === 0
        ? []
        : [`${path.basename(this.file)} carries ${parsed.unknownKeys.length} unrecognized key(s) this release ignores: ${parsed.unknownKeys.join(', ')}`]),
    ]
    if (parsed.config !== null) {
      this.raw = structuredClone(raw as Record<string, unknown>)
      this.resolvedConfig = parsed.config
      return true
    }
    if (this.resolvedConfig === undefined)
      this.resolvedConfig = this.resolveFallback()
    return false
  }
}
