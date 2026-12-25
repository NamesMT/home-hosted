/** The log shapes: buffered lines, on-disk history, and what a page needs to explain an empty answer. */
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { integerParam } from '../query-params'
import { logLineSchema, serverStatusSchema } from './activity'

/** `GET /api/servers/:id/logs` — the buffered lines, straight from memory: no window, no rotation. */
export const bufferedLogsResponseSchema = lazy(() => type({
  lines: logLineSchema.array(),
}))

/** One job's log; `enabled` is `logs.persist`, so a page can say "nothing kept" rather than "nothing printed". */
export const jobLogViewSchema = lazy(() => type({
  jobId: 'string',
  enabled: 'boolean',
  sizeBytes: 'number',
  files: 'string[]',
  lines: logLineSchema.array(),
}))
export type JobLogView = typeof jobLogViewSchema.infer

export const logHistoryQuerySchema = lazy(() => type({
  /** Lines to show, 50–5000; outside the range is a `400`, not a clamp. */
  'tail?': integerParam(50, 5000),
  /** Case-insensitive filter, applied (like `stream`) to a window wider than `tail`; `searched` reports how many lines were read. */
  'search': 'string?',
  'stream': '"stdout" | "stderr" | "system"?',
  /** Lines after this cursor (a line's `ts`); with neither `since` nor `before`, the tail. */
  'since?': integerParam(0, 9_999_999_999_999),
  /** Return the lines **before** this cursor — the other direction, for backfill. */
  'before?': integerParam(0, 9_999_999_999_999),
}))

/**
 * A position in a log, for `GET /api/logs/:id`. `<ts>:<n>` is one line's `cursor` — the `n`th line
 * logged in millisecond `ts` — so paging never skips a line that shares its millisecond. A bare `<ts>`
 * is the older spelling and stands for that whole millisecond.
 */
export interface LogCursor {
  ts: number
  /** `null` for a bare millisecond. */
  n: number | null
}

const logCursorParam = lazy(() => type(/^\d{1,13}(?::\d{1,9})?$/).pipe((raw): LogCursor => {
  const [ts, n] = raw.split(':')
  return { ts: Number(ts), n: n === undefined ? null : Number(n) }
}))

/**
 * `GET /api/logs/:id`'s query. `after` and `before` are **log cursors**, not the `?since=<seq>` of the
 * event streams; `since` is kept as the older name for `after`.
 */
export const logPageQuerySchema = lazy(() => type({
  /** Lines to show, 50–5000; outside the range is a `400`, not a clamp. */
  'tail?': integerParam(50, 5000),
  'search': 'string?',
  'stream': '"stdout" | "stderr" | "system"?',
  /** Lines after this cursor, oldest first. */
  'after?': logCursorParam,
  /** The older name for `after`; send one or the other. */
  'since?': logCursorParam,
  /** Lines before this cursor, newest last — the other direction, for backfill. */
  'before?': logCursorParam,
}))

/** `GET /api/log-search`'s query: every server's and job's log, in one workspace or in all of them. */
export const logSearchQuerySchema = lazy(() => type({
  'search?': 'string >= 1',
  'stream?': '"stdout" | "stderr" | "system"',
  /** Lines from this moment on, epoch ms. */
  'since?': integerParam(0, 9_999_999_999_999),
  'limit?': integerParam(1, 1000),
  'workspace?': 'string',
}).onUndeclaredKey('reject'))

const logMatchSchema = lazy(() => type({
  workspaceId: 'string',
  kind: '"server" | "job"',
  id: 'string',
}).merge(logLineSchema))
export type LogMatch = typeof logMatchSchema.infer

export const logSearchViewSchema = lazy(() => type({
  /** How many lines matched; `lines` holds the newest of them, oldest first. */
  matched: 'number',
  lines: logMatchSchema.array(),
  /** Workspaces that keep no server logs (`logs.persist` is off), so theirs were not searched. */
  notKept: 'string[]',
}))
export type LogSearchView = typeof logSearchViewSchema.infer

const logFileInfoSchema = lazy(() => type({
  name: 'string',
  sizeBytes: 'number',
}))

const logServerViewSchema = lazy(() => type({
  serverId: 'string',
  label: 'string',
  status: serverStatusSchema,
  enabled: 'boolean',
  sizeBytes: 'number',
  files: logFileInfoSchema.array(),
}))
export type LogServerView = typeof logServerViewSchema.infer

export const logServersViewSchema = lazy(() => type({
  servers: logServerViewSchema.array(),
}))

/** One entry's log **from disk**, with its rotation and search window — the shape the UIs parse. */
export const logHistoryViewSchema = lazy(() => type({
  serverId: 'string',
  enabled: 'boolean',
  sizeBytes: 'number',
  files: type('string[]'),
  /** How many lines the search looked at, or null when not searching. */
  searched: 'number | null',
  lines: logLineSchema.array(),
}))
export type LogHistoryView = typeof logHistoryViewSchema.infer
