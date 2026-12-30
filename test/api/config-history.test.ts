import type { ConfigChange, ConfigUndone } from '#src/shared/contracts'
import type { Fixture } from './fixture'
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

type Send = (method: string, url: string, body?: unknown) => Promise<Response>

/** One bearer credential's calls. */
function as(created: Fixture, id: string, scopes: string[], workspaces?: string[]): Send {
  const { secret } = created.globalSecrets.createAccount({ id, scopes: scopes as never, ...(workspaces === undefined ? {} : { workspaces }) })
  return async (method, url, body) => created.app.request(url, {
    method,
    headers: { 'content-type': 'application/json', 'authorization': `Bearer ${id}:${secret}` },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function panel(options: Parameters<typeof makeFixture>[0] = {}): Promise<{ created: Fixture, send: Send }> {
  const created = await makeFixture({ password: 'correct horse', ...options })
  fixtures.push(created)
  return { created, send: as(created, 'agent', ['config', 'proxy']) }
}

async function changes(send: Send, base = '/api/config-history'): Promise<ConfigChange[]> {
  const response = await send('GET', base)
  expect(response.status).toBe(200)
  return (await response.json() as { changes: ConfigChange[] }).changes
}

async function ok(response: Response): Promise<Response> {
  expect(response.status, await response.clone().text()).toBeLessThan(300)
  return response
}

async function undoLast(send: Send, base = '/api/config-history'): Promise<ConfigUndone> {
  const [last] = await changes(send, base)
  return await (await ok(await send('POST', `${base}/${last!.id}/undo`))).json() as ConfigUndone
}

const WEB = { id: 'web', command: 'node', port: 3000, secretEnv: ['KEY'] }

describe('a workspace\'s config history', () => {
  it('says who changed what, and undoes one change without the later ones', async () => {
    const { created, send } = await panel({ servers: [WEB] })
    const saved = await ok(await send('PATCH', '/api/servers/web', { port: 4000 }))
    const { changeId } = await saved.json() as { changeId: string }
    const repeated = await ok(await send('PATCH', '/api/servers/web', { port: 4000 }))
    expect(await repeated.json()).not.toHaveProperty('changeId')
    await ok(await send('PATCH', '/api/servers/web', { label: 'Web' }))
    const [label, port] = await changes(send)
    expect(changeId).toBe(port!.id)
    expect(port).toMatchObject({ file: 'servers', actor: 'agent', via: 'api', account: 'agent', changes: [{ path: 'servers.web.port', before: 3000, after: 4000 }], changedSince: [] })

    await ok(await send('POST', `/api/config-history/${changeId}/undo`))
    expect(created.store.raw.servers.servers).toEqual([{ ...WEB, label: 'Web' }])
    const after = await changes(send)
    expect(after[0]).toMatchObject({ undoes: port!.id, account: 'agent' })
    expect(after.map(change => change.id).slice(1)).toEqual([label!.id, port!.id])
    expect(after[2]!.changedSince, 'it is taken back already').toEqual(['servers.web.port'])
    // The undo is a change like any other.
    await undoLast(send)
    expect(created.store.getServer('web')!.port).toBe(4000)
  })

  it('refuses when the same setting changed again, and changes nothing', async () => {
    const { created, send } = await panel({ servers: [WEB] })
    await ok(await send('PATCH', '/api/servers/web', { port: 4000, label: 'Web' }))
    await ok(await send('PATCH', '/api/servers/web', { port: 5000 }))
    const [, first] = await changes(send)
    const refused = await send('POST', `/api/config-history/${first!.id}/undo`)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'CHANGED_SINCE', detail: { paths: ['servers.web.port'] } })
    expect(created.store.getServer('web')).toMatchObject({ port: 5000, label: 'Web' })
    expect((await send('POST', '/api/config-history/nope/undo')).status).toBe(404)
  })

  it('removes an added server after stopping it, and brings a removed one back, naming its lost secrets', async () => {
    const { created, send } = await panel()
    const stopped: string[] = []
    const { stop } = created.supervisor
    created.supervisor.stop = async (id) => {
      stopped.push(id)
      return stop(id)
    }
    await ok(await send('POST', '/api/servers', WEB))
    expect((await undoLast(send)).warnings).toEqual([])
    expect(stopped).toEqual(['web'])
    expect(created.store.servers).toEqual([])
    expect((await undoLast(send)).warnings).toEqual(['set the secret values of web again: KEY'])
    expect(created.store.raw.servers.servers).toEqual([WEB])
  })

  it.each([
    ['', ['a', 'b', 'c']],
    [', also after a new order', ['b', 'a', 'c']],
  ])('keeps what someone else saves while a server is stopping%s', async (_name, order) => {
    const { created, send } = await panel({ servers: [{ id: 'a', command: 'node' }, { id: 'b', command: 'node' }] })
    // One hand edit: `b` relabelled and `c` added.
    const edited = order.map(id => ({ id, command: 'node', ...(id === 'b' ? { label: 'B' } : {}) }))
    const raw = { ...created.store.raw.servers, servers: edited }
    fs.writeFileSync(created.store.path, JSON.stringify(raw))
    created.store.reloadFromDisk()
    const { stop } = created.supervisor
    created.supervisor.stop = async (id) => {
      created.store.updateServer('b', { port: 5555 })
      return stop(id)
    }
    await undoLast(send)
    expect(created.store.servers.map(server => server.id)).toEqual(order.slice(0, 2))
    expect((created.store.raw.servers.servers as { id: string }[]).find(server => server.id === 'b')).toEqual({ id: 'b', command: 'node', port: 5555 })
  })

  it('reports paths changed during a reorder even when both values are masked', async () => {
    const a = { id: 'a', command: 'node', env: { API_KEY: 'old-private' } }
    const b = { id: 'b', command: 'node' }
    const { created, send } = await panel({ servers: [a, b] })
    const servers = [b, { ...a, env: { API_KEY: 'new-private' } }]
    fs.writeFileSync(created.store.path, JSON.stringify({ ...created.store.raw.servers, servers }))
    created.store.reloadFromDisk()
    const [reordered] = await changes(send)
    expect(reordered?.affectedPaths).toEqual(['servers.a.env.API_KEY'])
    expect(JSON.stringify(reordered)).not.toContain('private')
  })

  it('says so when there is nothing it could take back', async () => {
    const { created, send } = await panel({ servers: [{ id: 'a', command: 'node' }, { id: 'b', command: 'node' }] })
    const { servers } = created.store.raw.servers as { servers: unknown[] }
    fs.writeFileSync(created.store.path, JSON.stringify({ ...created.store.raw.servers, servers: [...servers].reverse() }))
    created.store.reloadFromDisk()
    const [reordered] = await changes(send)
    const refused = await send('POST', `/api/config-history/${reordered!.id}/undo`)
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'NOTHING_TO_UNDO' })
  })

  it('names the part of a change it leaves', async () => {
    const { created, send } = await panel({ servers: [{ id: 'a', command: 'node' }, { id: 'b', command: 'node' }] })
    fs.writeFileSync(created.store.path, JSON.stringify({ ...created.store.raw.servers, servers: [{ id: 'b', command: 'deno' }, { id: 'a', command: 'node' }] }))
    created.store.reloadFromDisk()
    expect((await undoLast(send)).warnings).toEqual(['the order was not put back: servers'])
    expect(created.store.getServer('b')!.command).toBe('node')

    const { logs, ...settings } = created.store.raw.settings as { logs?: object }
    fs.writeFileSync(created.store.settingsPath, JSON.stringify({ ...settings, logs: { ...logs, keep: 7, futureKey: 1 } }))
    created.store.reloadFromDisk()
    expect((await undoLast(send)).warnings).toEqual(['left as it is, because it makes no difference to the panel: logs.futureKey'])
    expect(created.store.logs.keep).toBe(3)
  })

  it('works for a bearer client that sends an origin of its own', async () => {
    const { created } = await panel({ servers: [WEB] })
    const { secret } = created.globalSecrets.createAccount({ id: 'tool', scopes: ['config'] })
    const headers = { 'content-type': 'application/json', 'authorization': `Bearer tool:${secret}`, 'origin': 'https://elsewhere.example' }
    await ok(await created.app.request('/api/servers/web', { method: 'PATCH', headers, body: '{"port":4000}' }))
    const { changes: [last] } = await (await created.app.request('/api/config-history', { headers })).json() as { changes: ConfigChange[] }
    await ok(await created.app.request(`/api/config-history/${last!.id}/undo`, { method: 'POST', headers }))
    expect(created.store.getServer('web')!.port).toBe(3000)
  })

  it('undoes a job added, edited and removed', async () => {
    const { created, send } = await panel()
    const jobs = created.workspaces.get('default')!.runtime.jobs
    await ok(await send('POST', '/api/jobs', { id: 'nightly', command: 'node' }))
    const added = jobs.get('nightly')
    await ok(await send('PATCH', '/api/jobs/nightly', { schedule: '0 3 * * *', label: 'Night', env: { A: '1' }, timeoutSeconds: 5 }))
    await undoLast(send)
    expect(jobs.get('nightly')).toEqual(added)
    await ok(await send('DELETE', '/api/jobs/nightly'))
    await undoLast(send)
    expect(jobs.get('nightly')).toEqual(added)
  })

  it('undoes every group of the workspace settings, dynamic DNS included', async () => {
    const { created, send } = await panel()
    const before = structuredClone(created.store.config)
    await ok(await send('PATCH', '/api/settings/workspace', {
      defaults: { autostart: true, restart: { maxRetries: 9 }, health: { http: { path: '/up' } } },
      logs: { keep: 2 },
      notifications: { destinations: [{ id: 'hook', kind: 'webhook', url: 'https://example.com/hook' }] },
    }))
    await undoLast(send)
    expect(created.store.config).toEqual(before)

    await ok(await send('PUT', '/api/ddns', { ...before.ddns, accounts: [{ id: 'cf', provider: 'cloudflare', label: 'CF' }] }))
    expect(created.store.ddns.accounts).toHaveLength(1)
    await undoLast(send)
    expect(created.store.config).toEqual(before)
  })

  it('masks a secret-looking env value, before and after', async () => {
    const { send } = await panel({ servers: [WEB] })
    await ok(await send('PATCH', '/api/servers/web', { env: { API_TOKEN: 'hunter2', MODE: 'dev' }, args: ['--password', 'hunter2', 'postgres://me:hunter2@db/app'] }))
    await ok(await send('DELETE', '/api/servers/web'))
    const text = JSON.stringify(await changes(send))
    expect(text).toContain('dev')
    expect(text).not.toContain('hunter2')

    await ok(await send('PATCH', '/api/settings/workspace', { notifications: { destinations: [{ id: 'hook', kind: 'webhook', url: 'https://example.com/hunter2', headers: 'Authorization: Bearer hunter2' }] } }))
    await ok(await send('PATCH', '/api/settings/workspace', { notifications: { destinations: [] } }))
    const hooked = JSON.stringify(await changes(send))
    expect(hooked).toContain('https://example.com/')
    expect(hooked).not.toContain('hunter2')
  })

  it('is read with `config`, inside the account\'s workspaces', async () => {
    const { created } = await panel({ workspaces: [{ id: 'staging' }] })
    const reader = as(created, 'reader', ['read', 'lifecycle'])
    expect((await reader('GET', '/api/config-history')).status).toBe(403)
    const staging = as(created, 'staging', ['config'], ['staging'])
    expect((await staging('GET', '/api/config-history?workspace=staging')).status).toBe(200)
    expect((await staging('GET', '/api/config-history')).status).toBe(403)
    expect((await staging('GET', '/api/settings/history')).status).toBe(403)
  })
})

describe('the panel-wide history', () => {
  const HISTORY = '/api/settings/history'

  it('undoes host, backup and proxy changes', async () => {
    const { created, send } = await panel()
    const before = structuredClone(created.settings.config)
    await ok(await send('PATCH', '/api/settings', { host: { diskUsedPercent: 50 }, backups: { keep: 3, schedule: { intervalMs: 7_200_000 } } }))
    await undoLast(send, HISTORY)
    expect(created.settings.config).toEqual(before)

    // The two backup settings without a default: undoing has to clear them.
    await ok(await send('PATCH', '/api/settings', { backups: { schedule: { encrypt: false }, offsite: { command: 'true', args: ['{archive}'] } } }))
    expect((await undoLast(send, HISTORY)).warnings).toEqual([])
    expect(created.settings.config).toEqual(before)

    const route = (id: string) => ({ id, host: `${id}.lan`, target: 'external', url: 'http://10.0.0.5:80' })
    for (const ids of [['a'], ['a', 'b', 'c'], ['a', 'c']])
      await ok(await send('PATCH', '/api/proxy', { routes: ids.map(route) }))
    await undoLast(send, HISTORY)
    expect(created.proxy.config.routes.map(entry => entry.id), 'back in its place').toEqual(['a', 'b', 'c'])
  })

  it('refuses what the caller could not have changed directly', async () => {
    const { created, send } = await panel()
    await ok(await send('PATCH', '/api/proxy', { email: 'me@example.com' }))
    const [proxied] = await changes(send, HISTORY)
    const configOnly = as(created, 'config-only', ['config'])
    const refused = await configOnly('POST', `${HISTORY}/${proxied!.id}/undo`)
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
    expect(created.proxy.config.email).toBe('me@example.com')

    // Authentication was switched on: undoing that is switching it off, which a bearer credential may not.
    created.settings.updateControl({ auth: { enabled: false } })
    created.settings.updateControl({ auth: { enabled: true } })
    const [armed] = await changes(send, HISTORY)
    const kept = await send('POST', `${HISTORY}/${armed!.id}/undo`)
    expect(kept.status).toBe(403)
    expect(await kept.json()).toMatchObject({ code: 'SESSION_REQUIRED' })
    expect(created.settings.control.auth.enabled).toBe(true)
  })

  it('works on this machine without an account, and passes the panel\'s move on', async () => {
    const created = await makeFixture()
    fixtures.push(created)
    const send: Send = async (method, url, body) => created.app.request(url, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const before = created.settings.control.port
    created.settings.updateControl({ port: 6987 })
    // The fixture's listener stays on 3999, so going back to the stored port moves nothing; any other does.
    await undoLast(send, HISTORY)
    expect(created.settings.control.port).toBe(before)
    const undone = await undoLast(send, HISTORY)
    expect(undone.move).toMatchObject({ rebinding: true })
    expect(created.settings.control.port).toBe(6987)
  })
})
