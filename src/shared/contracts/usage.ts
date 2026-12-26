import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { integerParam } from '../query-params'

/** A server's recorded CPU and memory: `GET /api/servers/:id/usage`. */

/** `?hours=` of the route: up to the seven days the panel keeps, 24 when omitted. */
export const usageQuerySchema = lazy(() => type({
  'hours?': integerParam(1, 168),
}))

const usagePointSchema = lazy(() => type({
  /** When the span starts, in epoch milliseconds. */
  'at': 'number',
  /** Percent of one core, summed over the process tree. Absent when nothing was measured. */
  'cpuAvg?': 'number',
  'cpuMax?': 'number',
  'rssMax?': 'number',
}))

export type UsagePoint = typeof usagePointSchema.infer

const usageEventSchema = lazy(() => type({
  ts: 'number',
  /** A history event type; a newer panel may add one, so any string is taken. */
  type: 'string',
}))

export type UsageEvent = typeof usageEventSchema.infer

export const serverUsageSchema = lazy(() => type({
  /** The width of one point, which grows with the window asked for. */
  bucketMs: 'number',
  /** The window answered, on the panel's clock. */
  from: 'number',
  to: 'number',
  /** Oldest first. A span with no reading has no point. */
  points: usagePointSchema.array(),
  events: usageEventSchema.array(),
}).onDeepUndeclaredKey('ignore'))

export type ServerUsage = typeof serverUsageSchema.infer
