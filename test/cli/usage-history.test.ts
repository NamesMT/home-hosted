import type { Fixture } from '../api/fixture'
import { stripVTControlCharacters } from 'node:util'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { historyLines, sinceWindow, sparkline } from '#src/cli/usage'
import { makeFixture } from '../api/fixture'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { serveApp } from '../support/serve-app'

const { runCli, servers, writeRuntime } = await cliPanelFixture()

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

const HOUR = 3_600_000
const MINUTE = 60_000

describe('the text of a history', () => {
  const window = { from: 0, to: 6 * 300_000, bucketMs: 300_000 }
  const at = (index: number): number => index * 300_000

  it('draws one character per span, and a span with no reading as a gap', () => {
    const points = [{ at: at(0), cpuAvg: 0 }, { at: at(1), cpuAvg: 100 }, { at: at(4), cpuAvg: 50 }]
    expect(sparkline(points, window, point => point.cpuAvg)).toBe('▁█··▅·')
    expect(sparkline([], window, point => point.cpuAvg)).toBe('······')
  })

  it('takes a window the route can answer, and refuses the rest', () => {
    const now = Date.UTC(2026, 0, 10)
    expect(sinceWindow(undefined, now)).toEqual({ hours: 24, since: now - 24 * HOUR })
    expect(sinceWindow('30m', now)).toEqual({ hours: 1, since: now - 30 * MINUTE })
    expect(sinceWindow('7d', now)).toEqual({ hours: 168, since: now - 168 * HOUR })
    expect(sinceWindow('8d', now)).toMatchObject({ error: expect.stringContaining('7 days') })
    expect(sinceWindow('0m', now)).toMatchObject({ error: expect.stringContaining('in the past') })
    expect(sinceWindow('yesterday', now)).toMatchObject({ error: expect.stringContaining('--since takes') })
  })

  it('says so when there is nothing yet, and shows a crash that had no reading', () => {
    const empty = historyLines('web', { ...window, points: [], events: [] }).map(line => stripVTControlCharacters(line))
    expect(empty[1]).toContain('no history yet')

    const lines = historyLines('web', { ...window, points: [{ at: at(0), rssMax: 1024 * 1024 }], events: [{ ts: at(3) + 1000, type: 'crash' }] })
      .map(line => stripVTControlCharacters(line))
    expect(lines.some(line => line.startsWith('CPU ')), 'a CPU line was drawn from nothing').toBe(false)
    const rows = lines.filter(line => /^\d{4}-/.test(line))
    expect(rows).toHaveLength(2)
    expect(rows[0]).toContain('1.0 MB')
    expect(rows[1]).toMatch(/—\s+—\s+—\s+crash$/)
  })
})

describe('usage <id>', () => {
  async function panel(): Promise<Fixture> {
    const created = await makeFixture({ servers: [{ id: 'web', command: 'node' }], workspaces: [{ id: 'media', servers: [{ id: 'web', command: 'node' }] }] })
    fixtures.push(created)
    writeRuntime(await serveApp(created.app, servers))
    return created
  }

  it('prints the recorded history, and `--json` one document cut to `--since`', async () => {
    const { workspaces } = await panel()
    const { usage, history } = workspaces.get('default')!.runtime
    const now = Date.now()
    usage.record('web', { cpuPercent: 80, rssBytes: 200 * 1024 * 1024 }, now - 3 * HOUR)
    // Inside the hour the route is asked for, but before the half hour `--since` wants.
    usage.record('web', { cpuPercent: 20, rssBytes: 100 * 1024 * 1024 }, now - 45 * MINUTE)
    usage.record('web', { cpuPercent: 10, rssBytes: 100 * 1024 * 1024 }, now - 10 * MINUTE)
    history.record('web', { type: 'crash', detail: '' }, now - 3 * HOUR)
    history.record('web', { type: 'start', detail: '' }, now - 45 * MINUTE)

    const day = await runCli(['usage', 'web'])
    expect(day.status, day.stderr).toBe(0)
    expect(day.stdout).toContain('CPU ')
    expect(day.stdout).toContain('peak 80.0%')
    expect(day.stdout).toContain('peak 200.0 MB')
    expect(day.stdout).toContain('crash')

    const hour = await runCli(['usage', 'web', '--since', '30m', '--json'])
    expect(hour.status, hour.stderr).toBe(0)
    const document = JSON.parse(hour.stdout) as { id: string, points: unknown[], events: unknown[] }
    expect(document.id).toBe('web')
    expect(document.points).toHaveLength(1)
    expect(document.events).toEqual([])
  })

  it('says an older panel records none, rather than printing its route miss', async () => {
    const created = await makeFixture({ servers: [{ id: 'web', command: 'node' }] })
    fixtures.push(created)
    const older = new Hono()
      .get('/_hh/api/servers/:id/usage', c => c.json({ code: 'NOT_FOUND', message: 'no route for GET /api/servers/web/usage' }, 404))
      .route('/', created.app)
    writeRuntime(await serveApp(older, servers))

    const refused = await runCli(['usage', 'web'])
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('predates usage history')
  })

  it('reads the workspace named, and refuses what it cannot honour', async () => {
    const { workspaces } = await panel()
    workspaces.get('media')!.runtime.usage.record('web', { cpuPercent: 33, rssBytes: 1 }, Date.now())

    for (const args of [['usage', 'web', '-w', 'media'], ['usage', 'media/web']]) {
      const named = await runCli(args)
      expect(named.stdout, named.stderr).toContain('peak 33.0%')
    }
    expect((await runCli(['usage', 'web'])).stdout).toContain('no history yet')

    for (const [args, message] of [
      [['usage', '--since', '1h'], '--since needs a server id'],
      [['usage', '-w', 'media'], '--workspace needs a server id'],
      [['usage', 'web', '--since', '30d'], '7 days'],
      [['usage', 'nope'], 'nope'],
    ] as const) {
      const refused = await runCli([...args])
      expect(refused.status, args.join(' ')).toBe(1)
      expect(refused.stderr).toContain(message)
      expect(refused.stdout).toBe('')
    }
  })
})
