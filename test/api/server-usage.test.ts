import type { ServerUsage } from '#src/shared/contracts'
import type { Fixture } from './fixture'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { UsageRecorder } from '#src/services/usage'
import { makeFixture } from './fixture'

const NOW = Date.UTC(2026, 0, 10, 12, 0)
const HOUR = 3_600_000

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

/** Two workspaces that both declare `web`, each with its recorder on the same stopped clock. */
async function fixture(): Promise<Fixture> {
  const created = await makeFixture({
    password: 'admin-secret-123',
    servers: [{ id: 'web', command: 'node' }, { id: 'api', command: 'node' }],
    workspaces: [{ id: 'staging', servers: [{ id: 'web', command: 'node' }] }],
  })
  fixtures.push(created)
  for (const [id, { runtime }] of created.workspaces)
    runtime.usage = new UsageRecorder(path.join(created.dir, '.hh', id, '.state', 'usage'), () => NOW)
  return created
}

function credential(created: Fixture, id: string, scopes: Array<'read' | 'proxy'>, workspaces?: string[]): Record<string, string> {
  const { secret } = created.globalSecrets.createAccount({ id, label: id, scopes, ...(workspaces === undefined ? {} : { workspaces }) })
  return { authorization: `Bearer ${id}:${secret}` }
}

async function ask(created: Fixture, query: string, headers: Record<string, string>, id = 'web'): Promise<{ status: number, body: ServerUsage & { code?: string } }> {
  const response = await created.app.request(`/api/servers/${id}/usage${query}`, { headers })
  return { status: response.status, body: await response.json() as ServerUsage & { code?: string } }
}

describe('gET /api/servers/:id/usage', () => {
  it('answers this server\'s points and the runs that began or ended in the window', async () => {
    const created = await fixture()
    const { usage, history } = created.workspaces.get('default')!.runtime
    usage.record('web', { cpuPercent: 12, rssBytes: 1000 }, NOW - 2 * HOUR)
    usage.record('api', { cpuPercent: 99, rssBytes: 9999 }, NOW - 2 * HOUR)
    usage.record('web', { cpuPercent: 4, rssBytes: 3000 }, NOW - 30 * HOUR)
    history.record('web', { type: 'crash', detail: 'outside the window' }, NOW - 25 * HOUR)
    history.record('web', { type: 'start', detail: 'node secret-argument' }, NOW - 2 * HOUR)
    history.record('web', { type: 'unhealthy', detail: 'not a run' }, NOW - HOUR)
    history.record('api', { type: 'crash', detail: 'another server' }, NOW - HOUR)
    history.record('web', { type: 'exit', detail: 'code 1' }, NOW - HOUR)
    for (const type of ['crash', 'forced-restart', 'deploy'] as const)
      history.record('web', { type, detail: '' }, NOW - 1000)

    const { status, body } = await ask(created, '', credential(created, 'reader', ['read']))

    expect(status).toBe(200)
    expect(body).toMatchObject({ bucketMs: 300_000, from: NOW - 24 * HOUR, to: NOW })
    expect(body.points).toEqual([{ at: NOW - 2 * HOUR, cpuAvg: 12, cpuMax: 12, rssMax: 1000 }])
    // Type and time only: a start's detail is its command line.
    expect(body.events).toEqual([
      { ts: NOW - 2 * HOUR, type: 'start' },
      { ts: NOW - HOUR, type: 'exit' },
      { ts: NOW - 1000, type: 'crash' },
      { ts: NOW - 1000, type: 'forced-restart' },
      { ts: NOW - 1000, type: 'deploy' },
    ])
  })

  it('takes 1 to 168 hours and refuses anything else, unknown keys included', async () => {
    const created = await fixture()
    const headers = credential(created, 'reader', ['read'])
    created.workspaces.get('default')!.runtime.usage.record('web', { cpuPercent: 1, rssBytes: 1 }, NOW - 100 * HOUR)

    expect((await ask(created, '?hours=1', headers)).body.points).toEqual([])
    const week = await ask(created, '?hours=168', headers)
    expect(week.body.points).toHaveLength(1)
    expect(week.body.bucketMs).toBe(6 * 300_000)
    for (const query of ['?hours=0', '?hours=169', '?hours=1.5', '?hours=', '?hour=2']) {
      const refused = await ask(created, query, headers)
      expect([query, refused.status, refused.body.code]).toEqual([query, 400, 'INVALID_INPUT'])
    }
  })

  it('answers 404 for a server the workspace does not declare', async () => {
    const created = await fixture()
    const refused = await ask(created, '', credential(created, 'reader', ['read']), 'nope')
    expect([refused.status, refused.body.code]).toEqual([404, 'UNKNOWN_SERVER'])
  })

  it('reads within the named workspace, and needs `read` there', async () => {
    const created = await fixture()
    created.workspaces.get('default')!.runtime.usage.record('web', { cpuPercent: 1, rssBytes: 1 }, NOW - 1000)
    created.workspaces.get('staging')!.runtime.usage.record('web', { cpuPercent: 2, rssBytes: 2 }, NOW - 1000)
    const limited = credential(created, 'limited', ['read'], ['staging'])

    expect((await ask(created, '?workspace=staging', limited)).body.points[0]!.cpuAvg).toBe(2)
    expect((await ask(created, '?workspace=default', limited)).status).toBe(403)
    // Naming none means the default workspace, which this account may not read.
    expect((await ask(created, '', limited)).status).toBe(403)
    expect((await ask(created, '?workspace=staging', credential(created, 'routes', ['proxy']))).status).toBe(403)
  })
})
