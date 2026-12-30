import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { bindSchema, duplicatesIn, healthPatchSchema, healthSchema, labelOrNullSchema, logBufferLinesSchema, onPortConflictSchema, portSchema, restartPatchSchema, restartSchema, secretEnvNamesSchema, stopPatchSchema, stopSchema } from './common'

/** Server entries: the config, its patches and deploys. */

const resourcesSchema = lazy(() => type({
  /** Restart when the tree's RSS exceeds this; 0 disables. */
  maxRssBytes: 'number.integer >= 0 = 0',
}).onUndeclaredKey('reject'))

/** One deploy step. `cwd` resolves against the entry's own working directory; absent means that directory. */
const deployStepSchema = lazy(() => type({
  'command': 'string >= 1',
  'args': type('string[]').default(() => []),
  'cwd?': 'string',
  'timeoutMs': 'number >= 1000 = 300000',
}).onUndeclaredKey('reject'))

/** Ordered steps, then a restart. A failed step stops the deploy and keeps the old process running. */
const deploySchema = lazy(() => type({
  'steps': deployStepSchema.array().atLeastLength(1),
  'restart': 'boolean = true',
  /** Steps that bring the old version back, run when a step fails or the restarted server does not come up. */
  'undo?': deployStepSchema.array(),
  /** Names from the entry's `secretEnv` its steps may read; every other declared secret is withheld. */
  'secretEnv?': secretEnvNamesSchema,
  /** The branch whose push deploys, for a push webhook; absent or empty means the repository's default branch. */
  'hookBranch?': 'string <= 255',
}).onUndeclaredKey('reject'))

/** Patch form of `deploy`: no defaults, because the group is replaced whole and a default would re-arm an untouched deploy. */
const deployStepPatchSchema = lazy(() => type({
  'command': 'string >= 1?',
  'args': 'string[]?',
  'cwd?': 'string',
  'timeoutMs': 'number >= 1000?',
}).onUndeclaredKey('reject'))

const deployPatchSchema = lazy(() => type({
  'steps?': deployStepPatchSchema.array().atLeastLength(1),
  'restart?': 'boolean',
  'undo?': deployStepPatchSchema.array(),
  'secretEnv?': secretEnvNamesSchema,
  'hookBranch?': 'string <= 255',
}).onUndeclaredKey('reject'))

const deployOrNullSchema = lazy(() => deploySchema.or(type('null')))

const deployPatchOrNullSchema = lazy(() => deployPatchSchema.or(type('null')))

export const deployStatusSchema = lazy(() => type({
  'running': 'boolean',
  'lastAt?': 'number',
  'lastOutcome?': '"ok" | "failed"',
  'lastError?': 'string',
  /** A push webhook is set up for this server. */
  'hook?': 'boolean',
}))

/** A new push webhook. The secret is in this answer only. */
export const deployHookSchema = lazy(() => type({
  /** On this panel; the Git host needs it behind an address it can reach. */
  path: 'string',
  secret: 'string',
}))

export type DeployHook = typeof deployHookSchema.infer

/** How long a server's alerts stay silent; a week at most, so nothing is muted and forgotten. */
export const snoozeSchema = lazy(() => type({ 'minutes': '1 <= number.integer <= 10080', 'pauseRecovery?': 'boolean' }).onUndeclaredKey('reject'))

/** What a Git host is told. */
export const deployHookAnswerSchema = lazy(() => type({
  'ok': 'boolean',
  'ignored?': 'string',
  /** A deploy was running; this one follows it. */
  'queued?': 'boolean',
}))

/** A finished deploy. `ok` is about the steps; `restart` (absent from an older panel) is what followed them. */
export const deployResultSchema = lazy(() => type({
  'ok': 'boolean',
  'restart?': type({
    /** `skipped`: `restart` is off, or the server was not up before the deploy. */
    'outcome': '"started" | "refused" | "skipped"',
    'error?': 'string',
    /** When the new process began, so a caller watching it can tell it from a later one. */
    'startedAt?': 'number',
  }),
}))

export type DeployResponse = typeof deployResultSchema.infer

/** `detail` of a `DEPLOY_FAILED` refusal, and the undo step that failed for `DEPLOY_UNHEALTHY`. Absent from an older panel, and when the deploy was stopped. */
export const deployFailureSchema = lazy(() => type({
  /** 1-based, of `steps`. */
  'step': 'number',
  'steps': 'number',
  'command': 'string',
  /** Absent when the step timed out, was killed or never started. */
  'exitCode?': 'number',
  'timedOut?': 'boolean',
  /** The step's own last lines, oldest first: plain text, bounded, known secrets masked. Untrusted. */
  'output?': 'string[]',
}))

export type DeployFailure = typeof deployFailureSchema.infer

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

/** Uniqueness is checked here, not by a schema narrow, so the schema still renders to JSON Schema. */
export function duplicateSecretEnvNames(names: readonly string[]): string[] {
  return duplicatesIn(names)
}

/** What a deploy's steps may not read: every declared secret its `deploy.secretEnv` does not name. */
export function secretsWithheldFromDeploy(config: { secretEnv?: readonly string[], deploy?: { secretEnv?: readonly string[] } | null }): string[] {
  const allowed = new Set(config.deploy?.secretEnv)
  return (config.secretEnv ?? []).filter(name => !allowed.has(name))
}

/** Why `deploy.secretEnv` cannot be saved, or `null`: it may only name what the entry's `secretEnv` declares. */
export function deploySecretProblem(config: { secretEnv?: readonly string[], deploy?: { secretEnv?: readonly string[] } | null }): string | null {
  const declared = new Set(config.secretEnv)
  const unknown = (config.deploy?.secretEnv ?? []).filter(name => !declared.has(name))
  return unknown.length === 0 ? null : `deploy.secretEnv names ${unknown.map(name => `"${name}"`).join(', ')}, which the server's secretEnv does not declare`
}

const onDemandSchema = lazy(() => type({
  /** Minutes without a visit before it is stopped; `0` leaves it running. */
  idleMinutes: '0 <= number.integer <= 10080 = 15',
}).onUndeclaredKey('reject'))
export const onDemandOrNullSchema = lazy(() => onDemandSchema.or(type('null')))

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
  /** Start it when someone opens its address through the reverse proxy, and stop it when nobody does. Absent: only a person or `autostart` starts it. */
  onDemand: onDemandOrNullSchema.optional(),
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

const resourcesPatchSchema = lazy(() => type({
  maxRssBytes: 'number.integer >= 0?',
}).onUndeclaredKey('reject'))

/** A function, so the schemas it names are built only when a patch schema is. */
function editableFields() {
  return {
    /** `null` clears it, the spelling `serverSchema` accepts and `label ?? id` needs. */
    'label?': labelOrNullSchema,
    'enabled': 'boolean?',
    'autostart': 'boolean?',
    'persistent': 'boolean?',
    'command': 'string?',
    'args': 'string[]?',
    'cwd': 'string?',
    'env': 'Record<string, string>?',
    'dataEnvs': 'Record<string, string>?',
    'bootstrap?': bootstrapPatchOrNullSchema,
    'deploy?': deployPatchOrNullSchema,
    'dump?': backupHookPatchOrNullSchema,
    'load?': backupHookPatchOrNullSchema,
    'port?': portSchema,
    'onDemand?': onDemandOrNullSchema,
    'bind?': bindSchema,
    'onPortConflict?': onPortConflictSchema,
    'restart?': restartPatchSchema,
    'health?': healthPatchSchema,
    'stop?': stopPatchSchema,
    'logBufferLines?': logBufferLinesSchema,
    'dependsOn?': type('string[]'),
    'envFile': 'string?',
    'resources?': resourcesPatchSchema,
    'backupPaths?': type('string[]'),
    'backupIgnoreGenerated': 'boolean?',
    'secretEnv?': secretEnvNamesSchema,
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
  'changeId?': 'string',
  'previewId?': 'string',
  'dryRun?': 'boolean',
  'warnings?': 'string[]',
}).onDeepUndeclaredKey('ignore'))

export type ServerWriteResponse = typeof serverWriteResponseSchema.infer
