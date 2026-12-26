import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { HOST_ALERT_DEFAULTS, LOAD_ALERT_PER_CPU_DEFAULT } from '../host-readings'
import { backupOffsiteSchema, backupScheduleSchema, backupScopeSchema, offsiteTimeoutSchema } from './backups'
import { bindSchema, duplicatesIn, healthPatchSchema, healthSchema, logBufferLinesSchema, onPortConflictSchema, restartPatchSchema, restartSchema, stopPatchSchema, stopSchema } from './common'

/** The panel's and a workspace's settings files, and their patches. */

/** Panel authentication policy; the password's scrypt hash lives in the secrets file, never here. */
export const authSchema = lazy(() => type({
  enabled: 'boolean = true',
  /** Idle timeout: a session dies this long after its **last** request, not after login. */
  sessionTtlMs: 'number >= 60000 = 604800000',
  /** `auto` adds `Secure` when the request arrived over https (proxy-aware). */
  cookieSecure: '"auto" | "always" | "never" = "auto"',
  /** Trust `x-forwarded-*` from a reverse proxy; also drives the client IP. */
  trustProxy: 'boolean | "loopback" = "loopback"',
  maxLoginAttempts: 'number.integer >= 1 = 5',
  lockoutMs: 'number >= 1000 = 60000',
}).onUndeclaredKey('reject'))

export type AuthConfig = typeof authSchema.infer

/** Event toggles and throttle a target may inherit; `enabled` is the target's own and never inherited. */
const notificationPolicyShape = {
  onCrash: 'boolean = true',
  onUnhealthy: 'boolean = true',
  onForcedRestart: 'boolean = true',
  onRecovered: 'boolean = false',
  /** Host vitals breaches (disk, memory, swap, load, temperature). */
  onHost: 'boolean = true',
  onDdns: 'boolean = true',
  /** Scheduled backup failures, and the recovery. */
  onBackup: 'boolean = true',
  /** Certificates near their end that nothing renewed, and the recovery. */
  onCertificate: 'boolean = true',
  /** Accounts, sign-in settings and proxy routes that changed, and an account used from a new network. */
  onAccess: 'boolean = true',
  /** Per server *and* reason, so a flapping server cannot spam the chat. */
  cooldownMs: 'number >= 0 = 120000',
} as const

export const notificationDefaultsSchema = lazy(() => type({
  ...notificationPolicyShape,
}).onUndeclaredKey('reject'))

export type NotificationDefaults = typeof notificationDefaultsSchema.infer

/** The same block as a response: tolerates keys this release does not know. */
export const notificationDefaultsViewSchema = lazy(() => type({
  ...notificationPolicyShape,
}))

/** Defaults to `true` so a config written before inheritance existed keeps its own toggles. */
const useOwnSettingsSchema = 'boolean = true'

/** One Telegram destination; its bot token is a secret keyed by `id` in the workspace's `.secrets.json`. */
const telegramDestinationSchema = lazy(() => type({
  kind: '"telegram"',
  id: '/^[a-z0-9][a-z0-9_-]*$/',
  /** Off until configured: a bare `enabled: true` with no chat would fail every send. */
  enabled: 'boolean = false',
  chatId: 'string = ""',
  useOwnSettings: useOwnSettingsSchema,
  ...notificationPolicyShape,
  // Rejecting other keys keeps a plaintext `botToken` out of the config file.
}).onUndeclaredKey('reject'))

/** One webhook destination; `headers` lets it serve ntfy, bearer-token or JSON receivers alike. */
export const webhookTargetSchema = lazy(() => type({
  kind: '"webhook"',
  id: '/^[a-z0-9][a-z0-9_-]*$/',
  /** Empty only while the target is a draft; the page will not save one without it. */
  url: 'string = ""',
  enabled: 'boolean = true',
  method: '"POST" | "PUT" = "POST"',
  /** Payload format: `json` sends the event as JSON, `text` sends the plain message. */
  format: '"json" | "text" = "json"',
  /** Extra headers, `Name: value` per line. */
  headers: 'string = ""',
  useOwnSettings: useOwnSettingsSchema,
  ...notificationPolicyShape,
}).onUndeclaredKey('reject'))

export type WebhookTarget = typeof webhookTargetSchema.infer

const notificationTargetSchema = lazy(() => telegramDestinationSchema.or(webhookTargetSchema))

export type NotificationTarget = typeof notificationTargetSchema.infer

/** `id` must be unique across kinds (it keys cooldowns, results and tokens); `duplicateWebhookIds` enforces it at write. */
const destinationListSchema = lazy(() => notificationTargetSchema.array())

/** `HH:MM`, local to the panel's machine. A range past midnight wraps. */
const clockTime: RegExp = /^(?:[01]\d|2[0-3]):[0-5]\d$/

export const quietHoursSchema = lazy(() => type({ from: type(clockTime), to: type(clockTime) }).onUndeclaredKey('reject'))

export type QuietHours = typeof quietHoursSchema.infer

export const notificationsSchema = lazy(() => type({
  'defaults': notificationDefaultsSchema.default(() => ({})),
  /** Replaced by a patch, the same way `ddns.accounts` is: a merge cannot express removing one. */
  'destinations': destinationListSchema.default(() => []),
  /** Alerts that can wait are kept until these hours end, then sent as one message. */
  'quietHours?': quietHoursSchema,
}).onUndeclaredKey('reject'))

/** Ids that appear more than once, so a write can refuse them (a schema narrow would break JSON Schema). */
export function duplicateWebhookIds(targets: ReadonlyArray<{ id: string }>): string[] {
  return duplicatesIn(targets.map(target => target.id))
}

export type NotificationsConfig = typeof notificationsSchema.infer

export const logsSchema = lazy(() => type({
  persist: 'boolean = true',
  /** Per server, before rotating to `.1`, `.2`, ... */
  maxBytes: '10000 <= number <= 100000000 = 2000000',
  keep: '1 <= number.integer <= 10 = 3',
}).onUndeclaredKey('reject'))

export type LogsConfig = typeof logsSchema.infer

export const tlsSchema = lazy(() => type({
  enabled: 'boolean = false',
}).onUndeclaredKey('reject'))

export const hostSchema = lazy(() => type({
  enabled: 'boolean = true',
  intervalMs: 'number >= 5000 = 15000',
  /** Filesystems reported and alerted on; templates and `~` are expanded. */
  diskPaths: type('string[]').default(() => ['.']),
  /** 0 disables an individual alert. Defaults come from `HOST_ALERT_DEFAULTS`, the one home for them. */
  diskUsedPercent: `number >= 0 = ${HOST_ALERT_DEFAULTS.diskUsedPercent}`,
  memoryUsedPercent: `number >= 0 = ${HOST_ALERT_DEFAULTS.memoryUsedPercent}`,
  swapUsedPercent: `number >= 0 = ${HOST_ALERT_DEFAULTS.swapUsedPercent}`,
  /** Per-cpu load to notify on; the frame's `loadAlertPerCpu` carries it. */
  loadPerCpu: type('number >= 0').default(LOAD_ALERT_PER_CPU_DEFAULT),
  tempCelsius: `number >= 0 = ${HOST_ALERT_DEFAULTS.tempCelsius}`,
  /** A command printing the CPU temperature in °C, for when the kernel exposes no sensor; empty uses the built-in probe. */
  tempCommand: 'string <= 512 = ""',
  /** How long that command may run before it is killed, so a hung helper cannot stall a sample. */
  tempCommandTimeoutMs: '100 <= number <= 30000 = 5000',
}).onUndeclaredKey('reject'))

export type HostConfig = typeof hostSchema.infer

export const backupsSchema = lazy(() => type({
  enabled: 'boolean = true',
  dir: 'string = ".backups"',
  /** How many archives to keep in total, newest first. */
  keep: 'number.integer >= 1 = 5',
  includePaths: type('string[]').default(() => []),
  schedule: backupScheduleSchema.default(() => ({})),
  /** Absent until someone sets it up. */
  offsite: backupOffsiteSchema.optional(),
}).onUndeclaredKey('reject'))

export type BackupsConfig = typeof backupsSchema.infer

// eslint-disable-next-line regexp/use-ignore-case -- JSON Schema cannot carry a flag, so `toJsonSchema` throws on one
const allowedHostsSchema = lazy(() => type(/^(?:\*\.)?[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/).array().atMostLength(64))

export const controlSchema = lazy(() => type({
  label: '1 <= string <= 60 = "home-hosted"',
  port: '1 <= number.integer <= 65535 = 3999',
  /** Where the control panel itself listens; keep it `local` unless you mean it. */
  host: bindSchema.default(() => 'local' as const),
  openBrowser: 'boolean = false',
  /** Ask the npm registry about once a day whether a newer release is out. Off by default: it is an outbound request. */
  updateCheck: 'boolean = false',
  /** Public hostnames besides IPs, local names and proxy routes; `*.example.com` matches subdomains. */
  allowedHosts: allowedHostsSchema.default(() => []),
  auth: authSchema.default(() => ({})),
  tls: tlsSchema.default(() => ({})),
}).onUndeclaredKey('reject'))

export type ControlConfig = typeof controlSchema.infer

/** Applied to every server entry; whatever an entry sets wins. */
export const defaultsSchema = lazy(() => type({
  enabled: 'boolean = true',
  autostart: 'boolean = false',
  bind: bindSchema.default(() => 'local' as const),
  // The stored forms carry the default; a patch must not (see the patch schemas below).
  onPortConflict: onPortConflictSchema.default('block'),
  restart: restartSchema.default(() => ({})),
  health: healthSchema.default(() => ({})),
  stop: stopSchema.default(() => ({})),
  logBufferLines: logBufferLinesSchema.default(() => 500),
}).onUndeclaredKey('reject'))

export type ServerDefaults = typeof defaultsSchema.infer

const authPatchSchema = lazy(() => type({
  enabled: 'boolean?',
  sessionTtlMs: 'number >= 60000?',
  cookieSecure: '"auto" | "always" | "never"?',
  trustProxy: 'boolean | "loopback"?',
  maxLoginAttempts: 'number.integer >= 1?',
  lockoutMs: 'number >= 1000?',
}).onUndeclaredKey('reject'))

const notificationPolicyPatchShape = {
  onCrash: 'boolean?',
  onUnhealthy: 'boolean?',
  onForcedRestart: 'boolean?',
  onRecovered: 'boolean?',
  onHost: 'boolean?',
  onDdns: 'boolean?',
  onBackup: 'boolean?',
  onCertificate: 'boolean?',
  onAccess: 'boolean?',
  cooldownMs: 'number >= 0?',
} as const

/** `kind` is required: a patch cannot change a destination's kind (that would drop its credential). */
const destinationPatchSchema = lazy(() => type({
  kind: '"telegram" | "webhook"',
  id: '/^[a-z0-9][a-z0-9_-]*$/',
  enabled: 'boolean?',
  useOwnSettings: 'boolean?',
  /** Telegram only. */
  chatId: 'string?',
  /** Webhook only. */
  url: 'string?',
  method: '"POST" | "PUT"?',
  format: '"json" | "text"?',
  headers: 'string?',
  ...notificationPolicyPatchShape,
}).onUndeclaredKey('reject'))

const notificationsPatchSchema = lazy(() => type({
  /** Merged key by key; no defaults, so one toggle does not overwrite the rest. */
  defaults: type({ ...notificationPolicyPatchShape }).onUndeclaredKey('reject').optional(),
  /** Replaced whole, so a removed destination stays removed. */
  destinations: destinationPatchSchema.array().optional(),
  /** `null` switches them off. */
  quietHours: quietHoursSchema.or(type('null')).optional(),
}).onUndeclaredKey('reject'))

const hostPatchSchema = lazy(() => type({
  enabled: 'boolean?',
  intervalMs: 'number >= 5000?',
  diskPaths: type('string[]').optional(),
  diskUsedPercent: 'number >= 0?',
  memoryUsedPercent: 'number >= 0?',
  swapUsedPercent: 'number >= 0?',
  loadPerCpu: 'number >= 0?',
  tempCelsius: 'number >= 0?',
  tempCommand: 'string <= 512?',
  tempCommandTimeoutMs: '100 <= number <= 30000?',
}).onUndeclaredKey('reject'))

const backupSchedulePatchSchema = lazy(() => type({
  intervalMs: 'number.integer >= 0?',
  keep: 'number.integer >= 1?',
  /** `null` clears it back to the full default scope; omitted leaves it as it is. */
  scope: backupScopeSchema.or(type('null')).optional(),
  encrypt: 'boolean | null?',
}).onUndeclaredKey('reject'))

const backupOffsitePatchSchema = lazy(() => type({
  enabled: 'boolean?',
  command: 'string <= 1024?',
  args: type('string <= 4096').array().atMostLength(64).optional(),
  timeoutMs: offsiteTimeoutSchema.optional(),
  allowUnencrypted: 'boolean?',
  verify: type({
    command: 'string <= 1024?',
    args: type('string <= 4096').array().atMostLength(64).optional(),
    timeoutMs: offsiteTimeoutSchema.optional(),
    expectSha256: 'boolean?',
  }).onUndeclaredKey('reject').optional(),
}).onUndeclaredKey('reject'))

const backupsPatchSchema = lazy(() => type({
  enabled: 'boolean?',
  dir: 'string?',
  keep: 'number.integer >= 1?',
  includePaths: type('string[]').optional(),
  schedule: backupSchedulePatchSchema.optional(),
  /** `null` forgets the whole setup. */
  offsite: backupOffsitePatchSchema.or(type('null')).optional(),
}).onUndeclaredKey('reject'))

const logsPatchSchema = lazy(() => type({
  persist: 'boolean?',
  maxBytes: '10000 <= number <= 100000000?',
  keep: '1 <= number.integer <= 10?',
}).onUndeclaredKey('reject'))

const tlsPatchSchema = lazy(() => type({
  enabled: 'boolean?',
}).onUndeclaredKey('reject'))

const controlPatchSchema = lazy(() => type({
  label: '1 <= string <= 60 | null?',
  port: '1 <= number.integer <= 65535?',
  host: bindSchema.optional(),
  openBrowser: 'boolean?',
  updateCheck: 'boolean?',
  allowedHosts: allowedHostsSchema.optional(),
  auth: authPatchSchema.optional(),
  tls: tlsPatchSchema.optional(),
}).onUndeclaredKey('reject'))

const defaultsPatchSchema = lazy(() => type({
  enabled: 'boolean?',
  autostart: 'boolean?',
  bind: bindSchema.optional(),
  onPortConflict: onPortConflictSchema.optional(),
  restart: restartPatchSchema.optional(),
  health: healthPatchSchema.optional(),
  stop: stopPatchSchema.optional(),
  logBufferLines: logBufferLinesSchema.optional(),
}).onUndeclaredKey('reject'))

export const settingsPatchSchema = lazy(() => type({
  control: controlPatchSchema.optional(),
  host: hostPatchSchema.optional(),
  backups: backupsPatchSchema.optional(),
}).onUndeclaredKey('reject'))

export type SettingsPatch = typeof settingsPatchSchema.infer

export const workspaceSettingsPatchSchema = lazy(() => type({
  defaults: defaultsPatchSchema.optional(),
  logs: logsPatchSchema.optional(),
  notifications: notificationsPatchSchema.optional(),
}).onUndeclaredKey('reject'))

export type WorkspaceSettingsPatch = typeof workspaceSettingsPatchSchema.infer
