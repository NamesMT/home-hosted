import type { LogLine } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { LogRelay } from '#src/services/log-relay'

const cleanups: Array<() => void> = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup()
})

async function tempFile(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-relay-'))
  cleanups.push(() => fs.rmSync(dir, { recursive: true, force: true }))
  return path.join(dir, 'entry.log')
}

function write(file: string, text: string, stream: LogLine['stream'] = 'stdout'): void {
  fs.appendFileSync(file, `${JSON.stringify({ ts: Date.now(), stream, text })}\n`)
}

describe('log relay', () => {
  it('backs off only quiet unwatched files, waking on a viewer or new lines', async () => {
    const file = await tempFile()
    let watched = false
    const seen: string[] = []
    vi.useFakeTimers()
    const relay = new LogRelay({
      isWatched: id => watched && id === 'keep',
      onLines: (_, lines) => seen.push(...lines.map(line => line.text)),
    })
    try {
      relay.follow('keep', file)
      vi.advanceTimersByTime(10000)
      write(file, 'quiet')
      vi.advanceTimersByTime(250)
      expect(seen).toEqual([])
      watched = true
      vi.advanceTimersByTime(250)
      expect(seen).toEqual(['quiet'])
      watched = false
      write(file, 'active')
      vi.advanceTimersByTime(250)
      expect(seen).toEqual(['quiet', 'active'])
      vi.advanceTimersByTime(10000)
      fs.renameSync(file, `${file}.1`)
      write(file, 'rotated')
      vi.advanceTimersByTime(2000)
      expect(seen).toEqual(['quiet', 'active', 'rotated'])
      vi.advanceTimersByTime(10000)
      write(file, 'crash', 'stderr')
      expect(relay.unfollow('keep').map(line => line.text)).toEqual(['crash'])
    }
    finally {
      relay.dispose()
      vi.useRealTimers()
    }
  })

  it('hands back the lines a file gained after the last poll', async () => {
    // A nanny can write its last lines and exit between two polls; those lines exist only in the file.
    const file = await tempFile()
    const seen: LogLine[] = []
    const relay = new LogRelay({ onLines: (_id, lines) => seen.push(...lines), intervalMs: 60_000 })
    cleanups.push(() => relay.dispose())

    relay.follow('keep', file)
    write(file, 'last words before the crash', 'stderr')

    const rest = relay.unfollow('keep')

    expect(rest.map(line => line.text)).toEqual(['last words before the crash'])
    expect(seen).toEqual([])
  })

  it('reads a live tail without waiting for an unfollow', async () => {
    const file = await tempFile()
    const seen: LogLine[] = []
    const relay = new LogRelay({ onLines: (_id, lines) => seen.push(...lines), intervalMs: 10 })
    cleanups.push(() => relay.dispose())

    relay.follow('keep', file)
    write(file, 'hello')

    const deadline = Date.now() + 5000
    while (seen.length === 0 && Date.now() < deadline)
      await new Promise(resolve => setTimeout(resolve, 10))

    expect(seen.map(line => line.text)).toEqual(['hello'])
    expect(relay.unfollow('keep')).toEqual([])
  })

  it('hands back all of a final burst larger than one poll reads', async () => {
    const file = await tempFile()
    const relay = new LogRelay({ onLines: () => {}, intervalMs: 60_000 })
    cleanups.push(() => relay.dispose())

    relay.follow('keep', file)
    const filler = 'x'.repeat(1000)
    const burst = Array.from({ length: 600 }, (_, index) => JSON.stringify({ ts: index, stream: 'stderr', text: `${index} ${filler}` })).join('\n')
    fs.appendFileSync(file, `${burst}\n`)
    write(file, 'the final line', 'stderr')

    const rest = relay.unfollow('keep')
    expect(rest).toHaveLength(601)
    expect(rest.at(-1)?.text).toBe('the final line')
  })
})
