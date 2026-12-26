import type { AppDeps } from '#src/app'
import type { SseMessage } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { unknownServerError } from '#src/helpers/action-result'
import { resumePoint, serveEventStream } from '#src/helpers/event-stream'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, sseResponse } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { mayReadLog, readableView, readerOf, requireWorkspace, workspaceLimit } from '#src/helpers/workspace'
import { serverKey } from '#src/services/events'
import { narrowStateFor } from '#src/services/state'
import { lazy } from '#src/shared/lazy'
import { booleanParam, integerParam } from '#src/shared/query-params'

const eventsQuery = lazy(() => type({
  /** Only this server's frames — in `workspace`, or the default workspace when that is omitted. */
  'serverId?': 'string',
  /** Only this workspace's server and log frames. */
  'workspace?': 'string',
  /** `logs=0`/`false` drops log frames; the first frame is always the full state. */
  'logs?': booleanParam,
  /** Resume after this sequence (wins over `Last-Event-ID`). Negative is refused, not clamped. */
  'since?': integerParam(0, 9_999_999_999_999),
}).onUndeclaredKey('reject'))

/**
 * One SSE stream per subscriber. `?workspace=<id>` narrows server and log frames to one workspace,
 * `&serverId=<id>` to one server of it; the first frame is always the full state snapshot.
 *
 * A resuming client (`Last-Event-ID` or `?since=`) gets one current snapshot first, then the replay
 * of buffered `log` frames after that sequence, with their original (older) ids — apply the replay
 * to the log buffer only. Snapshot frames are never replayed.
 *
 * Unknown ids are refused before the stream opens: silence would read as "nothing is happening".
 */
export function createEventsRoute(deps: AppDeps) {
  return appFactory.createApp()
    .get(
      '/events',
      describeRoute({
        tags: ['panel'],
        summary: 'Panel state and log frames as server-sent events',
        description: 'Narrowed for an account with a `workspaces` limit, like `GET /api/state`. Every frame carries an `id:` sequence. Reconnect with `Last-Event-ID` (or `?since=<seq>`) to replay the buffered `log` frames after one current snapshot.',
        parameters: [{
          name: 'since',
          in: 'query',
          required: false,
          description: 'Resume after this sequence (the last `id:` the client saw).',
          schema: { type: 'integer' },
        }],
        responses: { 200: sseResponse('one frame per event: `hello`, `state`, `server`, `log`, `ping`'), 404: ERROR_RESPONSES[404] },
      }),
      validate('query', eventsQuery),
      (c) => {
        const query = c.req.valid('query')
        const serverId = query.serverId ?? null
        const includeLogs = query.logs !== false
        const since = resumePoint(c, query.since)

        // The live feed carries every workspace's frames, so a limited credential is narrowed here.
        const limit = workspaceLimit(c)

        // A server id without a workspace means the default workspace, as everywhere else.
        const runtime = serverId === null && query.workspace === undefined
          ? null
          : requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), query.workspace)
        const workspaceId = runtime?.id ?? null

        // The limit is checked before the id lookup: the reverse order is an existence oracle over another
        // workspace's server ids (403 for one that exists, 404 otherwise).
        if (limit !== null && workspaceId !== null && !limit.includes(workspaceId)) {
          throw new DetailedError(
            `this account is limited to ${limit.join(', ')} — it cannot watch "${workspaceId}"`,
            { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: limit } },
          )
        }

        if (serverId !== null && runtime !== null && !runtime.store.getServer(serverId))
          throw unknownServerError(serverId)

        return serveEventStream(c, deps.auth, (send, resumeFrom) => {
          const subscription = workspaceId !== null && serverId !== null ? serverKey(workspaceId, serverId) : null
          const logInterest = !includeLogs ? [] : workspaceId === null ? limit : [workspaceId]
          /**
           * The frame to deliver, or `null` to drop it. Snapshots are narrowed to the credential's workspaces
           * (`narrowStateFor`), not dropped.
           */
          const shape = (message: SseMessage): SseMessage | null => {
            if (!includeLogs && message.type === 'log')
              return null
            if (message.type === 'hello' || message.type === 'state')
              return { ...message, state: narrowStateFor(message.state, readerOf(c)) }
            // A limited credential sees server and log frames only for the workspaces it names.
            if (limit !== null && 'workspaceId' in message && message.workspaceId !== undefined && !limit.includes(message.workspaceId))
              return null
            if (message.type === 'server')
              message = { ...message, server: readableView(c, message.workspaceId ?? '', message.server) }
            if (message.type === 'log' && !mayReadLog(c, message.workspaceId ?? '', message.serverId))
              return null
            // `?workspace=` alone narrows server and log frames; snapshots are panel-wide.
            if (subscription === null && workspaceId !== null && 'workspaceId' in message && message.workspaceId !== workspaceId)
              return null
            return message
          }
          const hello: SseMessage = { type: 'hello', ts: Date.now(), state: narrowStateFor(deps.panel.getState(), readerOf(c)) }

          // Synchronous from the first send to the subscription, so `hello` is always first. A fresh stream
          // subscribes first so a frame published as it opens is queued, not dropped.
          const forward = (message: SseMessage, seq: number): void => {
            const shaped = shape(message)
            if (shaped !== null)
              send(shaped, seq)
          }
          if (resumeFrom === null) {
            const unsubscribe = deps.hub.subscribe(subscription, forward, logInterest)
            send(hello)
            return unsubscribe
          }

          // Resuming: the snapshot goes first (it is current), then the replay of older log frames.
          send(hello)
          return deps.hub.subscribeFrom(subscription, resumeFrom, forward, logInterest)
        }, { since, currentSeq: () => deps.hub.lastSeq })
      },
    )
}
