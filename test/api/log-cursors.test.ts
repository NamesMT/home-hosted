import type { Fixture } from './fixture'
import { afterAll, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/**
 * Cursors are exclusive, so forward and backward polling never repeat a line; an unreachable cursor
 * is refused, because `lines: []` would claim nothing was logged.
 */

const fixtures: Fixture[] = []

async function withServer(): Promise<Fixture> {
  const created = await makeFixture({ servers: [{ id: 'web', command: 'node', autostart: true }] })
  fixtures.push(created)
  return created
}

afterAll(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

function seedLogs(created: Fixture, count: number): void {
  for (let index = 0; index < count; index++)
    created.logFiles.append('web', { ts: index, stream: index % 2 === 0 ? 'stdout' : 'stderr', text: `line-${index}` })
  // `append` is buffered, so flush before reading the file back.
  created.logFiles.flush()
}

interface History {
  lines: Array<{ ts: number, stream: string, text: string, cursor?: string }>
  searched: number | null
}

describe('log cursors', () => {
  it('returns the lines after ?since=, oldest first, so a client can page forward', async () => {
    const created = await withServer()
    seedLogs(created, 80)

    const body = await (await created.app.request('/api/logs/web?since=69')).json() as History
    expect(body.lines.map(line => line.ts)).toEqual([70, 71, 72, 73, 74, 75, 76, 77, 78, 79])
  })

  it('returns the lines before ?before=, newest last', async () => {
    const created = await withServer()
    seedLogs(created, 80)

    const body = await (await created.app.request('/api/logs/web?before=10')).json() as History
    expect(body.lines.map(line => line.ts)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
  })

  it('keeps the two cursors complementary, so a client sees no line twice', async () => {
    const created = await withServer()
    seedLogs(created, 60)

    const forward = await (await created.app.request('/api/logs/web?since=19&tail=5000')).json() as History
    const backward = await (await created.app.request('/api/logs/web?before=20&tail=5000')).json() as History
    const overlap = forward.lines.map(line => line.ts).filter(ts => backward.lines.some(line => line.ts === ts))
    expect(overlap).toEqual([])
    expect(backward.lines.map(line => line.ts)).not.toContain(20)
    expect(forward.lines.map(line => line.ts)).not.toContain(19)
  })

  it('pages forward with the last id it received, and reports running out honestly', async () => {
    const created = await withServer()
    seedLogs(created, 120)

    const first = await (await created.app.request('/api/logs/web?since=0&tail=50')).json() as History
    expect(first.lines).toHaveLength(50)
    expect(first.lines[0]!.ts).toBe(1)
    expect(first.lines.at(-1)!.ts).toBe(50)

    const next = await (await created.app.request(`/api/logs/web?since=${first.lines.at(-1)!.ts}&tail=50`)).json() as History
    expect(next.lines[0]!.ts).toBe(51)
    expect(next.lines.at(-1)!.ts).toBe(100)

    const last = await (await created.app.request(`/api/logs/web?since=${next.lines.at(-1)!.ts}&tail=50`)).json() as History
    expect(last.lines.map(line => line.ts)).toEqual([101, 102, 103, 104, 105, 106, 107, 108, 109, 110, 111, 112, 113, 114, 115, 116, 117, 118, 119])
  })

  it('applies a stream filter before the cursor, so a page is really that stream', async () => {
    const created = await withServer()
    seedLogs(created, 100)

    const body = await (await created.app.request('/api/logs/web?since=19&stream=stderr')).json() as History
    expect(body.lines.length).toBeGreaterThan(0)
    expect(body.lines.every(line => line.stream === 'stderr')).toBe(true)
    expect(body.lines.every(line => line.ts > 19)).toBe(true)
  })

  it('keeps the plain tail behaviour when neither cursor is named', async () => {
    const created = await withServer()
    seedLogs(created, 60)

    const body = await (await created.app.request('/api/logs/web?tail=50')).json() as History
    expect(body.lines).toHaveLength(50)
    expect(body.lines.at(-1)!.ts).toBe(59)
    expect(body.searched).toBeNull()
  })

  it('refuses a cursor older than the window it can read, rather than clamping', async () => {
    const created = await withServer()
    seedLogs(created, 6000)

    const response = await created.app.request('/api/logs/web?since=0')
    expect(response.status).toBe(400)
    const body = await response.json() as { code: string, message: string }
    expect(body.code).toBe('CURSOR_OUT_OF_RANGE')
    expect(body.message).toContain('download')
  })

  it('refuses a since that is not before the before of the same request', async () => {
    const created = await withServer()
    seedLogs(created, 60)

    const response = await created.app.request('/api/logs/web?since=40&before=20')
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('refuses a negative or fractional cursor at the boundary', async () => {
    const created = await withServer()
    seedLogs(created, 60)

    for (const value of ['-1', '1.5', 'abc', '1e3', ' ']) {
      const response = await created.app.request(`/api/logs/web?since=${encodeURIComponent(value)}`)
      expect(response.status, `since=${value}`).toBe(400)
      expect(await response.json(), `since=${value}`).toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it('keeps search, stream and cursor working together', async () => {
    const created = await withServer()
    seedLogs(created, 200)

    const body = await (await created.app.request('/api/logs/web?stream=stderr&search=line-1&since=99&tail=50')).json() as History
    expect(body.lines.every(line => line.stream === 'stderr')).toBe(true)
    expect(body.lines.every(line => line.text.includes('line-1'))).toBe(true)
    expect(body.lines.every(line => line.ts > 99)).toBe(true)
  })

  it('404s the cursors of a server the config does not know', async () => {
    const created = await withServer()
    expect((await created.app.request('/api/logs/ghost?since=0')).status).toBe(404)
    expect((await created.app.request('/api/logs/ghost?before=10')).status).toBe(404)
  })

  it('pages through lines that share a millisecond without skipping one', async () => {
    const created = await withServer()
    // 120 lines in three milliseconds: a page boundary falls inside one.
    for (let index = 0; index < 120; index++)
      created.logFiles.append('web', { ts: 1000 + Math.floor(index / 40), stream: 'stdout', text: `line-${index}` })
    created.logFiles.flush()

    const seen: string[] = []
    let cursor = '0'
    for (let guard = 0; guard < 5; guard++) {
      const page = await (await created.app.request(`/api/logs/web?after=${cursor}&tail=50`)).json() as History
      if (page.lines.length === 0)
        break
      seen.push(...page.lines.map(line => line.text))
      cursor = page.lines.at(-1)!.cursor!
    }
    expect(seen).toEqual(Array.from({ length: 120 }, (_, index) => `line-${index}`))
  })

  it('pages backward by cursor within a millisecond too', async () => {
    const created = await withServer()
    for (let index = 0; index < 60; index++)
      created.logFiles.append('web', { ts: 7, stream: 'stdout', text: `line-${index}` })
    created.logFiles.flush()

    const page = await (await created.app.request('/api/logs/web?before=7:55&tail=50')).json() as History
    expect(page.lines.map(line => line.text)).toEqual(Array.from({ length: 50 }, (_, index) => `line-${index + 5}`))
    expect(page.lines[0]!.cursor).toBe('7:5')
  })

  it('keeps `since` as the older name for `after`, and refuses both at once', async () => {
    const created = await withServer()
    seedLogs(created, 80)

    const viaSince = await (await created.app.request('/api/logs/web?since=69')).json() as History
    const viaAfter = await (await created.app.request('/api/logs/web?after=69')).json() as History
    expect(viaAfter.lines).toEqual(viaSince.lines)
    const both = await created.app.request('/api/logs/web?after=1&since=1')
    expect(both.status).toBe(400)
    expect(await both.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('judges a cursor against the unfiltered window, not the lines a search kept', async () => {
    const created = await withServer()
    for (let index = 0; index < 5100; index++)
      created.logFiles.append('web', { ts: index, stream: 'stdout', text: index >= 5050 ? `needle-${index}` : `hay-${index}` })
    created.logFiles.flush()

    // ts 200 is inside the 5000 lines read; only the search's first match (5050) is younger.
    const response = await created.app.request('/api/logs/web?since=200&search=needle')
    expect(response.status).toBe(200)
    const body = await response.json() as History
    expect(body.lines.map(line => line.ts)).toEqual(Array.from({ length: 50 }, (_, index) => 5050 + index))
  })
})
