import type { ServerResponse } from 'node:http'
import { EventEmitter } from 'node:events'
import { describe, expect, it, vi } from 'vitest'
import { afterResponse, whileAnswering } from '#src/helpers/deferred'

/** Lets the `setImmediate` the helper schedules run, plus the microtask it awaits. */
function drain(): Promise<void> {
  return new Promise(resolve => setImmediate(() => setImmediate(resolve)))
}

describe('afterResponse', () => {
  it('runs the task after the current turn rather than inline', async () => {
    const order: string[] = []
    afterResponse(async () => {
      order.push('task')
    })
    order.push('sync')

    expect(order).toEqual(['sync'])
    await drain()
    expect(order).toEqual(['sync', 'task'])
  })

  it('waits for the answer to go out, however long the middleware takes with it', async () => {
    const response = Object.assign(new EventEmitter(), { closed: false }) as unknown as ServerResponse
    const task = vi.fn(async () => {})
    whileAnswering(response, () => afterResponse(task))
    await drain()
    expect(task).not.toHaveBeenCalled()
    response.emit('close')
    expect(task).toHaveBeenCalledTimes(1)
  })

  it('goes ahead without a client that never reads the answer', async () => {
    vi.useFakeTimers()
    try {
      const response = Object.assign(new EventEmitter(), { closed: false }) as unknown as ServerResponse
      const task = vi.fn(async () => {})
      whileAnswering(response, () => afterResponse(task))
      vi.advanceTimersByTime(10_000)
      response.emit('close')
      expect(task).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('hands a failure to the caller instead of rejecting', async () => {
    let seen: unknown
    afterResponse(async () => {
      throw new Error('rebind failed')
    }, (error) => {
      seen = error
    })

    await drain()
    expect(seen).toBeInstanceOf(Error)
    expect((seen as Error).message).toBe('rebind failed')
  })

  it('stays quiet when a failure has no handler, rather than crashing the process', async () => {
    afterResponse(async () => {
      throw new Error('nobody is listening')
    })

    await drain()
  })
})
