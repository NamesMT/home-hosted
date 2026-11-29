import type { LogLine, LogsConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { afterEach, describe, expect, it } from 'vitest'
import { LogFiles } from '#src/services/log-files'
import { logsSchema } from '#src/shared/contracts'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function makeLogs(overrides: Partial<LogsConfig> = {}) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-logs-'))
  dirs.push(dir)

  const parsed = logsSchema({ ...overrides })
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)

  const files = new LogFiles(path.join(dir, 'logs'), () => parsed)
  return { files, dir }
}

function line(text: string, stream: LogLine['stream'] = 'stdout'): LogLine {
  return { ts: 1700000000000, stream, text }
}

describe('log files', () => {
  it('appends and tails what was written', async () => {
    const { files } = await makeLogs()
    files.append('web', line('first'))
    files.append('web', line('second', 'stderr'))
    files.flush()

    const lines = (await files.readTail('web', 10))
    expect(lines.map(entry => entry.text)).toEqual(['first', 'second'])
    expect(lines[1]?.stream).toBe('stderr')
  })

  it('keeps servers in separate files', async () => {
    const { files } = await makeLogs()
    files.append('a', line('from a'))
    files.append('b', line('from b'))
    files.flush()

    expect((await files.readTail('a', 10)).map(entry => entry.text)).toEqual(['from a'])
    expect((await files.readTail('b', 10)).map(entry => entry.text)).toEqual(['from b'])
  })

  it('only returns the requested tail', async () => {
    const { files } = await makeLogs()
    for (let index = 0; index < 20; index++) files.append('web', line(`line ${index}`))
    files.flush()

    const lines = (await files.readTail('web', 5))
    expect(lines.map(entry => entry.text)).toEqual(['line 15', 'line 16', 'line 17', 'line 18', 'line 19'])
  })

  it('does not write anything when persistence is off', async () => {
    const { files } = await makeLogs({ persist: false })
    files.append('web', line('ignored'))
    files.flush()

    expect((await files.readTail('web', 10))).toEqual([])
    expect(files.info('web').enabled).toBe(false)
  })

  it('rotates once the file passes maxBytes and keeps the history readable', async () => {
    const { files } = await makeLogs({ maxBytes: 10000, keep: 2 })

    for (let index = 0; index < 200; index++) {
      files.append('web', line(`line ${index} ${'x'.repeat(80)}`))
    }
    files.flush()

    const info = files.info('web')
    expect(info.files.length).toBeGreaterThan(1)
    expect(info.files.some(file => file.name === 'web.log.1')).toBe(true)

    const lines = (await files.readTail('web', 10))
    expect(lines.map(entry => entry.text)).toContain(`line 199 ${'x'.repeat(80)}`)
    expect(lines.length).toBe(10)
  })

  it('reports the disk size and clears on demand', async () => {
    const { files } = await makeLogs()
    files.append('web', line('something'))
    files.flush()

    expect(files.info('web').sizeBytes).toBeGreaterThan(0)
    files.clear('web')
    expect(files.info('web').sizeBytes).toBe(0)
    expect((await files.readTail('web', 5))).toEqual([])
  })

  it('clears lines that are still pending, not only the bytes already on disk', async () => {
    const { files } = await makeLogs()
    files.append('web', line('LINE THE USER ASKED TO DELETE'))
    files.clear('web')
    files.flush()

    expect((await files.readTail('web', 5)), 'a cleared line must not come back on the next flush').toEqual([])
  })

  it('flushes pending lines on dispose', async () => {
    const { files, dir } = await makeLogs()
    files.append('web', line('written on dispose'))
    files.dispose()

    const written = await fs.promises.readFile(path.join(dir, 'logs', 'web.log'), 'utf8')
    expect(written).toContain('written on dispose')
  })
})

describe('a tail larger than one read chunk', () => {
  const jsonLine = (i: number): string =>
    JSON.stringify({ ts: 1_700_000_000_000 + i, stream: 'stdout', text: `line ${i} ${'x'.repeat(120)}` })

  it('returns every line asked for, oldest first, when the window must grow', async () => {
    const { files, dir } = await makeLogs()
    // ~890 KB, comfortably past the 256 KB window once.
    const total = 5000
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    await fs.promises.writeFile(
      path.join(dir, 'logs', 'web.log'),
      `${Array.from({ length: total }, (_, i) => jsonLine(i)).join('\n')}\n`,
    )

    const tail = (await files.readTail('web', total))
    expect(tail).toHaveLength(total)
    expect(tail[0]!.ts).toBe(1_700_000_000_000)
    expect(tail.at(-1)!.ts).toBe(1_700_000_000_000 + total - 1)
  })

  it('still honours a small tail exactly', async () => {
    const { files, dir } = await makeLogs()
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    await fs.promises.writeFile(
      path.join(dir, 'logs', 'web.log'),
      `${Array.from({ length: 1200 }, (_, i) => jsonLine(i)).join('\n')}\n`,
    )

    const tail = (await files.readTail('web', 3))
    expect(tail.map(line => line.ts)).toEqual([1_700_000_000_000 + 1197, 1_700_000_000_000 + 1198, 1_700_000_000_000 + 1199])
  })

  it('reaches a match that sits at the start of the search window', async () => {
    const { files, dir } = await makeLogs()
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    const marked = (i: number): string =>
      JSON.stringify({ ts: 1_700_000_000_000 + i, stream: 'stdout', text: i === 10 ? 'NEEDLE' : `line ${i} ${'x'.repeat(120)}` })
    await fs.promises.writeFile(
      path.join(dir, 'logs', 'web.log'),
      `${Array.from({ length: 5000 }, (_, i) => marked(i)).join('\n')}\n`,
    )

    const window = (await files.readTail('web', 5000))
    expect(window).toHaveLength(5000)
    expect(window.filter(line => line.text.includes('NEEDLE'))).toHaveLength(1)
  })

  it('pads a short current file from its rotation, in order', async () => {
    const { files, dir } = await makeLogs()
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    await fs.promises.writeFile(path.join(dir, 'logs', 'web.log'), `${jsonLine(100)}\n${jsonLine(101)}\n`)
    await fs.promises.writeFile(path.join(dir, 'logs', 'web.log.1'), `${jsonLine(98)}\n${jsonLine(99)}\n`)

    expect((await files.readTail('web', 4)).map(line => line.ts)).toEqual([98, 99, 100, 101].map(offset => 1_700_000_000_000 + offset))
  })
})

describe('the tail sizes the Logs page offers', () => {
  it('returns as many lines as the dropdown says, from a real-size log', async () => {
    const { files, dir } = await makeLogs()
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    const total = 3000
    const line = (i: number): string =>
      JSON.stringify({ ts: 1_700_000_000_000 + i, stream: 'stdout', text: `line ${i} ${'x'.repeat(180)}` })
    await fs.promises.writeFile(
      path.join(dir, 'logs', 'web.log'),
      `${Array.from({ length: total }, (_, i) => line(i)).join('\n')}\n`,
    )

    // ~730 KB of file, so any window smaller than the whole proves the reader grew to meet the request.
    for (const asked of [200, 500, 2000]) {
      expect((await files.readTail('web', asked)), `asked ${asked}`).toHaveLength(asked)
    }
    const all = (await files.readTail('web', 5000))
    expect(all).toHaveLength(total)
    expect(all[0]!.ts).toBe(1_700_000_000_000)
  })
})

describe('what `keep` actually bounds', () => {
  const jsonLine = (i: number, text = `line ${i}`): string =>
    JSON.stringify({ ts: 1_700_000_000_000 + i, stream: 'stdout', text: `${text} ${'x'.repeat(100)}` })

  async function writeRotations(dir: string, count: number, perFile = 10, text?: (i: number) => string): Promise<void> {
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    for (let file = 0; file <= count; file++) {
      const name = file === 0 ? 'web.log' : `web.log.${file}`
      const from = (count - file) * perFile
      await fs.promises.writeFile(
        path.join(dir, 'logs', name),
        `${Array.from({ length: perFile }, (_, n) => jsonLine(from + n, text?.(from + n))).join('\n')}\n`,
      )
    }
  }

  it('reads past `.1` into every rotation it kept', async () => {
    const { files, dir } = await makeLogs({ maxBytes: 10000, keep: 3 })
    await writeRotations(dir, 3)

    const tail = (await files.readTail('web', 40))
    expect(tail).toHaveLength(40)
    expect(tail[0]!.ts).toBe(1_700_000_000_000)
  })

  it('finds a match that sits in the oldest retained rotation', async () => {
    const { files, dir } = await makeLogs({ maxBytes: 10000, keep: 3 })
    await writeRotations(dir, 3, 10, i => (i === 0 ? 'NEEDLE the deploy failed' : `line ${i}`))

    const window = (await files.readTail('web', 5000))
    expect(window.filter(line => line.text.includes('NEEDLE')), 'a search must not report "nothing found" for a line on disk').toHaveLength(1)
  })

  it('reports the size of everything it lists, not only the newest file', async () => {
    const { files, dir } = await makeLogs({ maxBytes: 10000, keep: 2 })
    await writeRotations(dir, 2, 10)

    const info = files.info('web')
    expect(info.files).toHaveLength(3)
    const summed = info.files.reduce((total, file) => total + file.sizeBytes, 0)
    expect(info.sizeBytes, 'the "on disk" total must be the files it lists').toBe(summed)
  })

  it('drops the rotations a lowered `keep` no longer covers', async () => {
    const { dir } = await makeLogs({ maxBytes: 10000, keep: 5 })
    await writeRotations(dir, 5)
    const lowered = new LogFiles(path.join(dir, 'logs'), () => ({ persist: true, maxBytes: 10000, keep: 1 }))

    expect(lowered.info('web').files.map(file => file.name)).toEqual(['web.log', 'web.log.1'])
    // A rotation is what runs the prune, so write past maxBytes to trigger one.
    for (let index = 0; index < 200; index++) lowered.append('web', { ts: 1_700_000_000_000 + index, stream: 'stdout', text: `fresh ${index} ${'x'.repeat(100)}` })
    lowered.flush()

    const left = await fs.promises.readdir(path.join(dir, 'logs'))
    const rotations = left.filter(name => name.startsWith('web.log.')).sort()
    expect(rotations, `files left after lowering keep: ${left.join(', ')}`).toEqual(['web.log.1'])
  })

  it('prunes on demand, so lowering `keep` does not wait for the next rotation', async () => {
    const { dir } = await makeLogs({ maxBytes: 10000, keep: 5 })
    await writeRotations(dir, 5)
    const lowered = new LogFiles(path.join(dir, 'logs'), () => ({ persist: true, maxBytes: 10000, keep: 1 }))

    lowered.prune()

    const rotations = (await fs.promises.readdir(path.join(dir, 'logs')))
      .filter(name => name.startsWith('web.log.'))
      .sort()
    expect(rotations, 'a lowered ceiling must take effect when it is saved').toEqual(['web.log.1'])
    expect(lowered.info('web').files.map(file => file.name)).toEqual(['web.log', 'web.log.1'])
  })

  it('clears every rotation the id owns, including ones `keep` no longer names', async () => {
    const { files, dir } = await makeLogs({ maxBytes: 10000, keep: 1 })
    await writeRotations(dir, 5)

    files.clear('web')
    const left = await fs.promises.readdir(path.join(dir, 'logs')).catch(() => [] as string[])
    expect(left, 'a delete must not leave the files it did not think it had').toEqual([])
  })
})

describe('tail cost', () => {
  it('reads lines longer than a chunk, CRLF, multibyte text and a torn last line like a whole-file parse', async () => {
    const { files, dir } = await makeLogs()
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    const texts = ['first', `long ${'€'.repeat(200_000)}`, '', 'crlf', `mid ${'y'.repeat(256 * 1024 - 40)}`, 'é last']
    const body = texts.map((text, i) => (text === '' ? '' : JSON.stringify({ ts: i, stream: 'stdout', text })))
    const raw = `${body.map((entry, i) => (i === 3 ? `${entry}\r` : entry)).join('\n')}\n{"ts":9,"stream":"std`
    await fs.promises.writeFile(path.join(dir, 'logs', 'web.log'), raw)

    const expected = texts.filter(text => text !== '')
    expect((await files.readTail('web', 50)).map(line => line.text)).toEqual(expected)
    expect((await files.readTail('web', 3)).map(line => line.text)).toEqual(expected.slice(-3))
  })

  it('reads 5000 long lines of a 48 MB log quickly and without blocking', async () => {
    const { files, dir } = await makeLogs()
    await fs.promises.mkdir(path.join(dir, 'logs'), { recursive: true })
    const filler = 'x'.repeat(8 * 1024)
    const count = 6000
    const body = Array.from({ length: count }, (_, i) => JSON.stringify({ ts: i, stream: 'stdout', text: `${i} ${filler}` })).join('\n')
    await fs.promises.writeFile(path.join(dir, 'logs', 'web.log'), `${body}\n`)

    let longestGap = 0
    let last = performance.now()
    const ticker = setInterval(() => {
      const now = performance.now()
      longestGap = Math.max(longestGap, now - last)
      last = now
    }, 5)

    const started = performance.now()
    const lines = (await files.readTail('web', 5000))
    const elapsed = performance.now() - started
    clearInterval(ticker)

    expect(lines).toHaveLength(5000)
    expect(lines[0]!.ts).toBe(count - 5000)
    expect(lines.at(-1)!.ts).toBe(count - 1)
    expect(elapsed, `took ${Math.round(elapsed)} ms`).toBeLessThan(1500)
    expect(longestGap, `the event loop stalled for ${Math.round(longestGap)} ms`).toBeLessThan(250)
  }, 30_000)
})

describe('a file another writer rotates', () => {
  it('appends without rotating when told the rotation is not its own', async () => {
    const { files, dir } = await makeLogs({ persist: true, maxBytes: 10000, keep: 3 })
    for (let index = 0; index < 400; index++) {
      files.append('keep', line(`panel line ${index} ${'x'.repeat(40)}`, 'system'), { rotate: false })
      files.flush()
    }
    const names = fs.readdirSync(path.join(dir, 'logs'))
    expect(names, 'the nanny owns this file\'s rotation').toEqual(['keep.log'])
  })
})

describe('a line on disk that is not a log line', () => {
  it('is skipped by a tail rather than handed on unchecked', async () => {
    const { files, dir } = await makeLogs({ persist: true })
    fs.mkdirSync(path.join(dir, 'logs'), { recursive: true })
    fs.writeFileSync(path.join(dir, 'logs', 'web.log'), `{}\n${JSON.stringify(line('real'))}\n{"text":5}\n`)
    expect(await files.readTail('web', 10)).toEqual([line('real')])
  })
})
