import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'

/** Who did what, and what a process printed: origins, the audit log, a server's history and log lines. */

/**
 * Who caused an event: `policy` is the panel itself, `boot` autostart, `user` a person (a session, or the CLI),
 * `agent` an account's bearer credential, an MCP client, or a CLI caller that named itself.
 */
const historyActorSchema = lazy(() => type.enumerated('policy', 'user', 'agent', 'boot'))

export type HistoryActor = typeof historyActorSchema.infer

/** How a request arrived. `open`: `/api` with authentication off, so nothing identified the caller. `file`: no request, the file was edited. `hook`: a Git host's push. */
const actionChannelSchema = lazy(() => type.enumerated('ui', 'api', 'cli', 'mcp', 'open', 'file', 'hook'))

export type ActionChannel = typeof actionChannelSchema.infer

/** Who asked for something, carried with it into history, job runs and the audit log. */
export const actionOriginSchema = lazy(() => type({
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

export const serverStatusSchema = lazy(() => type('"stopped" | "starting" | "running" | "stopping" | "backoff" | "crashed" | "conflict"'))

export type ServerStatus = typeof serverStatusSchema.infer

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

export const serverHistorySchema = lazy(() => type({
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
