import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UsageRecorder } from '#src/services/usage'
import { USAGE_BUCKET_MS } from '#src/shared/usage-history'

const HOUR = 3_600_000
const DAY = 24 * HOUR
/** A bucket boundary, so a test's offsets say which bucket they land in. */
const T0 = Date.UTC(2026, 0, 10, 12, 0)

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function fixture(start = T0): { dir: string, clock: { now: number }, make: () => UsageRecorder } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-usage-'))
  dirs.push(root)
  const dir = path.join(root, 'usage')
  const clock = { now: start }
  return { dir, clock, make: () => new UsageRecorder(dir, () => clock.now) }
}

const sample = (cpuPercent: number | null, rssBytes: number | null = 100) => ({ cpuPercent, rssBytes })

function files(dir: string): string[] {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []
}

function lines(dir: string): Array<Record<string, any>> {
  return files(dir).filter(name => name.endsWith('.jsonl')).flatMap(name => fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line)))
}

describe('what a panel that is gone could not tell', () => {
  it('loses no more than a minute when it is killed', async () => {
    const { dir, clock, make } = fixture()
    const usage = make()
    usage.record('web', sample(10, 100), T0)
    usage.tick(T0 + 1000)
    clock.now = T0 + 90_000
    usage.record('web', sample(30, 200))
    usage.tick()

    clock.now = T0 + 120_000
    const next = make()
    expect((await next.history('web', 1)).points).toEqual([{ at: T0, cpuAvg: 20, cpuMax: 30, rssMax: 200 }])
    expect(files(dir), 'taken over once').not.toContain('open.json')
  })

  it('drops the history of a server removed meanwhile, and keeps the others', async () => {
    const { dir, make } = fixture()
    const usage = make()
    usage.record('web', sample(10), T0)
    usage.record('gone', sample(20), T0)
    usage.dispose()

    const next = make()
    next.keepOnly(new Set(['web']))
    expect(lines(dir).map(line => Object.keys(line.servers))).toEqual([['web']])
    expect((await next.history('web', 1)).points).toHaveLength(1)
  })
})

describe('bucket folding', () => {
  it('keeps the average and peak CPU and the peak memory of each 5-minute bucket', async () => {
    const { clock, make } = fixture()
    const usage = make()
    usage.record('web', sample(10, 100), T0)
    usage.record('web', sample(30, 300), T0 + 60_000)
    usage.record('web', sample(20, 200), T0 + 120_000)
    usage.record('web', sample(1, 50), T0 + USAGE_BUCKET_MS)
    clock.now = T0 + 2 * USAGE_BUCKET_MS

    expect((await usage.history('web', 1)).points).toEqual([
      { at: T0, cpuAvg: 20, cpuMax: 30, rssMax: 300 },
      { at: T0 + USAGE_BUCKET_MS, cpuAvg: 1, cpuMax: 1, rssMax: 50 },
    ])
  })

  it('writes one line per closed bucket, holding every server, and none for an open one', () => {
    const { dir, make } = fixture()
    const usage = make()
    usage.record('web', sample(10), T0)
    usage.record('api', sample(20), T0 + 1)
    usage.tick(T0 + USAGE_BUCKET_MS - 1)
    expect(lines(dir)).toEqual([])

    usage.tick(T0 + USAGE_BUCKET_MS)
    expect(lines(dir)).toEqual([{ at: T0, servers: { web: { cpu: 10, n: 1, max: 10, rss: 100 }, api: { cpu: 20, n: 1, max: 20, rss: 100 } } }])
    expect(files(dir)).toEqual(['2026-01-10.jsonl'])
  })

  it('leaves what was not measured absent, never zero', async () => {
    const { clock, make } = fixture()
    const usage = make()
    // The first sample of a process has no CPU figure yet.
    usage.record('web', sample(null, 100), T0)
    // A server with nothing measured has no entry at all, and no bucket of its own.
    usage.record('idle', sample(null, null), T0 + 1)
    // A bucket nobody reported in: no point between these two.
    usage.record('web', sample(0, 100), T0 + 2 * USAGE_BUCKET_MS)
    clock.now = T0 + 3 * USAGE_BUCKET_MS
    usage.tick()

    expect((await usage.history('web', 1)).points).toEqual([
      { at: T0, rssMax: 100 },
      { at: T0 + 2 * USAGE_BUCKET_MS, cpuAvg: 0, cpuMax: 0, rssMax: 100 },
    ])
    expect((await usage.history('idle', 1)).points).toEqual([])
    expect((await usage.history('never', 1)).points).toEqual([])
  })

  it('answers the bucket still open, so what happened just before a crash is visible', async () => {
    const { clock, make } = fixture()
    const usage = make()
    usage.record('web', sample(99, 500), T0 + 1000)
    clock.now = T0 + 2000
    expect((await usage.history('web', 1)).points).toEqual([{ at: T0, cpuAvg: 99, cpuMax: 99, rssMax: 500 }])
  })
})

describe('restarts and damage', () => {
  it('merges the two lines of a bucket a restart split, weighted by their samples', async () => {
    const { dir, clock, make } = fixture()
    const before = make()
    before.record('web', sample(10, 400), T0)
    before.record('web', sample(10, 100), T0 + 1)
    before.record('web', sample(10, 100), T0 + 2)
    before.dispose()
    expect(lines(dir), 'a clean shutdown writes the open bucket').toHaveLength(1)

    const after = make()
    after.record('web', sample(50, 200), T0 + 60_000)
    clock.now = T0 + USAGE_BUCKET_MS
    after.tick()

    expect(lines(dir)).toHaveLength(2)
    expect((await after.history('web', 1)).points).toEqual([{ at: T0, cpuAvg: 20, cpuMax: 50, rssMax: 400 }])
  })

  it('skips a garbled line, and a line half written by a killed run does not swallow the next', async () => {
    const { dir, clock, make } = fixture()
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, '2026-01-10.jsonl'), [
      'not json "web"',
      JSON.stringify({ at: 'soon', servers: { web: { cpu: 1, n: 1, max: 1 } } }),
      JSON.stringify({ at: T0, servers: { web: 'oops' } }),
      JSON.stringify({ at: T0, servers: { web: { cpu: 4, n: 2, max: 6, rss: 'much' } } }),
      `{"at":${T0 + USAGE_BUCKET_MS},"servers":{"web":{"cpu":9`,
    ].join('\n'))

    const usage = make()
    usage.record('web', sample(2), T0 + 2 * USAGE_BUCKET_MS)
    clock.now = T0 + 3 * USAGE_BUCKET_MS
    usage.tick()

    expect((await usage.history('web', 1)).points).toEqual([
      { at: T0, cpuAvg: 4, cpuMax: 6 },
      { at: T0 + 2 * USAGE_BUCKET_MS, cpuAvg: 2, cpuMax: 2, rssMax: 100 },
    ])
  })

  it('never throws when it cannot write, and goes on once it can', async () => {
    const { dir, clock, make } = fixture()
    const usage = make()
    // A file where the directory belongs: every write fails, as on a full or read-only disk.
    fs.writeFileSync(dir, 'in the way')
    usage.record('web', sample(10), T0)
    expect(() => usage.tick(T0 + USAGE_BUCKET_MS)).not.toThrow()
    expect(() => usage.forget('web')).not.toThrow()
    clock.now = T0 + USAGE_BUCKET_MS
    await expect(usage.history('web', 1)).resolves.toMatchObject({ points: [] })

    fs.rmSync(dir)
    usage.record('web', sample(5), T0 + USAGE_BUCKET_MS)
    usage.dispose()
    expect(lines(dir)).toHaveLength(1)
  })
})

describe('retention', () => {
  it('drops files older than 7 days at start and when a day rolls over', () => {
    const { dir, clock, make } = fixture()
    fs.mkdirSync(dir, { recursive: true })
    for (const name of ['2026-01-01.jsonl', '2026-01-02.jsonl', '2026-01-03.jsonl', '2026-01-04.jsonl', 'notes.txt'])
      fs.writeFileSync(path.join(dir, name), '')

    const usage = make()
    // Today is the 10th: the 3rd is seven days back and still inside the longest window.
    expect(files(dir)).toEqual(['2026-01-03.jsonl', '2026-01-04.jsonl', 'notes.txt'])

    usage.tick(T0 + 60_000)
    expect(files(dir)).toContain('2026-01-03.jsonl')
    clock.now = T0 + DAY
    usage.tick()
    expect(files(dir)).toEqual(['2026-01-04.jsonl', 'notes.txt'])
  })

  it('reads back across day files within the window only', async () => {
    const { clock, make } = fixture()
    const usage = make()
    for (const days of [6, 2, 0]) {
      usage.record('web', sample(days), T0 - days * DAY)
      usage.tick(T0 - days * DAY + USAGE_BUCKET_MS)
    }
    clock.now = T0 + USAGE_BUCKET_MS

    expect((await usage.history('web', 1)).points.map(point => point.cpuAvg)).toEqual([0])
    expect((await usage.history('web', 72)).points.map(point => point.cpuAvg)).toEqual([2, 0])
    expect((await usage.history('web', 168)).points.map(point => point.cpuAvg)).toEqual([6, 2, 0])
  })
})

describe('a removed server', () => {
  it('leaves a re-added id nothing from before, written or still open, and rewrites nothing', async () => {
    const { dir, clock, make } = fixture()
    const usage = make()
    usage.record('web', sample(10), T0 - DAY)
    usage.tick(T0 - DAY + USAGE_BUCKET_MS)
    usage.record('web', sample(20), T0)
    usage.record('api', sample(30), T0)
    const written = fs.readFileSync(path.join(dir, '2026-01-09.jsonl'), 'utf8')

    clock.now = T0 + 1000
    usage.forget('web')
    usage.record('web', sample(40), T0 + 2000)
    clock.now = T0 + 3000

    expect((await usage.history('web', 48)).points).toEqual([{ at: T0, cpuAvg: 40, cpuMax: 40, rssMax: 100 }])
    expect((await usage.history('api', 48)).points).toHaveLength(1)
    expect(fs.readFileSync(path.join(dir, '2026-01-09.jsonl'), 'utf8')).toBe(written)

    // Still true for a panel that starts later.
    usage.dispose()
    expect((await make().history('web', 48)).points).toEqual([{ at: T0, cpuAvg: 40, cpuMax: 40, rssMax: 100 }])
  })

  it('creates no directory when nothing was ever recorded', () => {
    const { dir, make } = fixture()
    make().forget('web')
    expect(fs.existsSync(dir)).toBe(false)
  })
})

describe('a long window', () => {
  it('merges neighbouring buckets to about 400 points: peaks stay peaks, averages are weighted', async () => {
    const { clock, make } = fixture(T0)
    const usage = make()
    const buckets = 7 * 24 * 12
    for (let index = buckets; index > 0; index -= 1) {
      const at = T0 - index * USAGE_BUCKET_MS
      usage.record('web', sample(10, 100), at)
      // One spike, among several samples of its bucket.
      if (index === 100) {
        for (let extra = 0; extra < 2; extra += 1) usage.record('web', sample(10, 100), at + 1000)
        usage.record('web', sample(90, 900), at + 2000)
      }
    }
    usage.tick(T0)
    clock.now = T0

    const week = await usage.history('web', 168)
    expect(week.bucketMs).toBe(6 * USAGE_BUCKET_MS)
    expect(week.points.length).toBeGreaterThan(300)
    expect(week.points.length).toBeLessThanOrEqual(400)
    const spike = week.points.find(point => point.cpuMax === 90)!
    expect(spike.rssMax).toBe(900)
    // 6 buckets, one holding 4 samples of which one is 90: 9 samples in all, 8 of them 10.
    expect(spike.cpuAvg).toBeCloseTo((8 * 10 + 90) / 9, 2)

    const day = await usage.history('web', 24)
    expect(day.bucketMs).toBe(USAGE_BUCKET_MS)
    expect(day.points).toHaveLength(288)
  }, 30_000)
})
