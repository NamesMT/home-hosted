import type { ConfigKind, MigrationOptions } from '#src/config/migrations'
import type { ResolvedGlobalConfig, ResolvedWorkspaceSettings } from '#src/config/schema'
import type { ServerConfig } from '#src/shared/contracts'
import { type } from 'arktype'
import { invocation } from '#src/cli/io'
import { CONFIG_SCHEMA, planConfigMigrations, UNSTAMPED_SCHEMA } from '#src/config/migrations'
import {
  backupsSchema,
  controlSchema,
  ddnsConfigSchema,
  defaultsSchema,
  GLOBAL_SETTINGS_KEYS,
  hostSchema,
  logsSchema,
  mergeDefaults,
  notificationsSchema,
  proxyConfigSchema,
  SERVERS_FILE_KEYS,
  serverSchema,
  WORKSPACE_SETTINGS_KEYS,
} from '#src/config/schema'
import { appVersion } from '#src/helpers/version'
import { deploySecretProblem, entryHasJobFields } from '#src/shared/contracts'
import { isRecord } from '#src/shared/shape'

export interface ConfigParse<T> {
  /** Null when something made the file unusable; `errors` says why. */
  config: T | null
  errors: string[]
  /** Keys a newer release wrote that this one does not know, by path. */
  unknownKeys: string[]
  /** Real but non-blocking problems: supervision still runs, the file is still used. */
  warnings: string[]
  /** The shape the file declares; an unstamped file reads as `UNSTAMPED_SCHEMA`, the oldest. */
  schemaVersion: number
  writtenBy: string | null
}

type Validator = (input: unknown) => unknown

function deleteAtPath(root: Record<string, unknown>, path: readonly (string | number)[]): void {
  let node: unknown = root
  for (const key of path.slice(0, -1)) {
    node = Array.isArray(node) ? node[Number(key)] : isRecord(node) ? node[key] : undefined
    if (node === undefined)
      return
  }
  const last = path[path.length - 1]
  if (last === undefined)
    return
  if (isRecord(node))
    delete node[String(last)]
  else if (Array.isArray(node) && typeof last === 'number')
    node.splice(last, 1)
}

/**
 * Validates against one schema, dropping and reporting only unrecognized keys, so a newer release's
 * config still loads instead of losing a whole group to defaults.
 */
export function parseTolerant(
  value: unknown,
  schema: Validator,
  prefix: string,
  unknownKeys: string[],
): { value: unknown, error: string | null } {
  const candidate = structuredClone(value)

  for (let pass = 0; pass < 25; pass++) {
    const parsed = schema(candidate)
    if (!(parsed instanceof type.errors))
      return { value: parsed, error: null }

    const removable = parsed.issues.filter(issue => issue.code === 'undeclared')
    if (removable.length === 0)
      return { value: null, error: parsed.summary }

    if (!isRecord(candidate))
      return { value: null, error: parsed.summary }

    for (const issue of removable) {
      const path = issue.path as unknown as (string | number)[]
      const at = `${prefix}.${path.join('.')}`
      if (!unknownKeys.includes(at))
        unknownKeys.push(at)
      deleteAtPath(candidate, path)
    }
  }

  return { value: null, error: 'too many unrecognized keys to ignore' }
}

interface GroupedParse<T> {
  kind: ConfigKind
  keys: readonly string[]
  groups: ReadonlyArray<readonly [string, Validator]>
  build: (meta: { writtenBy: string, schema: number }, groups: Record<string, unknown>) => T
}

interface Stamp {
  schemaVersion: number
  writtenBy: string | null
  /** A blocking problem: the file names a shape, or a migration, this release cannot reach. */
  error: string | null
}

/** The one reading of a file's `meta` stamp; an unstamped file is `UNSTAMPED_SCHEMA`. */
export function readConfigStamp(raw: unknown): { schemaVersion: number, writtenBy: string | null } {
  const meta = isRecord(raw) && isRecord(raw.meta) ? raw.meta : null
  return {
    schemaVersion: typeof meta?.schema === 'number' ? meta.schema : UNSTAMPED_SCHEMA,
    writtenBy: typeof meta?.writtenBy === 'string' && meta.writtenBy.length > 0 ? meta.writtenBy : null,
  }
}

/** Reads `meta` and refuses a file this release cannot use; one wording for both readers. */
function readStamp(raw: Record<string, unknown>, options: MigrationOptions): Stamp {
  const { schemaVersion, writtenBy } = readConfigStamp(raw)

  if (schemaVersion > CONFIG_SCHEMA)
    return { schemaVersion, writtenBy, error: `written by home-hosted ${writtenBy ?? 'a newer release'} (config schema ${schemaVersion}); this release understands schema ${CONFIG_SCHEMA}` }

  const { steps } = planConfigMigrations(schemaVersion, options)
  if (steps.length > 0)
    return { schemaVersion, writtenBy, error: `config schema ${schemaVersion} needs ${steps.length} migration${steps.length === 1 ? '' : 's'} before this release can use it` }

  return { schemaVersion, writtenBy, error: null }
}

/** Reads one settings file: unrecognized keys reported and left on disk, blocking problems returned. */
function parseGrouped<T>(raw: unknown, label: string, definition: GroupedParse<T>, options: MigrationOptions): ConfigParse<T> {
  const unknownKeys: string[] = []
  const errors: string[] = []
  const warnings: string[] = []
  const result: ConfigParse<T> = { config: null, errors, unknownKeys, warnings, schemaVersion: UNSTAMPED_SCHEMA, writtenBy: null }

  if (!isRecord(raw)) {
    errors.push(`the ${label} must contain a JSON object`)
    return result
  }

  const stamp = readStamp(raw, { ...options, kind: definition.kind })
  result.schemaVersion = stamp.schemaVersion
  result.writtenBy = stamp.writtenBy
  if (stamp.error !== null) {
    errors.push(stamp.error)
    return result
  }

  for (const key of Object.keys(raw)) {
    if (!definition.keys.includes(key))
      unknownKeys.push(key)
  }

  const groups: Record<string, unknown> = {}
  for (const [name, schema] of definition.groups) {
    const parsed = parseTolerant(raw[name] ?? {}, schema, name, unknownKeys)
    if (parsed.error !== null)
      errors.push(`${name}: ${parsed.error}`)
    groups[name] = parsed.value
  }

  if (errors.length > 0)
    return result

  result.config = definition.build({ writtenBy: stamp.writtenBy ?? '', schema: stamp.schemaVersion }, groups)
  return result
}

/** `$HHOSTED_HOME/.hh/settings.json`. */
export function parseGlobalSettings(raw: unknown, options: MigrationOptions = {}): ConfigParse<ResolvedGlobalConfig> {
  return parseGrouped(raw, 'settings file', {
    kind: 'global-settings',
    keys: GLOBAL_SETTINGS_KEYS,
    groups: [
      ['control', controlSchema as unknown as Validator],
      ['host', hostSchema as unknown as Validator],
      ['backups', backupsSchema as unknown as Validator],
      ['proxy', proxyConfigSchema as unknown as Validator],
    ],
    build: (meta, groups) => ({
      meta,
      control: groups.control as ResolvedGlobalConfig['control'],
      host: groups.host as ResolvedGlobalConfig['host'],
      backups: groups.backups as ResolvedGlobalConfig['backups'],
      proxy: groups.proxy as ResolvedGlobalConfig['proxy'],
    }),
  }, options)
}

/** `$HHOSTED_HOME/.hh/<id>/settings.json`. */
export function parseWorkspaceSettings(raw: unknown, options: MigrationOptions = {}): ConfigParse<ResolvedWorkspaceSettings> {
  return parseGrouped(raw, 'workspace settings file', {
    kind: 'workspace-settings',
    keys: WORKSPACE_SETTINGS_KEYS,
    groups: [
      ['defaults', defaultsSchema as unknown as Validator],
      ['logs', logsSchema as unknown as Validator],
      ['notifications', notificationsSchema as unknown as Validator],
      ['ddns', ddnsConfigSchema as unknown as Validator],
    ],
    build: (meta, groups) => ({
      meta,
      defaults: groups.defaults as ResolvedWorkspaceSettings['defaults'],
      logs: groups.logs as ResolvedWorkspaceSettings['logs'],
      notifications: groups.notifications as ResolvedWorkspaceSettings['notifications'],
      ddns: groups.ddns as ResolvedWorkspaceSettings['ddns'],
    }),
  }, options)
}

export interface ServersParse {
  servers: ServerConfig[]
  errors: string[]
  unknownKeys: string[]
  warnings: string[]
  schemaVersion: number
  writtenBy: string | null
}

/** `$HHOSTED_HOME/.hh/<id>/servers.config.json`, each entry resolved against the workspace defaults. */
export function parseServersFile(raw: unknown, defaults: Record<string, unknown>, options: MigrationOptions = {}): ServersParse {
  const unknownKeys: string[] = []
  const errors: string[] = []
  const warnings: string[] = []
  const result: ServersParse = { servers: [], errors, unknownKeys, warnings, schemaVersion: UNSTAMPED_SCHEMA, writtenBy: null }

  if (!isRecord(raw)) {
    errors.push('the servers config must contain a JSON object')
    return result
  }

  const stamp = readStamp(raw, { ...options, kind: 'servers' })
  result.schemaVersion = stamp.schemaVersion
  result.writtenBy = stamp.writtenBy
  if (stamp.error !== null) {
    errors.push(stamp.error)
    return result
  }

  for (const key of Object.keys(raw)) {
    if (!(SERVERS_FILE_KEYS as readonly string[]).includes(key))
      unknownKeys.push(key)
  }

  const seen = new Set<string>()
  const rawServers = Array.isArray(raw.servers) ? raw.servers : []

  rawServers.forEach((entry, index) => {
    const label = `servers[${index}]`
    const merged = isRecord(entry) ? mergeDefaults(defaults, entry) : entry
    const parsed = parseTolerant(merged, serverSchema as unknown as Validator, label, unknownKeys)
    if (parsed.error !== null) {
      const id = isRecord(entry) ? entry.id : undefined
      errors.push(`${label}${typeof id === 'string' ? ` ("${id}")` : ''}: ${parsed.error}`)
      return
    }
    const server = parsed.value as ServerConfig
    if (seen.has(server.id)) {
      errors.push(`${label}: duplicate id "${server.id}"`)
      return
    }
    // A leftover job entry is refused with the migration it needs, not run as a service.
    const leftover = entryHasJobFields(entry, invocation())
    if (leftover !== null) {
      errors.push(`${label} ("${server.id}"): ${leftover}`)
      return
    }
    seen.add(server.id)
    // `null` and absent both mean "no label".
    const { label: entryLabel, ...rest } = server
    result.servers.push({ ...rest, port: server.port ?? null, ...(entryLabel === null || entryLabel === undefined ? {} : { label: entryLabel }) })
  })

  warnings.push(...validateCrossField(result.servers))

  return result
}

/** Config valid field by field but wrong as a whole: warned, not refused, since supervision still runs. */
function validateCrossField(servers: ServerConfig[]): string[] {
  const ids = new Set(servers.map(server => server.id))
  const errors: string[] = []

  for (const server of servers) {
    const { health } = server
    // A `HEAD` response carries no body, so the body assertion would silently never run.
    if (health.mode === 'http' && health.http.method === 'HEAD' && health.http.expectBody.length > 0)
      errors.push(`"${server.id}" requires a response body with method HEAD, which has none — the body check is ignored`)

    if (health.mode === 'http' && health.http.scheme === 'http' && health.http.allowInvalidCert)
      errors.push(`"${server.id}" sets allowInvalidCert on an http probe, where there is no certificate to check`)

    const secrets = deploySecretProblem(server)
    if (secrets !== null)
      errors.push(`"${server.id}": ${secrets}`)

    for (const dependency of server.dependsOn) {
      if (dependency === server.id)
        errors.push(`"${server.id}" depends on itself`)
      else if (!ids.has(dependency))
        errors.push(unknownDependencyWarning(server.id, dependency))
    }
  }

  const visiting = new Set<string>()
  const settled = new Set<string>()
  const byId = new Map(servers.map(server => [server.id, server]))
  const walk = (id: string): void => {
    if (settled.has(id))
      return
    if (visiting.has(id)) {
      errors.push(`dependency cycle through "${id}"`)
      return
    }
    visiting.add(id)
    for (const dependency of byId.get(id)?.dependsOn ?? []) walk(dependency)
    visiting.delete(id)
    settled.add(id)
  }
  for (const server of servers) walk(server.id)

  // A warning, not an error: entries sharing a port may be exclusive by design (`onPortConflict`).
  for (const [port, sharing] of sharedPorts(servers))
    errors.push(sharedPortWarning(port, sharing.map(server => server.id)))

  return [...new Set(errors)]
}

/** The ports two or more entries would bind, each with those entries. */
export function sharedPorts<T extends { port: number | null, enabled: boolean }>(entries: readonly T[]): Map<number, T[]> {
  const byPort = new Map<number, T[]>()
  for (const entry of entries) {
    // A disabled entry never binds, so it cannot clash with anything.
    if (entry.port === null || !entry.enabled)
      continue
    byPort.set(entry.port, [...(byPort.get(entry.port) ?? []), entry])
  }
  return new Map([...byPort].filter(([, sharing]) => sharing.length > 1))
}

/** The store's two cross-entry warnings that `doctor` reports itself, so it can leave these out of a file's. */
export function sharedPortWarning(port: number, ids: readonly string[]): string {
  return `port ${port} is declared by ${ids.map(id => `"${id}"`).join(', ')} — only one can bind it`
}

export function unknownDependencyWarning(id: string, dependency: string): string {
  return `"${id}" depends on unknown server "${dependency}"`
}

/** Adds the stamp every write carries, so the next release can tell what wrote the file. */
export function stampConfig<T extends { $schema?: string, meta?: unknown }>(draft: T): T {
  const { $schema, meta: _meta, ...rest } = draft
  return {
    ...($schema === undefined ? {} : { $schema }),
    meta: { writtenBy: appVersion(), schema: CONFIG_SCHEMA },
    ...rest,
  } as T
}
