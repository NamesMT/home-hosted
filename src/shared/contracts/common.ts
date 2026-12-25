import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'

/** The pieces more than one config is made of: ids, addresses, ports, restart, health and stop rules. */

/** `local` -> 127.0.0.1, `lan` -> 0.0.0.0, or an explicit IPv4 to bind. */
export const bindSchema = lazy(() => type('"local" | "lan" | /^\\d{1,3}(?:\\.\\d{1,3}){3}$/'))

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

/** An environment-variable name every shell and OS accepts. */
export const secretEnvNameSchema = lazy(() => type('/^[A-Za-z_][A-Za-z0-9_]*$/')
  .describe('an environment-variable name: a letter or underscore, then letters, digits or underscores'))

/** Secret env var names, unique; the values live in the workspace's `.secrets.json`, never in a config. */
export const secretEnvNamesSchema = lazy(() => type(secretEnvNameSchema.array()))

/** `null` means no label; displays fall back with `label ?? id`. */
export const labelOrNullSchema = lazy(() => type('string | null'))

export const logBufferLinesSchema = lazy(() => type('50 <= number.integer <= 100000'))

/** Each repeated value once, in order. */
export function duplicatesIn(values: readonly string[]): string[] {
  return [...new Set(values.filter((value, index) => values.indexOf(value) !== index))]
}

// Patch variants stay default-free: a partial nested group must not pull in the code defaults.
// Every key also takes `null`, which clears it (`mergeGroup`), so the code default applies again.
export const restartPatchSchema = lazy(() => type({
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

export const healthPatchSchema = lazy(() => type({
  enabled: 'boolean | null?',
  mode: '"port" | "http" | null?',
  http: httpCheckPatchSchema.or('null').optional(),
  intervalMs: 'number >= 500 | null?',
  timeoutMs: 'number >= 100 | null?',
  unhealthyThreshold: 'number.integer >= 1 | null?',
  forceRestartAfterMs: 'number >= 0 | null?',
  startTimeoutMs: 'number >= 0 | null?',
}).onUndeclaredKey('reject'))

export const stopPatchSchema = lazy(() => type({
  signal: '"SIGTERM" | "SIGINT" | "SIGKILL" | null?',
  killGroup: 'boolean | null?',
  graceMs: 'number >= 0 | null?',
  killPortHolders: 'boolean | null?',
}).onUndeclaredKey('reject'))
