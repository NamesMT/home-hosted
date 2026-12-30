import type { ServerConfig } from './servers'
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { serverHistorySchema, serverStatusSchema } from './activity'
import { backupsViewSchema } from './backups'
import { workspaceIdSchema } from './common'
import { ddnsStatusSchema } from './ddns'
import { jobEntryViewSchema } from './jobs'
import { proxyViewSchema } from './proxy'
import { deployStatusSchema, serverSchema } from './servers'
import { defaultsSchema, logsSchema, notificationDefaultsViewSchema, quietHoursSchema } from './settings'

/** What the panel shows: the state frame and everything in it. */

const authStatusSchema = lazy(() => type({
  enabled: 'boolean',
  passwordSet: 'boolean',
  passwordUpdatedAt: 'number | null',
  /** Whether any account is enabled (the name is kept for older clients). Optional for an older panel. */
  apiTokenSet: 'boolean?',
  /** Still the boot-time default; the login page says so and exposure stays blocked. */
  usingDefaultPassword: 'boolean',
  exposed: 'boolean',
  /** Non-null when that exposure is not backed by a password. */
  blockedReason: 'string | null',
  sessionTtlMs: 'number',
  cookieSecure: 'string',
  trustProxy: 'boolean | "loopback"',
  maxLoginAttempts: 'number',
  lockoutMs: 'number',
}))

export type AuthStatus = typeof authStatusSchema.infer

const tlsStatusSchema = lazy(() => type({
  enabled: 'boolean',
  certPresent: 'boolean',
  subject: 'string | null',
  issuer: 'string | null',
  validFrom: 'string | null',
  validTo: 'string | null',
  daysRemaining: 'number | null',
  fingerprint: 'string | null',
  keyMatches: 'boolean | null',
  error: 'string | null',
}))

export type TlsStatus = typeof tlsStatusSchema.infer

const notificationPolicyStatusShape = {
  onCrash: 'boolean',
  onUnhealthy: 'boolean',
  onForcedRestart: 'boolean',
  onRecovered: 'boolean',
  onHost: 'boolean',
  /** Dynamic DNS, when this panel knows about it (optional for an older panel). */
  onDdns: 'boolean?',
  /** Optional for an older panel. */
  onBackup: 'boolean?',
  /** Optional for an older panel. */
  onCertificate: 'boolean?',
  /** Optional for an older panel. */
  onAccess: 'boolean?',
  cooldownMs: 'number',
} as const

/** One destination with its effective policy (inherited when `useOwnSettings` is false) and last send outcome. */
const destinationStatusSchema = lazy(() => type({
  'id': 'string',
  'kind': '"telegram" | "webhook"',
  'enabled': 'boolean',
  'useOwnSettings': 'boolean',
  ...notificationPolicyStatusShape,
  /** Telegram only, null on a webhook. */
  'chatId': 'string | null',
  'tokenSet': 'boolean',
  /** Webhook only, null on a Telegram destination. */
  'url': 'string | null',
  'method': '"POST" | "PUT" | null',
  'format': '"json" | "text" | null',
  'headers': 'string | null',
  /** Last delivery outcome, for the page. Optional: a newer panel may not have sent one yet. */
  'lastResult?': 'string | null',
  'lastResultAt?': 'number | null',
}))

export type DestinationStatusView = typeof destinationStatusSchema.infer

/** The chats a bot can see, as `POST /notifications/destinations/:id/detect-chats` answers them. */
export const telegramChatsSchema = lazy(() => type({
  chats: type({ id: 'string | number', title: 'string' }).array(),
}))

export const notificationViewSchema = lazy(() => type({
  'defaults?': notificationDefaultsViewSchema,
  'destinations?': destinationStatusSchema.array(),
  /** Tag of the stored destination list, for conditional writes (`?ifDestinations=`). */
  'destinationsTag?': 'string',
  'quietHours?': quietHoursSchema,
  /** Alerts waiting for the quiet hours to end. */
  'held?': 'number',
}).onDeepUndeclaredKey('ignore'))

export type NotificationView = typeof notificationViewSchema.infer

/** What answered a request: the browser's session cookie, a bearer credential, or this machine with auth unarmed. */
export const credentialKindSchema = lazy(() => type.enumerated('session', 'token', 'local'))

export type CredentialKind = typeof credentialKindSchema.infer

/** Which credential answered; `name` is the label of a bearer credential's account, absent otherwise. */
export const credentialViewSchema = lazy(() => type({
  'kind': credentialKindSchema,
  'name?': 'string',
}))

export type CredentialView = typeof credentialViewSchema.infer

export const sessionViewSchema = lazy(() => type({
  'authenticated': 'boolean',
  'authRequired': 'boolean',
  /** Whether any account can sign in — what arms authentication. */
  'passwordSet': 'boolean',
  /** Whether any account exists. Kept for a client that branched on the old token field. */
  'apiTokenSet': 'boolean?',
  'usingDefaultPassword': 'boolean',
  /** Who is signed in, and whether that takes a second step. */
  'accountId?': 'string',
  'twoStep?': 'boolean',
  /** Never sent over the API (the first-run password is shown on the machine), so always absent. */
  'defaultPassword?': 'string',
  'sessionTtlMs': 'number',
  'credential?': credentialViewSchema,
}))

export type SessionView = typeof sessionViewSchema.infer

/** `GET /api/meta`: release, API version, the caller's credential and refusals, live features, error codes and event names. */
export const metaViewSchema = lazy(() => type({
  version: 'string',
  /** The response-shape version; bumped only when an older client cannot read a change. */
  apiVersion: 'number.integer',
  credential: credentialViewSchema,
  /** Who this is, as a history event names them: `user`, `agent` or `policy`. */
  actor: 'string',
  /** Actions this credential may not take: empty for a session and `local`; a bearer credential is refused the takeover paths. */
  refused: 'string[]',
  features: type({
    proxy: 'boolean',
    /** Dynamic DNS, on if any workspace has it enabled (`workspace.ddns.enabled`). */
    ddns: 'boolean',
    /** The WSL2 temperature bridge is configured (`host.tempCommand` names one). */
    temperature: 'boolean',
  }),
  errorCodes: 'string[]',
  events: 'string[]',
}).onDeepUndeclaredKey('ignore'))

export type MetaView = typeof metaViewSchema.infer

const healthStateSchema = lazy(() => type('"disabled" | "unknown" | "healthy" | "unhealthy"'))

export type HealthState = typeof healthStateSchema.infer

const portStateSchema = lazy(() => type('"unknown" | "free" | "in-use"'))

export type PortState = typeof portStateSchema.infer

export const processPartSchema = lazy(() => type({
  cpuPercent: 'number | null',
  rssBytes: 'number',
  processes: 'number',
}))

export type ProcessPart = typeof processPartSchema.infer

const processResourcesSchema = lazy(() => type({
  /** Optional breakdown for a tree rooted at a known nanny. Totals still include both. */
  'application?': processPartSchema,
  'nanny?': processPartSchema,
  'cpuPercent': 'number | null',
  /** RSS of the process and its descendants. */
  'rssBytes': 'number | null',
  'processes': 'number',
  'sampledAt': 'number',
}))

export type ProcessResources = typeof processResourcesSchema.infer

const hostDiskSchema = lazy(() => type({
  path: 'string',
  totalBytes: 'number',
  freeBytes: 'number',
  usedPercent: 'number',
}))

const hostViewSchema = lazy(() => type({
  'enabled': 'boolean',
  'cpus': 'number',
  'loadAvg': type('number[]'),
  /** Share of CPU capacity in use over the last interval, 0–100; `null` on the first sample. */
  'cpuUsedPercent?': 'number | null',
  'uptimeMs': 'number',
  'memoryUsedPercent': 'number',
  'swapUsedPercent': 'number',
  'tempCelsius': 'number | null',
  'disks': hostDiskSchema.array(),
  'alerts': type('string[]'),
  'sampledAt': 'number | null',
  /** `host.loadPerCpu`, the per-cpu load the alert fires at; `0` disables it. */
  'loadAlertPerCpu?': 'number',
  /** The percentage alert thresholds from `host.*`, so a UI bands against the configured value; `0` disables. */
  'memoryUsedPercentAlert?': 'number',
  'swapUsedPercentAlert?': 'number',
  'tempCelsiusAlert?': 'number',
  /** `host.diskUsedPercent`, sent once for the frame because it applies to every disk. */
  'diskUsedPercentAlert?': 'number',
  /**
   * Readings not taken on this sample (`load`, `memory`, `swap`). Their wire value stays `0` for older
   * UIs; `hostReadings` reports them as absent.
   */
  'unmeasured?': type('string[]'),
}))

export type HostView = typeof hostViewSchema.infer

/** The WSL2 temperature bridge; `supported` is false off WSL, so the UI hides the block. */
export const wslTemperatureSchema = lazy(() => type({
  'wsl': 'boolean',
  /** The setup can work here — the same as `wsl` today, separate so a future bridge can differ. */
  'supported': 'boolean',
  'configured': 'boolean',
  'scriptWritten': 'boolean',
  'libraryPresent': 'boolean',
  'scriptPath': 'string | null',
  'tempCommand?': 'string | null',
  'lastReadingCelsius?': 'number | null',
  'lastError?': 'string | null',
  /** The library is missing and downloading it needs the person's consent. */
  'needsDownload?': 'boolean',
}))

export type WslTemperatureStatus = typeof wslTemperatureSchema.infer

export const serverViewSchema = lazy(() => type({
  'id': 'string',
  'workspaceId?': 'string',
  'config': serverSchema,
  'bindHost': 'string',
  'url': 'string | null',
  'status': serverStatusSchema,
  'health': healthStateSchema,
  'portState': portStateSchema,
  'pid': 'number | null',
  /** True when the process serving this entry was adopted, not spawned by the panel. */
  'adopted': 'boolean?',
  /** The panel stopped this entry because it could not serve, not because someone asked. */
  'stoppedByPanel?': 'boolean',
  'startedAt': 'number | null',
  'exitCode': 'number | null',
  'exitSignal': 'string | null',
  'restarts': 'number',
  'maxRetries': 'number',
  'lastError': 'string | null',
  /** The failed run's last few stderr lines, oldest first, while the entry is crashed or backing off. */
  'lastStderr?': 'string[]',
  'nextRetryAt': 'number | null',
  'unhealthySince': 'number | null',
  'bufferedLines': 'number',
  'history': serverHistorySchema,
  'responseMs': 'number | null',
  'resources': processResourcesSchema.or(type('null')),
  /** The declared secret names that have a stored value: names only, never a value. */
  'secretEnvSet?': 'string[]',
  'deploy?': deployStatusSchema,
  /** The running process was started from a config that differs in a field a restart re-reads. */
  'restartRequired?': 'boolean',
  'panelStopAction?': '\'stop\' | \'leave-running\'',
  'restartFields?': 'string[]',
  /** Its alerts are silenced until then. */
  'recoveryPaused?': 'boolean',
  'snoozedUntil?': 'number',
}).onDeepUndeclaredKey('ignore'))

// `config` is emitted normalized (port is always `number | null`); the schema accepts both forms.
export type ServerView = Omit<typeof serverViewSchema.infer, 'config'> & { config: ServerConfig }

export const dependencyViewSchema = lazy(() => type({
  'id': 'string',
  'status': serverStatusSchema.or('"missing"'),
  'health?': healthStateSchema,
  'disabled?': 'boolean',
  'stoppedByPanel?': 'boolean',
}))
export type DependencyView = typeof dependencyViewSchema.infer

/** What `/healthz` answers on 200 and 503; the detail fields are only for an authenticated caller. */
export const healthResponseSchema = lazy(() => type({
  'status': '"ok" | "degraded"',
  /** Live access policy for the authenticated local CLI. */
  'authRequired?': 'boolean',
  'defaultWorkspaceId?': workspaceIdSchema,
  'uptimeMs': 'number',
  'servers?': type({ total: 'number', running: 'number', crashed: 'number', unhealthy: 'number' }),
  'hostAlerts?': 'string[]',
  /** Which state root this panel serves, as a fingerprint — only to a loopback caller (the CLI). */
  'home?': 'string',
}))

export const controlViewSchema = lazy(() => type({
  'label': 'string',
  'port': 'number',
  'host': 'string',
  'bindHost': 'string',
  'lanAddress?': 'string | null',
  'url': 'string',
  'openBrowser': 'boolean',
  /** Whether the update check is on; absent on a panel that predates it. */
  'updateCheck?': 'boolean',
  'allowedHosts?': 'string[]',
  /** The live listener differs from the configured host/port. */
  'restartRequired': 'boolean',
  'protocol': 'string',
  'auth': authStatusSchema,
  'tls': tlsStatusSchema,
}))

export type ControlView = typeof controlViewSchema.infer

/** A user-supplied UI's `ui.json`; every field optional because a hand-written one carries only the author fields. */
export const uiMetaSchema = lazy(() => type({
  'name?': 'string',
  'version?': 'string | null',
  'uploadedAt?': 'number',
  'files?': 'number.integer >= 1',
  /** `owner/name` of the UI's own repository, for `ui-update`. */
  'repo?': 'string',
  /** The release tag this build came from, e.g. `v0.6.0`. Stamped by the build, never committed. */
  'tag?': 'string',
  'asset?': 'string',
  /** When the UI was built, in unix epoch seconds. Stamped by the build, never committed. */
  'unix?': 'number.integer >= 0',
}))

export type UiMeta = typeof uiMetaSchema.infer

export const uiStatusSchema = lazy(() => type({
  custom: 'boolean',
  dir: 'string',
  meta: uiMetaSchema.or(type('null')),
}))

export type UiStatus = typeof uiStatusSchema.infer

/** One process a panel spawned that no configured entry claims any more. */
const serverOrphanSchema = lazy(() => type({
  serverId: 'string',
  pid: 'number',
  /** When the panel spawned it; null when the record predates the stamp. */
  startedAt: 'number | null',
}))

export type ServerOrphan = typeof serverOrphanSchema.infer

export const workspaceViewSchema = lazy(() => type({
  'id': 'string',
  'label': 'string',
  'configPath': 'string',
  'settingsPath': 'string',
  'configError': 'string | null',
  /** Keys a newer release wrote that this one ignores. */
  'configWarnings?': type('string[]'),
  'logsDir': 'string',
  'defaults': defaultsSchema,
  'logs': logsSchema,
  'notifications': notificationViewSchema,
  'ddns?': ddnsStatusSchema,
  'serverCount': 'number',
  'runningCount': 'number',
  'crashedCount': 'number',
  /** Processes this panel started that no current entry owns (renamed or deleted while running). */
  'orphans?': serverOrphanSchema.array(),
  'servers': serverViewSchema.array(),
  /** The workspace's jobs, live: what runs now, what runs next, how the last run ended. */
  'jobs?': jobEntryViewSchema.array(),
  'jobsError?': 'string',
}).onDeepUndeclaredKey('ignore'))

export type WorkspaceView = typeof workspaceViewSchema.infer

/** What the opt-in update check last learned. `latest` is what the registry named, newer or not. */
const updateViewSchema = lazy(() => type({
  available: 'boolean',
  latest: 'string | null',
  /** The release notes, when `available`. */
  releaseUrl: 'string | null',
  checkedAt: 'number | null',
  /** Why the last check failed; an earlier answer is kept beside it. */
  error: 'string | null',
  /** Actions an upgrade from the running release needs, oldest release first. Plain text, never markup. */
  notes: type({ version: 'string', text: 'string' }).array(),
  notesOmitted: 'number',
}))

export type UpdateView = typeof updateViewSchema.infer

/** The whole panel in one frame: global state plus every workspace. */
export const appStateSchema = lazy(() => type({
  'control': controlViewSchema,
  'host': hostViewSchema,
  'backups': backupsViewSchema,
  'ui': uiStatusSchema,
  'workspaces': workspaceViewSchema.array(),
  'proxy?': proxyViewSchema,
  /** The directory the panel was started from; relative entry paths use it. */
  'projectDir': 'string',
  'dataRoot': 'string',
  /** The panel-wide `settings.json`, as the OS spells it. */
  'settingsPath?': 'string',
  'version?': 'string',
  /** Present only while `control.updateCheck` is on. */
  'update?': updateViewSchema,
  /** Why the panel-wide `settings.json` could not be applied (the running settings are kept); `null` when fine. */
  'settingsError?': type({ message: 'string', path: 'string' }).or('null'),
}).onDeepUndeclaredKey('ignore'))

export type AppState = typeof appStateSchema.infer
