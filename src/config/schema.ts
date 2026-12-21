import type { ServerConfig } from '#src/shared/contracts'
import { type } from 'arktype'
import { runtimeFields } from '#src/helpers/runtime-record'
import {
  backupsSchema,
  controlSchema,
  ddnsConfigSchema,
  defaultsSchema,
  hostSchema,
  logsSchema,
  notificationsSchema,
  proxyConfigSchema,
  serverSchema,
} from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { isRecord } from '#src/shared/shape'

export { backupsSchema, controlSchema, ddnsConfigSchema, defaultsSchema, hostSchema, logsSchema, notificationsSchema, proxyConfigSchema, serverSchema }

export const runtimeSchema = lazy(() => type(runtimeFields).onUndeclaredKey('reject'))

/** Which release wrote the file and its schema; optional so pre-stamp configs and archives still read. */
export const metaSchema = lazy(() => type({
  writtenBy: 'string = ""',
  schema: 'number.integer >= 1 = 1',
}).onUndeclaredKey('reject'))

/** `$HHOSTED_HOME/.hh/settings.json`: the panel's own settings, nothing per workspace. */
export const globalSettingsSchema = lazy(() => type({
  $schema: 'string?',
  meta: metaSchema.optional(),
  control: controlSchema.default(() => ({})),
  host: hostSchema.default(() => ({})),
  backups: backupsSchema.default(() => ({})),
  proxy: proxyConfigSchema.default(() => ({})),
}).onUndeclaredKey('reject'))

/** `$HHOSTED_HOME/.hh/<id>/settings.json`: what one workspace owns on its own. */
export const workspaceSettingsSchema = lazy(() => type({
  $schema: 'string?',
  meta: metaSchema.optional(),
  defaults: defaultsSchema.default(() => ({})),
  logs: logsSchema.default(() => ({})),
  notifications: notificationsSchema.default(() => ({})),
  ddns: ddnsConfigSchema.default(() => ({})),
}).onUndeclaredKey('reject'))

/** `$HHOSTED_HOME/.hh/<id>/servers.config.json`: the entries this workspace supervises. */
export const serversFileSchema = lazy(() => type({
  $schema: 'string?',
  meta: metaSchema.optional(),
  servers: serverSchema.array().default(() => []),
}).onUndeclaredKey('reject'))

export type ResolvedGlobalConfig = typeof globalSettingsSchema.infer
export type ResolvedWorkspaceSettings = typeof workspaceSettingsSchema.infer
export type ResolvedServersFile = typeof serversFileSchema.infer

/** Same shape as the settings output, with each server `port` normalized to `null` when unset. */
export type ResolvedWorkspaceConfig = ResolvedWorkspaceSettings & { servers: ServerConfig[] }

/** Every key `globalSettingsSchema` knows, for reporting blocks a newer release added. */
export const GLOBAL_SETTINGS_KEYS = ['$schema', 'meta', 'control', 'host', 'backups', 'proxy'] as const
export const WORKSPACE_SETTINGS_KEYS = ['$schema', 'meta', 'defaults', 'logs', 'notifications', 'ddns'] as const
export const SERVERS_FILE_KEYS = ['$schema', 'meta', 'servers'] as const

/** Resolves one entry against the workspace defaults; groups merge key by key, not back to schema defaults. */
export function mergeDefaults(
  defaults: Record<string, unknown>,
  entry: Record<string, unknown>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...entry }
  for (const [key, value] of Object.entries(defaults)) {
    const current = merged[key]
    if (current === undefined)
      merged[key] = value
    else if (isRecord(value) && isRecord(current))
      merged[key] = mergeDefaults(value, current)
  }
  return merged
}
