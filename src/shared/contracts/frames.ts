/** The SSE frames and their `event:` names. */
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { logLineSchema } from './activity'
import { appStateSchema, serverViewSchema } from './views'

/** One SSE frame, discriminated by `type`; each is exported because the spec's `GET /api/events` names it in a `oneOf`. */
export const sseStateFrameSchema = lazy(() => type({
  type: '"hello" | "state"',
  ts: 'number',
  state: appStateSchema,
}).onDeepUndeclaredKey('ignore'))
export const sseServerFrameSchema = lazy(() => type({
  'type': '"server"',
  'ts': 'number',
  'workspaceId?': 'string',
  'serverId': 'string',
  'server': serverViewSchema,
}).onDeepUndeclaredKey('ignore'))
export const sseLogFrameSchema = lazy(() => type({
  'type': '"log"',
  'ts': 'number',
  'workspaceId?': 'string',
  'serverId': 'string',
  'lines': logLineSchema.array(),
}).onDeepUndeclaredKey('ignore'))
/** The keep-alive: proxies close a stream that stays silent for 30 s. */
export const ssePingFrameSchema = lazy(() => type({
  type: '"ping"',
  ts: 'number',
}).onDeepUndeclaredKey('ignore'))
/** Every `event:` name the streams send: each `type` above (`test/api/meta.test.ts` compares them). */
export const SSE_EVENT_NAMES = ['hello', 'log', 'ping', 'server', 'state'] as const

export const sseMessageSchema = lazy(() => sseStateFrameSchema.or(sseServerFrameSchema).or(sseLogFrameSchema).or(ssePingFrameSchema))
export type SseMessage = typeof sseMessageSchema.infer
