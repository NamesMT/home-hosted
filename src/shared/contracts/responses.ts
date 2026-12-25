import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { integerParam } from '../query-params'
import { passwordValueSchema } from './accounts'
import { serverStatusSchema } from './activity'
import { backupEntrySchema, backupFileSchema, backupsViewSchema } from './backups'
import { defaultsSchema, hostSchema, logsSchema, webhookTargetSchema } from './settings'
import { controlViewSchema, notificationViewSchema, processPartSchema, uiStatusSchema } from './views'

/** Request and answer bodies that belong to no other file. */

/** `?limit=` on the buffered log route: a whole number of lines, 1–100000. */
export const logQuerySchema = lazy(() => type({
  'limit?': integerParam(1, 100_000),
}))

/** A per-server lifecycle action's answer; `code` is absent on success. */
export const actionResultSchema = lazy(() => type({
  'ok': 'boolean',
  'error?': 'string',
  'message?': 'string',
  'code?': 'string',
  /** On a successful stop: entries still running that declare `dependsOn` the one stopped. */
  'dependents?': 'string[]',
}))

export type ActionResultBody = typeof actionResultSchema.infer

export const deliveryResultSchema = lazy(() => type({
  'ok': 'boolean',
  'error?': 'string',
}))

/** What both TLS mutation routes answer: the listener and the move in flight. */
export const tlsReviewResponseSchema = lazy(() => type({
  control: controlViewSchema,
  rebinding: 'boolean',
  targetUrl: 'string',
}))

/** The plain acknowledgement most mutations answer with. */
export const okResponseSchema = lazy(() => type({ ok: 'boolean' }))

export const backupFilesResponseSchema = lazy(() => type({
  ok: 'boolean',
  files: backupFileSchema.array(),
}))

export const uiInstallResponseSchema = lazy(() => type({
  'ok': 'boolean',
  'meta?': uiStatusSchema.get('meta'),
  'ui': uiStatusSchema,
  /** Revert only: whether there was a custom UI to remove. */
  'removed?': 'boolean',
}))

export const backupCreatedResponseSchema = lazy(() => type({
  'file': backupFileSchema,
  'files': backupFileSchema.array(),
  /** Captured but worth a look: a declared path that holds no files. Optional: older panels never send it. */
  'warnings?': 'string[]',
}))

/** `POST /_hh/backups` without `confirm=true`: what a backup would capture, with nothing written. */
const backupPlanResponseSchema = lazy(() => type({
  apply: 'false',
  entries: backupEntrySchema.array(),
  includePaths: 'string[]',
}))

export type BackupPlanResponse = typeof backupPlanResponseSchema.infer

export const backupLocalResponseSchema = lazy(() => backupPlanResponseSchema.or(backupCreatedResponseSchema))

export const notificationActionSchema = lazy(() => type({
  /** Optional override, so the token can be tried before it is saved. */
  botToken: 'string?',
  chatId: 'string?',
}).onUndeclaredKey('reject'))

/** A destination id; validated because it also keys a bot token in the secrets file. */
export const destinationIdParamSchema = lazy(() => type({
  id: '/^[a-z0-9][a-z0-9_-]*$/',
}))

/** `POST /api/notifications/test-webhook`: the webhook to try, as an unsaved draft or by id. */
export const destinationTestSchema = lazy(() => type({
  target: webhookTargetSchema.omit('kind', 'id').and(type({ id: 'string?', kind: '"webhook"?' })),
  id: 'string?',
}).onUndeclaredKey('reject'))

export const telegramTokenSchema = lazy(() => type({
  botToken: 'string >= 1',
}).onUndeclaredKey('reject'))

/** The error envelope every route answers failures with; `detail` is usually absent. */
export const apiErrorSchema = lazy(() => type({
  'message': 'string',
  /** Stable, machine-readable; `AUTH_REQUIRED` also drives the login redirect. */
  'code': 'string',
  'detail?': 'unknown',
}))

/** `PUT /api/servers/:id/secrets`: values to set and names to remove. An undeclared name is refused, unless `declare` adds it. */
export const serverSecretsSchema = lazy(() => type({
  'set?': type({ '[string]': 'string' }),
  'unset?': type('string[]'),
  'declare?': 'boolean',
}).onUndeclaredKey('reject'))

/** `PUT /api/settings/backup-password`. Write-only: no route answers with the value. */
export const backupPasswordSchema = lazy(() => type({
  password: passwordValueSchema,
}).onUndeclaredKey('reject'))

export const tlsUploadSchema = lazy(() => type({
  certificate: 'string >= 1',
  privateKey: 'string >= 1',
}).onUndeclaredKey('reject'))

export const settingsViewSchema = lazy(() => type({
  control: controlViewSchema,
  host: hostSchema,
  backups: backupsViewSchema,
  ui: uiStatusSchema,
}).onDeepUndeclaredKey('ignore'))

export type SettingsView = typeof settingsViewSchema.infer

export const settingsSavedSchema = lazy(() => settingsViewSchema.and(type({
  /** The listener is moving; reconnect at `targetUrl` when it stops being null. */
  rebinding: 'boolean',
  targetUrl: 'string | null',
})))

export type SettingsSaved = typeof settingsSavedSchema.infer

/** `GET /api/settings/workspace?workspace=<id>`: what a workspace owns; panel-wide settings are not here. */
export const workspaceSettingsViewSchema = lazy(() => type({
  id: 'string',
  label: 'string',
  settingsPath: 'string',
  configPath: 'string',
  configError: 'string | null',
  defaults: defaultsSchema,
  logs: logsSchema,
  notifications: notificationViewSchema,
}).onDeepUndeclaredKey('ignore'))

export type WorkspaceSettingsView = typeof workspaceSettingsViewSchema.infer

export const workspaceSettingsSavedSchema = workspaceSettingsViewSchema

/** One server's live resource reading for `home-hosted usage`; an absent reading is not zero. */
const usageEntrySchema = lazy(() => type({
  'id': 'string',
  'workspaceId': 'string',
  'label': 'string',
  'status': serverStatusSchema,
  /** Absent when nothing is running or the sampler has no sample yet. */
  'cpuPercent?': 'number',
  'rssBytes?': 'number',
  'application?': processPartSchema,
  'nanny?': processPartSchema,
  'processes?': 'number',
  'sampledAt?': 'number',
  /** Behaviour over the history window, from `ServerView.history`; absent when nothing is known yet. */
  'restarts?': 'number',
  'crashes?': 'number',
  'uptimeRatio?': 'number',
  'lastExitAt?': 'number',
}))

export const usageViewSchema = lazy(() => type({
  'servers': usageEntrySchema.array(),
  'sampledAt?': 'number',
}))

export const freePortResultSchema = lazy(() => type({
  ok: 'boolean',
  port: 'number | null',
  /** Asked to leave with SIGTERM, and the ones that ignored it. */
  terminated: 'number[]',
  forced: 'number[]',
  /** Listeners this panel supervises; never signalled. */
  skipped: 'number[]',
  free: 'boolean',
}))

export type FreePortResult = typeof freePortResultSchema.infer
