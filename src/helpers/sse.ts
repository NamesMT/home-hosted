import type { SSEStreamingApi } from 'hono/streaming'

/** Log frames queued past this are dropped; a client that falls behind loses output, not state. */
const MAX_QUEUED_LOGS = 200

interface Frame {
  event: string
  data: string
  /** Frames sharing a key supersede each other; `null` is a frame that never coalesces. */
  key: string | null
  id?: number
  retry?: number
}

/**
 * One subscriber's outbound queue, bounded: a queued `state`/`server` frame is replaced by the newer
 * one, and log frames are dropped once too many are waiting.
 */
export function sseChannel(stream: SSEStreamingApi) {
  const queue: Frame[] = []
  const state = { closed: false }
  let writing = false

  const pump = async (): Promise<void> => {
    if (writing)
      return
    writing = true
    try {
      while (!state.closed && queue.length > 0) {
        const frame = queue.shift()!
        await stream.writeSSE({
          event: frame.event,
          data: frame.data,
          ...(frame.id === undefined ? {} : { id: String(frame.id) }),
          ...(frame.retry === undefined ? {} : { retry: frame.retry }),
        })
      }
    }
    catch {
      state.closed = true
      queue.length = 0
    }
    finally {
      writing = false
    }
  }

  return {
    get closed(): boolean {
      return state.closed
    },
    close(): void {
      state.closed = true
      queue.length = 0
    },
    /**
     * Queue a frame: `key` supersedes a queued frame with the same key; `droppable` caps it. A coalesced
     * frame takes the newer id with its newer data, or a resuming client would be replayed frames it has.
     */
    send(event: string, data: string, options: { key?: string, droppable?: boolean, id?: number, retry?: number } = {}): void {
      if (state.closed)
        return
      const key = options.key ?? null
      const id = options.id
      const retry = options.retry
      if (key !== null) {
        const index = queue.findIndex(frame => frame.key === key)
        if (index !== -1) {
          queue[index] = { event, data, key, ...(id === undefined ? {} : { id }), ...(retry === undefined ? {} : { retry }) }
          return
        }
      }
      else if (options.droppable === true && queue.filter(frame => frame.event === event).length >= MAX_QUEUED_LOGS) {
        return
      }
      queue.push({ event, data, key, ...(id === undefined ? {} : { id }), ...(retry === undefined ? {} : { retry }) })
      void pump()
    },
  }
}

/** The coalescing key for a hub message: snapshots supersede, logs and one-offs do not. */
export function frameKey(message: { type: string, workspaceId?: string, serverId?: string }): string | undefined {
  if (message.type === 'state')
    return 'state'
  if (message.type === 'server')
    return `server:${message.workspaceId ?? ''}/${message.serverId ?? ''}`
  return undefined
}
