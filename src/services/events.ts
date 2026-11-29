import type { SseMessage } from '#src/shared/contracts'
import { serverKey } from '#src/shared/server-key'

/** `seq` is the panel-wide frame number: the SSE `id:` line, and what a resume addresses. */
export type EventListener = (message: SseMessage, seq: number) => void

const ALL = '*'

/** Kept for a resume: both ceilings apply (a log frame can be a large batch), oldest first out. */
const MAX_BUFFERED_FRAMES = 200
const MAX_BUFFERED_BYTES = 256 * 1024

/** Only `log` frames: replaying an older snapshot frame would regress the state a resume just sent. */
const REPLAYABLE = new Set(['log'])

function frameBytes(message: SseMessage): number {
  if (message.type !== 'log')
    return 0
  // Per line: the text plus JSON punctuation and the `{ ts, stream }` around it.
  return message.lines.reduce((sum, line) => sum + line.text.length + 48, 64)
}

/** Fan-out for SSE subscribers, optionally scoped to one server by `workspaceId/serverId`. */
export { serverKey } from '#src/shared/server-key'

export class EventHub {
  private readonly listeners = new Map<string, Set<EventListener>>()
  /** Per panel, not per stream, so an `id` is meaningful across a reconnect. */
  private seq = 0
  private readonly buffer: Array<{ seq: number, message: SseMessage, bytes: number }> = []
  private bufferedBytes = 0

  get lastSeq(): number {
    return this.seq
  }

  get bufferedFrames(): number {
    return this.buffer.length
  }

  subscribe(key: string | null, listener: EventListener): () => void {
    const bucketKey = key ?? ALL
    const bucket = this.listeners.get(bucketKey) ?? new Set<EventListener>()
    bucket.add(listener)
    this.listeners.set(bucketKey, bucket)

    return () => {
      bucket.delete(listener)
      if (bucket.size === 0)
        this.listeners.delete(bucketKey)
    }
  }

  /**
   * Replays the buffered frames after `since`, then subscribes. The replay is synchronous, so no frame
   * can land in the gap.
   */
  subscribeFrom(key: string | null, since: number, listener: EventListener): () => void {
    for (const entry of this.buffer) {
      if (entry.seq > since && matches(key, entry.message))
        listener(entry.message, entry.seq)
    }
    return this.subscribe(key, listener)
  }

  publish(message: SseMessage): void {
    const seq = ++this.seq
    if (REPLAYABLE.has(message.type))
      this.remember(seq, message)

    this.dispatch(ALL, message, seq)
    if ((message.type === 'server' || message.type === 'log') && message.workspaceId)
      this.dispatch(serverKey(message.workspaceId, message.serverId), message, seq)
  }

  private remember(seq: number, message: SseMessage): void {
    const bytes = frameBytes(message)
    this.buffer.push({ seq, message, bytes })
    this.bufferedBytes += bytes
    while (this.buffer.length > MAX_BUFFERED_FRAMES || this.bufferedBytes > MAX_BUFFERED_BYTES) {
      const dropped = this.buffer.shift()
      if (dropped === undefined)
        break
      this.bufferedBytes -= dropped.bytes
    }
  }

  private dispatch(key: string, message: SseMessage, seq: number): void {
    const bucket = this.listeners.get(key)
    if (!bucket)
      return
    for (const listener of [...bucket]) {
      try {
        listener(message, seq)
      }
      catch {
        bucket.delete(listener)
      }
    }
  }
}

/** The same rule `publish` dispatches by, so a replay cannot deliver a frame live would filter. */
function matches(key: string | null, message: SseMessage): boolean {
  if (key === null)
    return true
  if (message.type !== 'server' && message.type !== 'log')
    return false
  return message.workspaceId !== undefined && serverKey(message.workspaceId, message.serverId) === key
}
