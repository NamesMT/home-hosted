import { describe, expect, it, vi } from 'vitest'
import { serializeFrame } from '#src/helpers/event-stream'

describe('a frame published to several streams', () => {
  it('is serialised once, not once per subscriber', () => {
    const frame = { type: 'state', ts: 1, state: { big: 'x'.repeat(1000) } }
    const stringify = vi.spyOn(JSON, 'stringify')
    try {
      const first = serializeFrame(frame)
      const second = serializeFrame(frame)
      expect(second).toBe(first)
      expect(stringify).toHaveBeenCalledTimes(1)
      const next = { ...frame, ts: 2 }
      expect(serializeFrame(next)).toContain('"ts":2')
    }
    finally {
      stringify.mockRestore()
    }
  })
})
