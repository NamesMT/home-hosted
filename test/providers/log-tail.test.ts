import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { LogTailer } from '#src/providers/log-tail'

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function tempFile(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-tail-'))
  cleanups.push(() => fs.promises.rm(dir, { recursive: true, force: true }))
  return path.join(dir, 'x.log')
}

/** A tailer holds its file open; Windows cannot remove the directory until it lets go. */
function track(tailer: LogTailer): LogTailer {
  cleanups.push(() => tailer.close())
  return tailer
}

function line(text: string, stream = 'stdout'): string {
  return `${JSON.stringify({ ts: 1, stream, text })}\n`
}

describe('logTailer', () => {
  it('returns only complete lines, and completes a half-written one on the next read', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))

    fs.writeFileSync(file, line('one'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['one'])

    // A writer caught mid-line: the bytes are consumed, but not emitted as a line.
    fs.appendFileSync(file, '{"ts":1,"stream":"stdout","text":"tw')
    expect(tailer.read()).toEqual([])

    fs.appendFileSync(file, 'o"}\n')
    expect(tailer.read().map(entry => entry.text)).toEqual(['two'])
  })

  it('follows a rotation into the new file without losing the old tail', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))

    fs.writeFileSync(file, line('before'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['before'])

    fs.renameSync(file, `${file}.1`)
    fs.writeFileSync(file, line('after'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['after'])
  })

  it('drains what the old file gained before it was rotated', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))

    fs.writeFileSync(file, line('before'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['before'])

    fs.appendFileSync(file, line('late in the old file'))
    fs.renameSync(file, `${file}.1`)
    fs.writeFileSync(file, line('after'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['late in the old file', 'after'])
  })

  it('drains an old-file backlog larger than one poll before switching', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))

    fs.writeFileSync(file, line('start'))
    tailer.read()

    // ~600 KB: more than two polls' budget, all written before the rotation.
    const backlog = Array.from({ length: 3000 }, (_, index) => line(`old-${index}-${'x'.repeat(180)}`))
    fs.appendFileSync(file, backlog.join(''))
    fs.renameSync(file, `${file}.1`)
    fs.writeFileSync(file, line('new-0'))

    const seen: string[] = []
    for (let poll = 0; poll < 10; poll++)
      seen.push(...tailer.read().map(entry => entry.text))

    expect(seen).toHaveLength(3001)
    expect(seen.slice(0, 2)).toEqual([`old-0-${'x'.repeat(180)}`, `old-1-${'x'.repeat(180)}`])
    expect(seen.at(-2)).toBe(`old-2999-${'x'.repeat(180)}`)
    expect(seen.at(-1)).toBe('new-0')
  })

  it('starts over when the file is truncated under it', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))

    fs.writeFileSync(file, line('gone-away'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['gone-away'])

    fs.writeFileSync(file, line('kept'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['kept'])
  })

  it('keeps a multibyte character that straddles the per-poll read budget', async () => {
    const file = await tempFile()
    const prefix = '{"ts":1,"stream":"stdout","text":"'
    // Put the cut (256 KiB) one byte into the first `€`.
    const filler = 'x'.repeat(256 * 1024 - Buffer.byteLength(prefix) - 1)
    const text = `${filler}€€€`
    fs.writeFileSync(file, `${prefix}${text}"}\n${line('after €')}`)

    const tailer = track(new LogTailer(file))
    const lines = [...tailer.read(), ...tailer.read()]
    expect(lines.map(entry => entry.text)).toEqual([text, 'after €'])
  })

  it('skips to the end, so hour-old output is not replayed as news', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, line('old'))

    const tailer = track(new LogTailer(file))
    tailer.skipToEnd()
    expect(tailer.read()).toEqual([])

    fs.appendFileSync(file, line('new'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['new'])
  })

  it('reads a backfill and moves past it in the same step, so nothing is replayed', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, line('one') + line('two') + line('three'))

    const tailer = track(new LogTailer(file))
    expect(tailer.readTailLines(2).map(entry => entry.text)).toEqual(['two', 'three'])
    expect(tailer.read()).toEqual([])

    fs.appendFileSync(file, line('four'))
    expect(tailer.read().map(entry => entry.text)).toEqual(['four'])
  })

  it('ignores a file that is not there yet, and a line that is not ours', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))
    expect(tailer.read()).toEqual([])

    fs.writeFileSync(file, `not json\n${line('fine', 'stderr')}`)
    const lines = tailer.read()
    expect(lines).toHaveLength(1)
    expect(lines[0]!.stream).toBe('stderr')
  })

  it('keeps every line asked for when a window starts on a line boundary', async () => {
    // Five 64 KiB lines: the 256 KiB window opens on the first byte of line 2, so no partial line is cut.
    const file = await tempFile()
    const tailer = track(new LogTailer(file))
    const exactLine = (marker: string, bytes: number): string => {
      const empty = `${JSON.stringify({ ts: 1, stream: 'stdout', text: marker })}\n`
      const pad = bytes - Buffer.byteLength(empty)
      return `${JSON.stringify({ ts: 1, stream: 'stdout', text: marker + 'x'.repeat(pad) })}\n`
    }
    const body = ['one', 'two', 'three', 'four', 'five'].map(marker => exactLine(marker, 65_536)).join('')
    expect(Buffer.byteLength(body)).toBe(5 * 65_536)
    fs.writeFileSync(file, body)

    const backfill = tailer.readTailLines(5)
    expect(backfill.map(entry => entry.text.trimEnd().replace(/x+$/, ''))).toEqual(['one', 'two', 'three', 'four', 'five'])
    expect(tailer.read()).toEqual([])
  })

  it('does not lose a real line to a blank leading fragment', async () => {
    // The window starts inside a whitespace-only line, so the fragment must be dropped before blanks are filtered.
    const file = await tempFile()
    const tailer = track(new LogTailer(file))
    fs.writeFileSync(file, `${' '.repeat(300_000)}\n${line('one')}${line('two')}`)

    const backfill = tailer.readTailLines(10)
    expect(backfill.map(entry => entry.text)).toEqual(['one', 'two'])
  })
})

describe('a backfill with long lines', () => {
  it('returns every line asked for, oldest first', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))
    const body = Array.from({ length: 2000 }, (_, i) =>
      `${JSON.stringify({ ts: 1_700_000_000_000 + i, stream: 'stdout', text: `long output ${i} ${'x'.repeat(1400)}` })}\n`).join('')
    fs.writeFileSync(file, body)

    const backfill = tailer.readTailLines(200)
    expect(backfill).toHaveLength(200)
    expect(backfill[0]!.ts).toBe(1_700_000_000_000 + 1800)
    expect(backfill.at(-1)!.ts).toBe(1_700_000_000_000 + 1999)
  })

  it('still returns everything a short log holds, without inventing lines', async () => {
    const file = await tempFile()
    const tailer = track(new LogTailer(file))
    fs.writeFileSync(file, `${JSON.stringify({ ts: 1, stream: 'stdout', text: 'only' })}\n`)

    expect(tailer.readTailLines(200)).toHaveLength(1)
  })
})

describe('log tailer read bound', () => {
  it('leaves a large backlog for later polls instead of draining it in one', async () => {
    const file = await tempFile()
    // 2 MB of well-formed lines: eight times MAX_BYTES_PER_READ (256 KB).
    const line = `${JSON.stringify({ stream: 'stdout', text: 'x'.repeat(120), ts: 1 })}\n`
    const total = 2 * 1024 * 1024
    const content = line.repeat(Math.ceil(total / line.length))
    await fs.promises.writeFile(file, content)

    const tailer = track(new LogTailer(file))
    const first = tailer.read()

    expect(first.length, 'a first read must return lines').toBeGreaterThan(0)
    const consumed = tailer.position
    expect(consumed, `one read consumed ${consumed} bytes`).toBeLessThanOrEqual(256 * 1024)

    const second = tailer.read()
    expect(second.length).toBeGreaterThan(0)
    expect(tailer.position).toBeGreaterThan(consumed)
  })
})
