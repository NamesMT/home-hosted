/** The log shapes: buffered lines, on-disk history, and what a page needs to explain an empty answer. */
import { type } from 'arktype'
import { logLineSchema, serverStatusSchema } from '../contracts'
import { lazy } from '../lazy'
import { integerParam } from '../query-params'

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

export const logLinesResponseSchema = lazy(() => type({
  serverId: 'string',
  enabled: 'boolean',
  sizeBytes: 'number',
  /** The rotated files this entry has, newest first. */
  files: 'string[]',
  /** How many lines the search looked at, or null when the request carried no `search`. */
  searched: 'number | null',
  lines: logLineSchema.array(),
}))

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
