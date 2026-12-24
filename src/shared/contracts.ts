import { type } from 'arktype'
import { passwordValueSchema } from './contracts/accounts'
import { backupEntrySchema, backupFileSchema, backupsViewSchema } from './contracts/backups'
import { ddnsStatusSchema } from './contracts/ddns'
import { proxyViewSchema } from './contracts/proxy'
import { HOST_ALERT_DEFAULTS, LOAD_ALERT_PER_CPU_DEFAULT } from './host-readings'
import { lazy } from './lazy'
import { integerParam } from './query-params'

/** Schemas shared by the control plane and the UIs: server entries, panel settings, API DTOs, SSE frames. */

/** `local` -> 127.0.0.1, `lan` -> 0.0.0.0, or an explicit IPv4 to bind. */
const bindSchema = lazy(() => type('"local" | "lan" | /^\\d{1,3}(?:\\.\\d{1,3}){3}$/'))
export type Bind = typeof bindSchema.infer

/** A workspace id is its directory under `.hh/` and never changes; the label may be renamed. */
export const workspaceIdSchema = lazy(() => type('/^[a-z0-9][a-z0-9_-]*$/'))
/** A new workspace id: at most 40 chars, never a Windows device name. Separate so older, longer ids still load. */
export const newWorkspaceIdSchema = lazy(() => type(/^(?!(?:con|prn|aux|nul|com[1-9]|lpt[1-9])$)[a-z0-9][a-z0-9_-]{0,39}$/)
  .describe('a lowercase id of at most 40 letters, digits, - or _, starting with a letter or digit, and not a Windows device name (con, prn, aux, nul, com1-9, lpt1-9)'))
export const workspaceSchema = lazy(() => type({
  id: workspaceIdSchema,
  label: '1 <= string <= 60',
}).onUndeclaredKey('reject'))
export type Workspace = typeof workspaceSchema.infer

/** `id` is optional; when omitted it is derived from the label. */
export const workspaceCreateSchema = lazy(() => type({
  'id?': newWorkspaceIdSchema,
  'label?': '1 <= string <= 60',
}).onUndeclaredKey('reject'))
export type WorkspaceCreate = typeof workspaceCreateSchema.infer

export const workspaceRenameSchema = lazy(() => type({
  label: '1 <= string <= 60',
}).onUndeclaredKey('reject'))

export function parseBind(value: string): Bind | null {
  const parsed = bindSchema(value)
  return parsed instanceof type.errors ? null : parsed
}

/** `null` means "no port": no readiness probe, no health supervision, no preflight. */
export const portSchema = lazy(() => type('1 <= number.integer <= 65535 | null'))

/** `follow`/`reclaim` act only on this entry's own detached successor (POSIX); `kill` stops any holder outside the panel's tree. */
export const onPortConflictSchema = lazy(() => type.enumerated('block', 'warn', 'follow', 'reclaim', 'kill'))
export type OnPortConflict = typeof onPortConflictSchema.infer

export const restartSchema = lazy(() => type({
  enabled: 'boolean = true',
  maxRetries: 'number.integer >= 0 = 3',
  baseDelayMs: 'number >= 0 = 1000',
  factor: 'number >= 1 = 2',
  maxDelayMs: 'number >= 0 = 30000',
  /** A process alive this long is considered healthy again and the retry counter resets. */
  resetAfterMs: 'number >= 0 = 60000',
}).onUndeclaredKey('reject'))

export type RestartConfig = typeof restartSchema.infer

const httpCheckSchema = lazy(() => type({
  /** `https` is for a backend that serves TLS itself; pair it with `allowInvalidCert` when it is self-signed. */
  scheme: '"http" | "https" = "http"',
  /** Accept any certificate: self-signed is the normal case, and the probe is local. */
  allowInvalidCert: 'boolean = false',
  path: 'string = "/"',
  method: '"GET" | "HEAD" = "GET"',
  /** Exact status to accept; `null` or omitted means any status below `expectStatusBelow`. */
  expectStatus: '100 <= number.integer <= 599 | null?',
  expectStatusBelow: '101 <= number.integer <= 600 = 400',
  expectBody: 'string = ""',
}).onUndeclaredKey('reject'))
export type HttpCheckConfig = typeof httpCheckSchema.infer

const resourcesSchema = lazy(() => type({
  /** Restart when the tree's RSS exceeds this; 0 disables. */
  maxRssBytes: 'number.integer >= 0 = 0',
}).onUndeclaredKey('reject'))

export const healthSchema = lazy(() => type({
  enabled: 'boolean = true',
  /** `port` = TCP connect only; `http` = fetch `http.path` and assert the response. */
  mode: '"port" | "http" = "port"',
  http: httpCheckSchema.default(() => ({})),
  intervalMs: 'number >= 500 = 5000',
  timeoutMs: 'number >= 100 = 1500',
  /** Consecutive failed probes before the warning state is shown. */
  unhealthyThreshold: 'number.integer >= 1 = 3',
  /** 0 disables it; otherwise a port stuck unhealthy this long forces a restart. */
  forceRestartAfterMs: 'number >= 0 = 0',
  startTimeoutMs: 'number >= 0 = 20000',
}).onUndeclaredKey('reject'))

export type HealthConfig = typeof healthSchema.infer

export const stopSchema = lazy(() => type({
  signal: '"SIGTERM" | "SIGINT" | "SIGKILL" = "SIGTERM"',
  killGroup: 'boolean = true',
  graceMs: 'number >= 0 = 5000',
  /** Last resort for wrappers that detach their real server. */
  killPortHolders: 'boolean = false',
}).onUndeclaredKey('reject'))

export type StopConfig = typeof stopSchema.infer

/** One deploy step. `cwd` resolves against the entry's own working directory; absent means that directory. */
const deployStepSchema = lazy(() => type({
  'command': 'string >= 1',
  'args': type('string[]').default(() => []),
  'cwd?': 'string',
  'timeoutMs': 'number >= 1000 = 300000',
}).onUndeclaredKey('reject'))

/** Ordered steps, then a restart. A failed step stops the deploy and keeps the old process running. */
const deploySchema = lazy(() => type({
  steps: deployStepSchema.array().atLeastLength(1),
  restart: 'boolean = true',
}).onUndeclaredKey('reject'))

/** Patch form of `deploy`: no defaults, because the group is replaced whole and a default would re-arm an untouched deploy. */
const deployStepPatchSchema = lazy(() => type({
  'command': 'string >= 1?',
  'args': 'string[]?',
  'cwd?': 'string',
  'timeoutMs': 'number >= 1000?',
}).onUndeclaredKey('reject'))
const deployPatchSchema = lazy(() => type({
  'steps?': deployStepPatchSchema.array(),
  'restart?': 'boolean',
}).onUndeclaredKey('reject'))
const deployOrNullSchema = lazy(() => deploySchema.or(type('null')))
const deployPatchOrNullSchema = lazy(() => deployPatchSchema.or(type('null')))

const deployStatusSchema = lazy(() => type({
  'running': 'boolean',
  'lastAt?': 'number',
  'lastOutcome?': '"ok" | "failed"',
  'lastError?': 'string',
}))

const bootstrapSchema = lazy(() => type({
  command: 'string',
  args: type('string[]').default(() => []),
  env: type('Record<string, string>').default(() => ({})),
  timeoutMs: 'number >= 1000 = 120000',
  /** Run once per `up` session; whatever it installs persists on disk. */
  runOnce: 'boolean = true',
}).onUndeclaredKey('reject'))
export const bootstrapOrNullSchema = lazy(() => bootstrapSchema.or(type('null')))

/** Patch form of `bootstrap`: no defaults, because the group is replaced whole (not in `SERVER_MERGE_KEYS`). */
const bootstrapPatchSchema = lazy(() => type({
  command: 'string >= 1?',
  args: 'string[]?',
  env: 'Record<string, string>?',
  timeoutMs: 'number >= 1000?',
  runOnce: 'boolean?',
}).onUndeclaredKey('reject'))
const bootstrapPatchOrNullSchema = lazy(() => bootstrapPatchSchema.or(type('null')))

/**
 * A command run around a backup, for engines that need it for a consistent copy (e.g. `mongodump`).
 * `{dumpDir}` is created before `dump` and refilled before `load`, so both hooks see one path.
 */
const backupHookSchema = lazy(() => type({
  // Non-empty: a `dump` hook that cannot start would refuse every backup.
  command: 'string >= 1',
  args: type('string[]').default(() => []),
  env: type('Record<string, string>').default(() => ({})),
  timeoutMs: 'number >= 1000 = 600000',
  /** `load` only, for an entry with no `port`: how long to wait for it to answer first. */
  waitMs: 'number >= 0 = 2000',
}).onUndeclaredKey('reject'))
const backupHookOrNullSchema = lazy(() => backupHookSchema.or(type('null')))

/** Patch form of `dump`/`load`: no defaults, because both hooks are replaced whole. */
const backupHookPatchSchema = lazy(() => type({
  command: 'string >= 1?',
  args: 'string[]?',
  env: 'Record<string, string>?',
  timeoutMs: 'number >= 1000?',
  waitMs: 'number >= 0?',
}).onUndeclaredKey('reject'))
const backupHookPatchOrNullSchema = lazy(() => backupHookPatchSchema.or(type('null')))

export type BackupHookConfig = typeof backupHookSchema.infer

/** `null` means no label; displays fall back with `label ?? id`. */
const labelOrNullSchema = lazy(() => type('string | null'))

export const logBufferLinesSchema = lazy(() => type('50 <= number.integer <= 100000'))

/** An environment-variable name every shell and OS accepts. */
export const secretEnvNameSchema = lazy(() => type('/^[A-Za-z_][A-Za-z0-9_]*$/')
  .describe('an environment-variable name: a letter or underscore, then letters, digits or underscores'))

/** Secret env var names, unique; the values live in the workspace's `.secrets.json`, never in a config. */
export const secretEnvNamesSchema = lazy(() => type(secretEnvNameSchema.array()))

/** Uniqueness is checked here, not by a schema narrow, so the schema still renders to JSON Schema. */
export function duplicateSecretEnvNames(names: readonly string[]): string[] {
  return duplicatesIn(names)
}

/** Each repeated value once, in order. */
function duplicatesIn(values: readonly string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]
}

/** Only the shape (exactly five fields); `cronProblem()` checks the contents at every write. */
export const cronExpressionSchema = lazy(() => type(/^\S+(?: +\S+){4}$/)
  .describe('a 5-field cron expression (minute hour day-of-month month day-of-week); no seconds field, no @macros'))

/** The refusal for a servers entry that still carries a job field (`kind`/`schedule`); `null` when it carries neither. */
export function entryHasJobFields(entry: Record<string, unknown>, command?: string): string | null {
  const hasKind = typeof entry.kind === 'string'
  const hasSchedule = typeof entry.schedule === 'string'
  if (!hasKind && !hasSchedule)
    return null
  // The caller supplies the command: `src/shared` cannot call `invocation()`, which carries `--home`.
  const migrate = command === undefined ? 'the migrate command' : `\`${command} migrate\``
  if (entry.kind === 'job') {
    return `this entry is a \`job\`, which now lives in jobs.config.json — run ${migrate} to move it, then remove \`kind\`/\`schedule\` here`
  }
  return `\`kind\` and \`schedule\` belong to a job now, not a server — remove them (a server is always a supervised service), or run ${migrate} if this entry is a job`
}

/** The longest one run may take: a day. Bounds a hung script, not a slow backup. */
export const JOB_TIMEOUT_MAX_SECONDS = 86_400

const jobScheduleSchema = lazy(() => cronExpressionSchema.or(type('""')))

/** A short-lived command run manually or on a cron schedule; it has no `port`, `health`, `restart` or `persistent`. */
export const jobSchema = lazy(() => type({
  'id': '/^[a-z0-9][a-z0-9_-]*$/',
  'label?': labelOrNullSchema,
  'description?': 'string',
  'enabled': 'boolean = true',
  'command': 'string >= 1',
  'args': type('string[]').default(() => []),
  'cwd': 'string = "."',
  'env': type('Record<string, string>').default(() => ({})),
  'secretEnv': secretEnvNamesSchema.default(() => []),
  /** Empty for manual runs only, otherwise five cron fields in the host's local timezone. */
  'schedule': jobScheduleSchema.default(''),
  /** How long one run may take before the panel ends it, in seconds. */
  'timeoutSeconds': type('1 <= number.integer <= 86400').default(3600),
  /** Run a missed occurrence once when the panel starts (the most recent one only). */
  'catchUp': 'boolean = true',
}).onUndeclaredKey('reject'))
export type JobConfig = typeof jobSchema.infer

/** A workspace's jobs file; `jobs: []` is the normal state of a workspace with no jobs. */
export const jobsFileSchema = lazy(() => type({
  'meta?': type({
    'writtenBy?': 'string',
    'schema?': 'number',
  }),
  'jobs': jobSchema.array(),
}).onUndeclaredKey('reject'))

/** What started a run: its schedule, a person or client, or the boot catch-up of a missed occurrence. */
export const jobTriggerSchema = lazy(() => type('"schedule" | "manual" | "catch-up"'))
export type JobTrigger = typeof jobTriggerSchema.infer

/**
 * How a run ended. `timeout` is the panel ending it at `timeoutSeconds`, `cancelled` a stop,
 * `spawn-error` a command that never started, `interrupted` a run the panel stopped watching because
 * it exited mid-run. `running` only on the run in flight.
 */
export const jobOutcomeSchema = lazy(() => type('"running" | "ok" | "failed" | "timeout" | "cancelled" | "spawn-error" | "interrupted"'))
export type JobOutcome = typeof jobOutcomeSchema.infer

/**
 * Who caused an event: `policy` is the panel itself, `boot` autostart, `user` a person (a session, or the CLI),
 * `agent` an account's bearer credential, an MCP client, or a CLI caller that named itself.
 */
const historyActorSchema = lazy(() => type.enumerated('policy', 'user', 'agent', 'boot'))
export type HistoryActor = typeof historyActorSchema.infer

/** How a request arrived. `open`: `/api` with authentication off, so nothing identified the caller. */
const actionChannelSchema = lazy(() => type.enumerated('ui', 'api', 'cli', 'mcp', 'open'))
export type ActionChannel = typeof actionChannelSchema.infer

/** Who asked for something, carried with it into history, job runs and the audit log. */
const actionOriginSchema = lazy(() => type({
  'actor': historyActorSchema,
  'via?': actionChannelSchema,
  /** The account that was authenticated. The only proven part. */
  'account?': 'string',
  /** What the caller calls itself (`claude-code`, `dsh`). A hint: any caller can send any label. */
  'client?': 'string',
}))
export type ActionOrigin = typeof actionOriginSchema.infer

/** One change someone asked for, as the audit log keeps it. */
export const auditEntrySchema = lazy(() => type({
  'at': 'string',
  'action': 'string',
  'workspace?': 'string',
  'id?': 'string',
  /** Names of the fields a change set; never their values. */
  'fields?': 'string[]',
  'outcome': '"ok" | "refused" | "failed"',
  'status?': 'number',
  'code?': 'string',
  'durationMs?': 'number',
}).merge(actionOriginSchema).onDeepUndeclaredKey('ignore'))
export type AuditEntry = typeof auditEntrySchema.infer
export const auditListSchema = lazy(() => type({ entries: auditEntrySchema.array() }).onDeepUndeclaredKey('ignore'))

/** One run, as the job's durable run ledger keeps it. */
export const jobRunSchema = lazy(() => type({
  'runId': 'string',
  'trigger': jobTriggerSchema,
  /** The occurrence a scheduled or catch-up run was for, epoch ms. */
  'scheduledFor?': 'number',
  'startedAt': 'number',
  'endedAt': 'number | null',
  'outcome': jobOutcomeSchema,
  'exitCode': 'number | null',
  'signal': 'string | null',
  /** Why a `spawn-error` run never started. */
  'error?': 'string',
}).merge(actionOriginSchema.partial()).onDeepUndeclaredKey('ignore'))
export type JobRun = typeof jobRunSchema.infer

export const jobEntryViewSchema = lazy(() => type({
  'id': 'string',
  'label?': 'string',
  'description?': 'string',
  'enabled': 'boolean',
  'command': 'string',
  'args': 'string[]',
  'schedule': 'string',
  /** The next time this will run, epoch ms — `null` when manual-only, disabled, broken, or the expression cannot occur. */
  'nextRunAt?': 'number | null',
  'running': 'boolean',
  /** The run in flight. */
  'current?': type({ runId: 'string', startedAt: 'number', trigger: jobTriggerSchema }).onUndeclaredKey('ignore'),
  /** The latest finished run. */
  'last?': type({
    'runId': 'string',
    'outcome': jobOutcomeSchema,
    'exitCode': 'number | null',
    'signal': 'string | null',
    'startedAt': 'number',
    'endedAt?': 'number',
    'durationMs?': 'number',
  }).onUndeclaredKey('ignore'),
  /** Why this entry of the jobs file cannot run; the rest of the file still does. */
  'problem?': 'string',
  /** For older clients: the same facts as `last.endedAt` and `last.exitCode`. */
  'lastRunAt?': 'number',
  'lastExitCode?': 'number | null',
  /** The job's JSONL log in the workspace's `jobs/` log directory. */
  'logPath?': 'string',
  /** Declared secret env names; `secretEnvSet` says which have a stored value. Values never travel. */
  'secretEnv?': 'string[]',
  'secretEnvSet?': 'string[]',
  'timeoutSeconds?': 'number',
  'catchUp?': 'boolean',
  'cwd?': 'string',
  'env?': 'Record<string, string>',
}).onDeepUndeclaredKey('ignore'))
export type JobEntryView = typeof jobEntryViewSchema.infer

export const jobsListSchema = lazy(() => type({
  'jobs': jobEntryViewSchema.array(),
  /** Why the jobs file as a whole cannot be read; none of its jobs run until it is fixed. */
  'fileError?': 'string',
}).onDeepUndeclaredKey('ignore'))
export type JobsList = typeof jobsListSchema.infer

/** Creating a job. Omit the schedule for manual runs only. */
export const jobCreateSchema = lazy(() => type({
  'id': '/^[a-z0-9][a-z0-9_-]*$/',
  'label?': labelOrNullSchema,
  'description?': 'string',
  'enabled?': 'boolean',
  'command': 'string >= 1',
  'args?': 'string[]',
  'cwd?': 'string',
  'env?': 'Record<string, string>',
  'secretEnv?': 'string[]',
  'schedule?': jobScheduleSchema,
  'timeoutSeconds?': '1 <= number.integer <= 86400',
  'catchUp?': 'boolean',
}).onUndeclaredKey('reject'))
export type JobCreate = typeof jobCreateSchema.infer

/** Hand-written, never `.partial()`: a derived patch would carry the defaults. `null` clears a label, description or schedule. */
export const jobPatchSchema = lazy(() => type({
  'label?': labelOrNullSchema.or(type('null')),
  'description?': 'string | null',
  'enabled?': 'boolean',
  'command?': 'string >= 1',
  'args?': 'string[]',
  'cwd?': 'string',
  'env?': 'Record<string, string>',
  'secretEnv?': 'string[]',
  'schedule?': jobScheduleSchema.or(type('null')),
  'timeoutSeconds?': '1 <= number.integer <= 86400',
  'catchUp?': 'boolean',
}).onUndeclaredKey('reject'))
export type JobPatch = typeof jobPatchSchema.infer

/** `POST /api/jobs/:id/run`: the run started (`202`), or, waited for, how it ended (`200`). */
export const jobRunStartedSchema = lazy(() => type({
  'runId': 'string',
  /** Present once the run has ended. */
  'run?': jobRunSchema,
}).onDeepUndeclaredKey('ignore'))
export type JobRunStarted = typeof jobRunStartedSchema.infer

export const jobRunsListSchema = lazy(() => type({ runs: jobRunSchema.array() }).onDeepUndeclaredKey('ignore'))

export const serverSchema = lazy(() => type({
  id: '/^[a-z0-9][a-z0-9_-]*$/',
  label: labelOrNullSchema.optional(),
  enabled: 'boolean = true',
  autostart: 'boolean = false',
  /** Owned by a nanny process, so it survives the panel stopping; only an explicit stop or restart ends it. */
  persistent: 'boolean = false',
  command: 'string >= 1',
  args: type('string[]').default(() => []),
  cwd: 'string = "."',
  env: type('Record<string, string>').default(() => ({})),
  /** `ENV=path` pairs: exported to the process (overriding `env`) and backed up automatically. */
  dataEnvs: type('Record<string, string>').default(() => ({})),
  bootstrap: bootstrapOrNullSchema.optional(),
  /** Absent means no deploy action (`POST /api/servers/:id/deploy` answers `400 NO_DEPLOY`). */
  deploy: deployOrNullSchema.optional(),
  /** Run before this entry's data is captured, writing into `{dumpDir}`; a failed dump refuses the backup. */
  dump: backupHookOrNullSchema.optional(),
  /** Run after a restore, reading from `{dumpDir}`, once the started entry answers on its port (or after `waitMs` without one). */
  load: backupHookOrNullSchema.optional(),
  port: portSchema.optional(),
  bind: bindSchema.default(() => 'local' as const),
  // The stored forms carry the default; a patch must not (see the patch schemas below).
  onPortConflict: onPortConflictSchema.default('block'),
  restart: restartSchema.default(() => ({})),
  health: healthSchema.default(() => ({})),
  stop: stopSchema.default(() => ({})),
  logBufferLines: logBufferLinesSchema.default(() => 500),
  /** Ids this server needs running first (and healthy); `stop-all` stops dependents before it. */
  dependsOn: type('string[]').default(() => []),
  /** Optional KEY=value file loaded at spawn; its values override `env`. */
  envFile: 'string = ""',
  resources: resourcesSchema.default(() => ({})),
  backupPaths: type('string[]').default(() => []),
  /** Skip build output and dependency directories (`node_modules`, `dist`, caches, …) inside declared paths. */
  backupIgnoreGenerated: 'boolean = true',
  secretEnv: secretEnvNamesSchema.default(() => []),
}).onUndeclaredKey('reject'))
export type ServerConfig = Omit<typeof serverSchema.infer, 'port'> & { port: number | null }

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
  /** Per server *and* reason, so a flapping server cannot spam the chat. */
  cooldownMs: 'number >= 0 = 120000',
} as const

export const notificationDefaultsSchema = lazy(() => type({
  ...notificationPolicyShape,
}).onUndeclaredKey('reject'))
export type NotificationDefaults = typeof notificationDefaultsSchema.infer

/** The same block as a response: tolerates keys this release does not know. */
const notificationDefaultsViewSchema = lazy(() => type({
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
const webhookTargetSchema = lazy(() => type({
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

export const notificationsSchema = lazy(() => type({
  defaults: notificationDefaultsSchema.default(() => ({})),
  /** Replaced by a patch, the same way `ddns.accounts` is: a merge cannot express removing one. */
  destinations: destinationListSchema.default(() => []),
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

/**
 * What an automatic backup captures: `only` is `--include`, `except` is `--all --exclude`, and a
 * coarse id covers every leaf under it. An empty `ids` is refused as ambiguous.
 */
const backupScopeSchema = lazy(() => type({
  mode: '"only" | "except"',
  ids: type('string >= 1').array().atLeastLength(1),
}).onUndeclaredKey('reject'))
export type BackupScope = typeof backupScopeSchema.infer

export const backupScheduleSchema = lazy(() => type({
  /** 0 turns the schedule off; otherwise the gap between automatic archives. */
  intervalMs: 'number.integer >= 0 = 0',
  /** How many automatic archives to keep. Manual ones are never pruned by it. */
  keep: 'number.integer >= 1 = 7',
  /** Absent means the whole default scope; not defaulted, so an untouched file stays distinguishable. */
  scope: backupScopeSchema.optional(),
  /** Encrypt every automatic archive with the stored backup password; without one the pass fails. */
  encrypt: 'boolean?',
}).onUndeclaredKey('reject'))
export type BackupScheduleConfig = typeof backupScheduleSchema.infer

/** A second is the least that can start a program; a day bounds a hung upload. */
const offsiteTimeoutSchema = lazy(() => type('1000 <= number.integer <= 86400000'))

/** Checks a copy after it was sent, with the same placeholders. An empty `command` means no check. */
const offsiteVerifySchema = lazy(() => type({
  command: 'string <= 1024 = ""',
  args: type('string <= 4096').array().atMostLength(64).default(() => []),
  timeoutMs: offsiteTimeoutSchema.default(3_600_000),
  /** Its output must also contain the archive's SHA-256, as `sha256sum` and `rclone hashsum` print it. */
  expectSha256: 'boolean = false',
}).onUndeclaredKey('reject'))

/**
 * Sending each finished archive to a second place: one program and its argument list, never a shell.
 * `{archive}` is the archive's path and `{name}` its file name. No `env` on purpose: this file is no
 * place for a credential, and rclone, ssh and restic each have their own.
 */
export const backupOffsiteSchema = lazy(() => type({
  enabled: 'boolean = false',
  command: 'string <= 1024 = ""',
  args: type('string <= 4096').array().atMostLength(64).default(() => []),
  timeoutMs: offsiteTimeoutSchema.default(3_600_000),
  /** An archive can hold secrets, so a plain one stays on the machine unless this says otherwise. */
  allowUnencrypted: 'boolean = false',
  verify: offsiteVerifySchema.default(() => ({})),
}).onUndeclaredKey('reject'))
export type BackupOffsiteConfig = typeof backupOffsiteSchema.infer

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

// Patch variants stay default-free: a partial nested group must not pull in the code defaults.
// Every key also takes `null`, which clears it (`mergeGroup`), so the code default applies again.
const restartPatchSchema = lazy(() => type({
  enabled: 'boolean | null?',
  maxRetries: 'number.integer >= 0 | null?',
  baseDelayMs: 'number >= 0 | null?',
  factor: 'number >= 1 | null?',
  maxDelayMs: 'number >= 0 | null?',
  resetAfterMs: 'number >= 0 | null?',
}).onUndeclaredKey('reject'))

const httpCheckPatchSchema = lazy(() => type({
  scheme: '"http" | "https" | null?',
  allowInvalidCert: 'boolean | null?',
  path: 'string | null?',
  method: '"GET" | "HEAD" | null?',
  expectStatus: 'number.integer | null?',
  expectStatusBelow: 'number.integer | null?',
  expectBody: 'string | null?',
}).onUndeclaredKey('reject'))

const resourcesPatchSchema = lazy(() => type({
  maxRssBytes: 'number.integer >= 0?',
}).onUndeclaredKey('reject'))

const healthPatchSchema = lazy(() => type({
  enabled: 'boolean | null?',
  mode: '"port" | "http" | null?',
  http: httpCheckPatchSchema.or('null').optional(),
  intervalMs: 'number >= 500 | null?',
  timeoutMs: 'number >= 100 | null?',
  unhealthyThreshold: 'number.integer >= 1 | null?',
  forceRestartAfterMs: 'number >= 0 | null?',
  startTimeoutMs: 'number >= 0 | null?',
}).onUndeclaredKey('reject'))

const stopPatchSchema = lazy(() => type({
  signal: '"SIGTERM" | "SIGINT" | "SIGKILL" | null?',
  killGroup: 'boolean | null?',
  graceMs: 'number >= 0 | null?',
  killPortHolders: 'boolean | null?',
}).onUndeclaredKey('reject'))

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
  encrypt: 'boolean?',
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
  offsite: backupOffsitePatchSchema.optional(),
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

/** A function, so the schemas it names are built only when a patch schema is. */
function editableFields() {
  return {
    /** `null` clears it, the spelling `serverSchema` accepts and `label ?? id` needs. */
    label: labelOrNullSchema.optional(),
    enabled: 'boolean?',
    autostart: 'boolean?',
    persistent: 'boolean?',
    command: 'string?',
    args: 'string[]?',
    cwd: 'string?',
    env: 'Record<string, string>?',
    dataEnvs: 'Record<string, string>?',
    bootstrap: bootstrapPatchOrNullSchema.optional(),
    deploy: deployPatchOrNullSchema.optional(),
    dump: backupHookPatchOrNullSchema.optional(),
    load: backupHookPatchOrNullSchema.optional(),
    port: portSchema.optional(),
    bind: bindSchema.optional(),
    onPortConflict: onPortConflictSchema.optional(),
    restart: restartPatchSchema.optional(),
    health: healthPatchSchema.optional(),
    stop: stopPatchSchema.optional(),
    logBufferLines: logBufferLinesSchema.optional(),
    dependsOn: type('string[]').optional(),
    envFile: 'string?',
    resources: resourcesPatchSchema.optional(),
    backupPaths: type('string[]').optional(),
    backupIgnoreGenerated: 'boolean?',
    secretEnv: secretEnvNamesSchema.optional(),
  } as const
}

export const serverPatchSchema = lazy(() => type(editableFields()).onUndeclaredKey('reject'))
export type ServerPatch = typeof serverPatchSchema.infer

export const serverCreateSchema = lazy(() => type({
  id: '/^[a-z0-9][a-z0-9_-]*$/',
  ...editableFields(),
  command: 'string',
}).onUndeclaredKey('reject'))
export type ServerCreate = typeof serverCreateSchema.infer

/** The stored entry plus run-time problems; `warnings` is absent when there is nothing to say, and is not a refusal. */
export const serverWriteResponseSchema = lazy(() => type({
  'server': serverSchema,
  'warnings?': 'string[]',
}).onDeepUndeclaredKey('ignore'))
export type ServerWriteResponse = typeof serverWriteResponseSchema.infer

/** What the panel hands a persistent entry's nanny, written 0600 and unlinked on read; everything is pre-resolved. */
export const nannySpecSchema = lazy(() => type({
  serverId: 'string',
  command: 'string',
  args: 'string[]',
  cwd: 'string',
  env: 'Record<string, string>',
  /** Directory of the JSONL the nanny writes; `<dir>/<id>.log`, exactly as the panel names it. */
  logDir: 'string',
  logs: logsSchema,
  stop: stopSchema,
  // These files cross panel versions, so an unknown key is ignored at every level.
}).onDeepUndeclaredKey('ignore'))
export type NannySpec = typeof nannySpecSchema.infer

const nannyExitSchema = lazy(() => type({
  code: 'number | null',
  signal: 'string | null',
  at: 'number',
  runtimeMs: 'number',
}).onDeepUndeclaredKey('ignore'))
export type NannyExit = typeof nannyExitSchema.infer

/** The public half of one launch's identity. Only the nanny holds the private key. */
const nannyProofSchema = lazy(() => type({
  version: '1',
  port: '1 <= number.integer <= 65535',
  key: 'string == 60',
}))

/** Older writers refresh heartbeatAt. A proof-capable nanny writes only at lifecycle transitions. */
export const nannyStateSchema = lazy(() => type({
  'serverId': 'string',
  'nannyPid': 'number',
  'childPid': 'number | null',
  'startedAt': 'number',
  'logFile': 'string',
  'heartbeatAt': 'number',
  'proof?': nannyProofSchema,
  'lastExit?': nannyExitSchema,
}).onDeepUndeclaredKey('ignore'))
export type NannyState = typeof nannyStateSchema.infer

/** Supervision state that must outlast a panel restart (retry budgets, `runOnce`). */
export const entryStateSchema = lazy(() => type({
  /** Attempts spent on the current crash sequence; reset once the process stays up. */
  'restarts': 'number.integer >= 0',
  /** Force restarts spent on the current unhealthy sequence, separate from crash `restarts`. */
  'healthRestarts?': 'number.integer >= 0',
  'bootstrapDone': 'boolean',
  /** A restored dump still to load once the entry is up (the load hook needs a running server). */
  'pendingLoad?': 'string | null',
  /** The last child spawned for a non-persistent entry, so a later boot recognizes its own survivor. */
  'lastPid?': 'number | null',
  'lastStartedAt?': 'number | null',
}))
export type EntryState = typeof entryStateSchema.infer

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

const notificationViewSchema = lazy(() => type({
  'defaults?': notificationDefaultsViewSchema,
  'destinations?': destinationStatusSchema.array(),
}))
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
  'accountId?': 'string',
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

export const serverStatusSchema = lazy(() => type('"stopped" | "starting" | "running" | "stopping" | "backoff" | "crashed" | "conflict"'))
export type ServerStatus = typeof serverStatusSchema.infer

const healthStateSchema = lazy(() => type('"disabled" | "unknown" | "healthy" | "unhealthy"'))
export type HealthState = typeof healthStateSchema.infer

const portStateSchema = lazy(() => type('"unknown" | "free" | "in-use"'))
export type PortState = typeof portStateSchema.infer

export const logStreamSchema = lazy(() => type('"stdout" | "stderr" | "system"'))
export type LogStream = typeof logStreamSchema.infer

export const logLineSchema = lazy(() => type({
  'ts': 'number',
  'stream': logStreamSchema,
  'text': 'string',
  /** `GET /api/logs/:id` only: this line's position, to pass back as `?after=`/`?before=`. */
  'cursor?': 'string',
}))
export type LogLine = typeof logLineSchema.infer

/** One run and the lines it wrote; `truncated` when only the newest of them are here. */
export const jobRunDetailSchema = lazy(() => type({
  'run': jobRunSchema,
  'lines': logLineSchema.array(),
  'truncated?': 'boolean',
}).onDeepUndeclaredKey('ignore'))
export type JobRunDetail = typeof jobRunDetailSchema.infer

const historyEventSchema = lazy(() => type({
  'serverId': 'string',
  'ts': 'number',
  'type': '"start" | "exit" | "crash" | "forced-restart" | "unhealthy" | "recovered" | "deploy"',
  'detail': 'string',
  /** How long the process had been up, recorded on exit, crash and deploy. */
  'runtimeMs': 'number?',
  /** How a `deploy` ended. */
  'outcome?': '"ok" | "failed"',
}).merge(actionOriginSchema.partial()))
export type HistoryEvent = typeof historyEventSchema.infer

const serverHistorySchema = lazy(() => type({
  windowMs: 'number',
  /** Share of the window the process was up (null when nothing is known yet). */
  uptimeRatio: 'number | null',
  restarts: 'number',
  crashes: 'number',
  forcedRestarts: 'number',
  lastCrashAt: 'number | null',
  lastExitAt: 'number | null',
  lastRuntimeMs: 'number | null',
  events: historyEventSchema.array(),
}))
export type ServerHistory = typeof serverHistorySchema.infer

const processPartSchema = lazy(() => type({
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
}).onDeepUndeclaredKey('ignore'))
// `config` is emitted normalized (port is always `number | null`); the schema accepts both forms.
export type ServerView = Omit<typeof serverViewSchema.infer, 'config'> & { config: ServerConfig }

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

const controlViewSchema = lazy(() => type({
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

const uiStatusSchema = lazy(() => type({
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

/** `PUT /api/servers/:id/secrets`: values to set and names to remove; undeclared names are refused by the route. */
export const serverSecretsSchema = lazy(() => type({
  'set?': type({ '[string]': 'string' }),
  'unset?': type('string[]'),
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

export {
  accountCreatedBodySchema,
  accountCreateSchema,
  accountIdBodySchema,
  accountListSchema,
  accountPatchSchema,
  accountSecretSchema,
  accountViewSchema,
  apiTokenScopeSchema,
  loginSchema,
  passwordValueSchema,
  scopeInfoSchema,
} from './contracts/accounts'
export type {
  AccountCreateRequest,
  AccountPatchRequest,
  AccountSecretRequest,
  AccountView,
  LoginRequest,
} from './contracts/accounts'

export {
  backupCopiesFileSchema,
  backupCopiesViewSchema,
  backupCopySchema,
  backupCreateSchema,
  backupEntrySchema,
  backupFileSchema,
  backupScheduleViewSchema,
  backupSelectionSchema,
  backupsViewSchema,
  restoreItemSchema,
  restorePlanSchema,
  restoreRequestSchema,
  restoreSkipSchema,
} from './contracts/backups'
export type {
  BackupCopiesView,
  BackupCopy,
  BackupCreate,
  BackupEntry,
  BackupFile,
  BackupSelection,
  BackupsView,
  RestoreItem,
  RestorePlan,
  RestoreRequest,
  RestoreSkip,
} from './contracts/backups'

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

export {
  ddnsConfigSchema,
  ddnsCredentialsSchema,
  ddnsDomainSchema,
  ddnsPatchSchema,
  ddnsProviderFieldSchema,
  ddnsProviderInfoSchema,
  ddnsStatusSchema,
  ddnsViewSchema,
} from './contracts/ddns'
export type {
  DdnsAccount,
  DdnsConfig,
  DdnsDomain,
  DdnsPatch,
  DdnsProviderField,
  DdnsProviderInfo,
  DdnsRecordState,
  DdnsRecordType,
  DdnsRecordView,
  DdnsStatus,
  DdnsView,
} from './contracts/ddns'

export { sseEventNames, sseLogFrameSchema, sseMessageSchema, ssePingFrameSchema, sseServerFrameSchema, sseStateFrameSchema } from './contracts/frames'
export type { SseMessage } from './contracts/frames'

export {
  bufferedLogsResponseSchema,
  jobLogViewSchema,
  logHistoryQuerySchema,
  logHistoryViewSchema,
  logPageQuerySchema,
  logServersViewSchema,
} from './contracts/logs'
export type { JobLogView, LogCursor, LogHistoryView, LogServerView } from './contracts/logs'

export {
  proxyCertificateSchema,
  proxyCertificateUploadSchema,
  proxyConfigSchema,
  proxyEngineInstallSchema,
  proxyEngineStatusSchema,
  proxyPatchSchema,
  proxyRouteSchema,
  proxyRouteViewSchema,
  proxyStatusSchema,
  proxyViewSchema,
} from './contracts/proxy'
export type {
  ProxyCertificateState,
  ProxyCertificateView,
  ProxyConfig,
  ProxyDnsAccountView,
  ProxyEngineInfo,
  ProxyEngineStatus,
  ProxyPatch,
  ProxyRoute,
  ProxyRoutePatch,
  ProxyRouteStatus,
  ProxyRouteView,
  ProxyRunState,
  ProxyStatus,
  ProxyTarget,
  ProxyTlsMode,
  ProxyView,
} from './contracts/proxy'
