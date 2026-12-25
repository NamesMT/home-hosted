import type { Context } from 'hono'
import type { AuthIdentity, AuthService } from '#src/services/auth'
import { streamSSE } from 'hono/streaming'
import { frameKey, sseChannel } from '#src/helpers/sse'
import { accessRefusal, guardIdentity, requestIdentity } from '#src/middleware/auth'

const PING_INTERVAL_MS = 15_000

/** The `retry:` hint, sent once on the opening frame: it is a per-connection setting. */
const RETRY_HINT_MS = 3_000

export interface StreamFrame { type: string, workspaceId?: string, serverId?: string }

export interface StreamResumeOptions {
  since?: number | null
  /**
   * The panel's current sequence, for the opening snapshot. The snapshot's `id:` is the sequence it
   * describes, so a resumed client's last-event id never jumps past frames it has not been sent.
   */
  currentSeq: () => number
}

/**
 * The one way a route serves server-sent events.
 *
 * The auth guard only sees the request that opens a stream, so the stream re-asks `accessRefusal` on
 * every ping and whenever a credential changes. It ends when refused, and when what the caller may do is no
 * longer what the guards let in (a temporary scope ran out): a client reconnects, and is judged again. The
 * re-check never slides the session: an open tab must not keep an idle session alive.
 */
export function serveEventStream(
  c: Context,
  auth: AuthService,
  start: (send: (message: StreamFrame, seq?: number) => void, resumeFrom: number | null) => () => void,
  options: StreamResumeOptions,
): Response {
  return streamSSE(c, async (stream) => {
    const channel = sseChannel(stream)
    const resumeFrom = options.since ?? null
    let wake: (() => void) | null = null
    const end = (): void => {
      channel.close()
      wake?.()
    }

    const access = ({ account }: AuthIdentity): string => JSON.stringify([account?.scopes, account?.workspaces, account?.servers])
    const admitted = access(guardIdentity(c) ?? requestIdentity(c, auth, { slide: false }))
    const recheck = (): void => {
      if (channel.closed)
        return
      const identity = requestIdentity(c, auth, { slide: false })
      if (accessRefusal(c, auth, identity) !== null || access(identity) !== admitted)
        end()
    }
    const stopWatchingAuth = auth.onCredentialsChanged(recheck)
    stream.onAbort(end)

    let opened = false
    /**
     * Every frame carries an `id:` so a client can resume. A resumed stream numbers its snapshot at the
     * resume point and replayed frames keep their own sequence, so `Last-Event-ID` stays monotonic.
     */
    const send = (message: StreamFrame, seq?: number): void => {
      const id = seq ?? resumeFrom ?? options.currentSeq()
      const retry = opened ? undefined : RETRY_HINT_MS
      opened = true
      channel.send(message.type, serializeFrame(message), {
        key: frameKey(message),
        droppable: message.type === 'log',
        id,
        ...(retry === undefined ? {} : { retry }),
      })
    }
    const unsubscribe = start(send, resumeFrom)

    try {
      while (!channel.closed) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, PING_INTERVAL_MS)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        wake = null
        recheck()
        // A keep-alive carries the current sequence: it moves nothing and claims nothing.
        channel.send('ping', String(Date.now()), { key: 'ping', id: options.currentSeq() })
      }
    }
    finally {
      stopWatchingAuth()
      unsubscribe()
    }
  })
}

/**
 * Where a stream resumes from: `?since=` (it wins) or the `Last-Event-ID` header. A malformed value
 * is ignored rather than resumed from `NaN`, which would replay the whole buffer.
 */
export function resumePoint(c: Context, querySince?: number): number | null {
  if (querySince !== undefined)
    return Math.max(0, querySince)
  const header = c.req.header('last-event-id')
  if (header === undefined)
    return null
  const trimmed = header.trim()
  return /^\d+$/.test(trimmed) ? Number(trimmed) : null
}

/** One serialisation per published frame, however many streams carry it (frames are never mutated). */
const serialized = new WeakMap<object, string>()

export function serializeFrame(message: StreamFrame): string {
  let text = serialized.get(message)
  if (text === undefined) {
    text = JSON.stringify(message)
    serialized.set(message, text)
  }
  return text
}
