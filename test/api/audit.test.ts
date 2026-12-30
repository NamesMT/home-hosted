import type { AuditEntry } from '#src/shared/contracts'
import type { Fixture } from './fixture'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture } from './fixture'

/** Who changed what, whichever way it came in: the audit log and the origin handed to the services. */
const PASSWORD = 'a-long-enough-password'
const fixtures: Fixture[] = []
afterEach(async () => {
  vi.restoreAllMocks()
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function fixture(): Promise<Fixture> {
  const created = await makeFixture({ password: PASSWORD, servers: [{ id: 'web', command: 'node' }] })
  fixtures.push(created)
  return created
}

function bearer(created: Fixture, id: string, scopes: string[], extra: Record<string, unknown> = {}): Record<string, string> {
  const { secret } = created.globalSecrets.createAccount({ id, scopes: scopes as never, ...extra })
  return { 'authorization': `Bearer ${id}:${secret}`, 'content-type': 'application/json' }
}

const local = { 'x-home-hosted-token': 'runtime-token', 'content-type': 'application/json' }
function text(created: Fixture): string {
  try {
    return fs.readFileSync(path.join(created.dir, '.hh', '.logs', 'audit.ndjson'), 'utf8')
  }
  catch {
    return ''
  }
}
const entries = (created: Fixture): AuditEntry[] => text(created).split('\n').filter(line => line.length > 0).map(line => JSON.parse(line) as AuditEntry)
function send(created: Fixture, method: string, url: string, headers: Record<string, string>, body?: unknown) {
  return created.app.request(url, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
}

describe('who asked', () => {
  it('an API call carries the account that was authenticated and the label it gave itself', async () => {
    const created = await fixture()
    const start = vi.spyOn(created.supervisor, 'start')
    const headers = bearer(created, 'agents', ['lifecycle'])
    await send(created, 'POST', '/api/servers/web/start', { ...headers, 'x-home-hosted-client': 'dsh' })
    const origin = { actor: 'agent', via: 'api', account: 'agents', client: 'dsh' }
    expect(start).toHaveBeenCalledWith('web', origin)
    expect(entries(created)).toMatchObject([{ ...origin, action: 'POST /api/servers/:id/start', id: 'web', outcome: 'ok', status: 200 }])
  })

  it('the CLI is a person until it names itself, on its own routes and on the ones it forwards', async () => {
    const created = await fixture()
    const stop = vi.spyOn(created.supervisor, 'stop')
    await send(created, 'POST', '/_hh/servers/web/stop', local)
    expect(stop).toHaveBeenLastCalledWith('web', { actor: 'user', via: 'cli' })
    await send(created, 'POST', '/_hh/api/servers/web/stop', { ...local, 'x-home-hosted-client': 'claude-code' })
    expect(stop).toHaveBeenLastCalledWith('web', { actor: 'agent', via: 'cli', client: 'claude-code' })
    // One entry each: the forwarded call is recorded where it lands, not twice.
    expect(entries(created).map(entry => [entry.action, entry.via, entry.client])).toEqual([
      ['POST /_hh/servers/:id/stop', 'cli', undefined],
      ['POST /api/servers/:id/stop', 'cli', 'claude-code'],
    ])
  })

  it('an MCP tool call is recorded as the change it made, with the client\'s own name', async () => {
    const created = await fixture()
    const start = vi.spyOn(created.supervisor, 'start')
    const headers = bearer(created, 'agents', ['lifecycle'])
    await send(created, 'POST', '/api/mcp', { ...headers, 'x-home-hosted-client': 'codex' }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_server', arguments: { id: 'web' } } })
    expect(start).toHaveBeenCalledWith('web', { actor: 'agent', via: 'mcp', account: 'agents', client: 'codex' })
    expect(entries(created)).toMatchObject([{ action: 'POST /api/servers/:id/start', via: 'mcp', account: 'agents', client: 'codex' }])
  })

  it('the bridge\'s stand-in for narrowed scopes is never reported as an account', async () => {
    const created = await fixture()
    await send(created, 'POST', '/_hh/mcp', { ...local, 'x-home-hosted-mcp-scope': 'lifecycle' }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_server', arguments: { id: 'web' } } })
    expect(entries(created)).toHaveLength(1)
    expect(entries(created)[0]).not.toHaveProperty('account')
  })

  it('a label cannot stand in for an account, or carry text into the log', async () => {
    const created = await fixture()
    await send(created, 'POST', '/api/servers/web/stop', { ...bearer(created, 'agents', ['lifecycle']), 'x-home-hosted-client': '{"account":"admin"}', 'x-home-hosted-account': 'admin' })
    expect(entries(created)[0]).toMatchObject({ account: 'agents' })
    expect(entries(created)[0]).not.toHaveProperty('client')
  })
})

describe('the audit log', () => {
  it.each(['/api/servers', '/_hh/servers'])('records the created server and resolved workspace on %s', async (route) => {
    const created = await fixture()
    const headers = route.startsWith('/_hh') ? local : bearer(created, 'agents', ['config'])
    const reply = await send(created, 'POST', route, headers, { id: 'worker', command: 'node' })
    expect(reply.status).toBe(201)
    expect(entries(created)).toMatchObject([{ action: `POST ${route}`, workspace: 'default', id: 'worker', outcome: 'ok' }])
  })

  it('names the fields an edit changed, never a value', async () => {
    const created = await fixture()
    await send(created, 'PATCH', '/api/servers/web', bearer(created, 'agents', ['config']), { env: { API_KEY: 'sk-very-secret' }, port: 6893 })
    expect(entries(created)).toMatchObject([{ action: 'PATCH /api/servers/:id', workspace: 'default', id: 'web', fields: ['env', 'port'], outcome: 'ok' }])
    expect(text(created)).not.toContain('sk-very-secret')
    expect(text(created)).not.toContain('API_KEY')
  })

  it('records what was refused, with the reason, but not a read or a stranger', async () => {
    const created = await fixture()
    const read = bearer(created, 'watcher', ['read'])
    await send(created, 'POST', '/api/servers/web/start', read)
    await send(created, 'GET', '/api/state', read)
    await send(created, 'POST', '/api/servers/web/start', { authorization: 'Bearer watcher:wrong' })
    await send(created, 'POST', '/_hh/servers/web/start', { 'x-home-hosted-token': 'wrong' })
    await send(created, 'POST', '/api/auth/login', { 'content-type': 'application/json' }, { id: 'default', secret: 'wrong' })
    expect(entries(created)).toMatchObject([{ account: 'watcher', outcome: 'refused', status: 403, code: 'TOKEN_SCOPE' }])
    expect(entries(created)).toHaveLength(1)
  })

  it('records a sign-in by account, without its secret', async () => {
    const created = await fixture()
    const response = await send(created, 'POST', '/api/auth/login', { 'content-type': 'application/json' }, { id: 'default', secret: PASSWORD })
    expect(response.status).toBe(200)
    expect(entries(created)).toMatchObject([{ actor: 'user', via: 'ui', account: 'default', action: 'POST /api/auth/login', outcome: 'ok' }])
    expect(text(created)).not.toContain(PASSWORD)
  })

  it('leaves a backup plan out: it changes nothing', async () => {
    const created = await fixture()
    expect((await send(created, 'POST', '/_hh/backups', local)).status).toBe(200)
    expect(entries(created)).toEqual([])
  })

  it('records a restore that wrote nothing as refused, though it answers 200', async () => {
    const created = await fixture()
    const junk = path.join(created.dir, 'junk.zip')
    fs.writeFileSync(junk, 'not a zip')
    const answer = await send(created, 'POST', `/_hh/backups/restore?confirm=true&from=${encodeURIComponent(junk)}`, local)
    expect(answer.status).toBe(200)
    expect(entries(created)).toMatchObject([{ action: 'POST /_hh/backups/restore', outcome: 'refused', status: 200 }])
  })

  it('records a restore that stopped part way as failed, since it wrote something', async () => {
    const created = await fixture()
    vi.spyOn(created.backups, 'restore').mockResolvedValue({ error: 'the disk is full', applied: ['Global settings'] } as never)
    await send(created, 'POST', '/_hh/backups/restore?confirm=true&from=/tmp/any.zip', local)
    expect(entries(created)).toMatchObject([{ action: 'POST /_hh/backups/restore', outcome: 'failed' }])
  })

  it('keeps every failure, which may have changed something', async () => {
    const created = await fixture()
    vi.spyOn(created.supervisor, 'start').mockRejectedValue(new Error('broken'))
    const headers = bearer(created, 'agents', ['lifecycle'])
    for (let call = 0; call < 25; call++)
      await send(created, 'POST', '/api/servers/web/start', headers)
    expect(entries(created).map(entry => entry.outcome)).toEqual(Array.from({ length: 25 }).fill('failed'))
  })

  it('keeps 20 refusals a minute per account, so one cannot push the changes out', async () => {
    const created = await fixture()
    const read = bearer(created, 'watcher', ['read'])
    for (let call = 0; call < 25; call++)
      await send(created, 'POST', '/api/servers/web/start', read)
    await send(created, 'POST', '/_hh/servers/web/start', local)
    const accounts = entries(created).map(entry => entry.account)
    expect(accounts.at(-1), 'a change is always kept').toBeUndefined()
    // Two minutes may have been touched.
    expect(accounts.filter(account => account === 'watcher').length).toBeGreaterThanOrEqual(20)
    expect(accounts.filter(account => account === 'watcher').length).toBeLessThan(25)
  })

  it('is read newest first, by an admin with no workspace limit only', async () => {
    const created = await fixture()
    await send(created, 'POST', '/_hh/servers/web/start', local)
    await send(created, 'POST', '/_hh/servers/web/stop', local)
    const answer = await send(created, 'GET', '/api/audit?limit=1', bearer(created, 'boss', ['admin']))
    expect(answer.status).toBe(200)
    expect(((await answer.json()) as { entries: AuditEntry[] }).entries.map(entry => entry.action)).toEqual(['POST /_hh/servers/:id/stop'])
    expect((await send(created, 'GET', '/api/audit', bearer(created, 'agents', ['read', 'logs', 'lifecycle', 'config']))).status).toBe(403)
    expect((await send(created, 'GET', '/api/audit', bearer(created, 'narrow', ['admin'], { workspaces: ['default'] }))).status).toBe(403)
  })

  it.skipIf(process.platform === 'win32')('is readable by its owner only', async () => {
    const created = await fixture()
    await send(created, 'POST', '/_hh/servers/web/start', local)
    expect(fs.statSync(path.join(created.dir, '.hh', '.logs', 'audit.ndjson')).mode & 0o777).toBe(0o600)
  })
})
