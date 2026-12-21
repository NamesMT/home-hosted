import type { LogLine, LogStream } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import { describe, expect, it, vi } from 'vitest'
import { LineSplitter, LogBuffer } from '#src/services/log-buffer'

function line(text: string): LogLine {
  return { ts: 1, stream: 'stdout', text }
}

describe('logBuffer', () => {
  it('keeps chronological slices through wraps, large evictions and reuse without shifting the array', () => {
    const buffer = new LogBuffer(5)
    const splice = vi.spyOn(Array.prototype, 'splice')
    let calls = 0
    try {
      for (let i = 0; i < 13; i++) buffer.push(line(String(i)))
      calls = splice.mock.calls.length
    }
    finally {
      splice.mockRestore()
    }
    expect(calls).toBe(0)
    expect(buffer.list(4).map(item => item.text)).toEqual(['9', '10', '11', '12'])
    const huge = line('x'.repeat(4 * 1024 * 1024 + 1))
    buffer.push(huge)
    expect(buffer.list()).toEqual([huge])
    buffer.extend([line('a'), line('b')])
    expect(buffer.list(0)).toEqual([line('a'), line('b')])
    buffer.clear()
    buffer.push(line('again'))
    expect(buffer.list()).toEqual([line('again')])
  })

  it('keeps only the newest lines once at capacity', () => {
    const buffer = new LogBuffer(3)
    buffer.extend([line('a'), line('b'), line('c'), line('d')])
    expect(buffer.list().map(entry => entry.text)).toEqual(['b', 'c', 'd'])
    expect(buffer.size).toBe(3)
  })

  it('keeps the newest stderr lines after the ring has evicted them, and forgets them on clear', () => {
    const buffer = new LogBuffer(2)
    buffer.push({ ts: 1, stream: 'stderr', text: 'cause' })
    buffer.extend([line('a'), line('b'), line('c')])
    expect(buffer.list().map(entry => entry.text)).toEqual(['b', 'c'])
    expect(buffer.recentStderr.map(entry => entry.text)).toEqual(['cause'])

    for (let index = 0; index < 50; index += 1)
      buffer.push({ ts: index, stream: 'stderr', text: `e${index}` })
    expect(buffer.recentStderr.length).toBeLessThanOrEqual(32)
    expect(buffer.recentStderr.at(-1)?.text).toBe('e49')

    buffer.clear()
    expect(buffer.recentStderr).toEqual([])
  })

  it('drops the oldest lines past its total-size ceiling, not only past its line count', () => {
    const buffer = new LogBuffer(500)
    const chunk = 'x'.repeat(60 * 1024)
    for (let index = 0; index < 200; index += 1)
      buffer.push({ ts: index, stream: 'stdout', text: `${index}:${chunk}` })

    const held = buffer.size
    expect(held).toBeLessThan(200)
    expect(held).toBeGreaterThan(1)
    expect(buffer.list(1)[0]?.text.startsWith('199:')).toBe(true)
  })

  it('still honours the line count when lines are small', () => {
    const buffer = new LogBuffer(3)
    for (let index = 0; index < 10; index += 1)
      buffer.push({ ts: index, stream: 'stdout', text: `line-${index}` })

    expect(buffer.size).toBe(3)
    expect(buffer.list().map(line => line.text)).toEqual(['line-7', 'line-8', 'line-9'])
  })

  it('returns a copy so callers cannot mutate the ring', () => {
    const buffer = new LogBuffer(2)
    buffer.push(line('a'))
    const listed = buffer.list()
    listed.push(line('b'))
    expect(buffer.size).toBe(1)
  })

  it('limits from the tail', () => {
    const buffer = new LogBuffer(10)
    buffer.extend([line('a'), line('b'), line('c')])
    expect(buffer.list(2).map(entry => entry.text)).toEqual(['b', 'c'])
  })

  it('clears', () => {
    const buffer = new LogBuffer(5)
    buffer.push(line('a'))
    buffer.clear()
    expect(buffer.list()).toEqual([])
  })
})

describe('lineSplitter', () => {
  it('emits complete lines only, buffering the trailing partial one', () => {
    const seen: Array<[LogStream, string]> = []
    const splitter = new LineSplitter((stream, text) => seen.push([stream, text]))

    splitter.push('stdout', 'hel')
    expect(seen).toEqual([])

    splitter.push('stdout', 'lo\nworld\n')
    expect(seen).toEqual([['stdout', 'hello'], ['stdout', 'world']])
  })

  it('strips carriage returns from CRLF output', () => {
    const seen: string[] = []
    const splitter = new LineSplitter((_stream, text) => seen.push(text))
    splitter.push('stdout', 'a\r\nb\r\n')
    expect(seen).toEqual(['a', 'b'])
  })

  it('flushes an unterminated final line', () => {
    const seen: string[] = []
    const splitter = new LineSplitter((_stream, text) => seen.push(text))
    splitter.push('stderr', 'partial')
    splitter.flush('stderr')
    expect(seen).toEqual(['partial'])
    splitter.flush('stderr')
    expect(seen).toEqual(['partial'])
  })

  it('emits an oversized partial line instead of buffering it forever', () => {
    const seen: string[] = []
    const splitter = new LineSplitter((_stream, text) => seen.push(text))
    const huge = 'x'.repeat(200 * 1024)

    splitter.push('stdout', huge)

    expect(huge.startsWith(seen.join(''))).toBe(true)
    expect(seen.length).toBeGreaterThan(1)
    expect(seen.every(text => text.length <= 64 * 1024)).toBe(true)

    splitter.flush('stdout')
    expect(seen.join('')).toBe(huge)
  })

  it('keeps a multibyte character that straddles two chunks', () => {
    const seen: string[] = []
    const splitter = new LineSplitter((_stream, text) => seen.push(text))
    const bytes = Buffer.from(`${'x'.repeat(65_535)}€€€\nend €`)
    const cut = 65_536 // one byte into the first `€`
    splitter.push('stdout', bytes.subarray(0, cut))
    splitter.push('stdout', bytes.subarray(cut, cut + 4)) // ends mid second `€`
    splitter.push('stdout', bytes.subarray(cut + 4, bytes.length - 1)) // ends mid the last `€`
    splitter.push('stdout', bytes.subarray(bytes.length - 1))
    splitter.flush('stdout')

    expect(seen.join('\n')).toBe(`${'x'.repeat(65_535)}€€€\nend €`)
    expect(seen.join('')).not.toContain('�')
  })

  it('renders a stream that ends mid-character once, at flush', () => {
    const seen: string[] = []
    const splitter = new LineSplitter((_stream, text) => seen.push(text))
    splitter.push('stdout', Buffer.from('ok\n'))
    splitter.push('stdout', Buffer.from('€').subarray(0, 2))
    splitter.flush('stdout')
    expect(seen).toEqual(['ok', '�'])
  })

  it('strips the carriage return of a flushed partial line too', () => {
    const seen: string[] = []
    const splitter = new LineSplitter((_stream, text) => seen.push(text))
    splitter.push('stdout', 'done\r')
    splitter.flush('stdout')
    expect(seen).toEqual(['done'])
  })
})
