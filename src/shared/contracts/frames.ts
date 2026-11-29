/** The SSE frames, and the `event:` names derived from them. */
import { type } from 'arktype'
import { appStateSchema, logLineSchema, serverViewSchema } from '../contracts'
import { lazy } from '../lazy'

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
/** Every `event:` name the streams send, derived from the frames; a cached function so import never builds the `lazy()` schemas. */
let sseEventNamesCache: string[] | null = null
export function sseEventNames(): string[] {
  if (sseEventNamesCache !== null)
    return sseEventNamesCache
  sseEventNamesCache = [
    ...new Set([sseStateFrameSchema, sseServerFrameSchema, sseLogFrameSchema, ssePingFrameSchema]
      .flatMap((schema) => {
        // A single literal renders as `const`, a union as `enum`; the frames use both.
        const type = (schema.toJsonSchema() as { properties?: { type?: { const?: string, enum?: string[] } } })
          .properties
          ?.type
        return type?.enum ?? (type?.const === undefined ? [] : [type.const])
      })),
  ].sort()
  return sseEventNamesCache
}

export const sseMessageSchema = lazy(() => sseStateFrameSchema.or(sseServerFrameSchema).or(sseLogFrameSchema).or(ssePingFrameSchema))
export type SseMessage = typeof sseMessageSchema.infer
