import type { Fixture } from '../api/fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture, makeView } from '../api/fixture'

const fixtures: Fixture[] = []

async function fixture(): Promise<Fixture> {
  const created = await makeFixture({
    workspaces: [
      { id: 'default', label: 'Default', servers: [{ id: 'gateway', command: 'node' }, { id: 'files', command: 'node' }] },
      { id: 'staging', label: 'Staging', servers: [{ id: 'gateway', command: 'node' }, { id: 'worker', command: 'node' }] },
    ],
    views: [makeView('gateway'), makeView('files')],
  })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

/** The `servers` narrowing: a credential sees every server's state, and controls and reads the logs of what it was given. */
describe('a credential narrowed to named servers', () => {
  function grant(created: Fixture, servers: string[] | undefined, scopes: 'read' | 'lifecycle' = 'lifecycle'): { headers: Record<string, string>, accountId: string } {
    const id = `g-${String(servers?.join('-') ?? 'all')}-${Math.random().toString(36).slice(2, 7)}`
    const { secret } = created.globalSecrets.createAccount({ id, label: id, scopes: scopes === 'read' ? ['read'] : ['read', 'lifecycle'], ...(servers === undefined ? {} : { servers }) })
    return { headers: { authorization: `Bearer ${id}:${secret}` }, accountId: id }
  }

  it('restarts the server it names, and is refused every other one', async () => {
    const created = await fixture()
    const { headers } = grant(created, ['gateway'])

    expect((await created.app.request('/api/servers/gateway/restart', { method: 'POST', headers })).status).toBe(200)
    expect((await created.app.request('/api/servers/%67ateway/restart', { method: 'POST', headers })).status).toBe(200)
    for (const path of ['/api/servers/files/restart', '/api/servers/files/stop', '/api/servers/files/start']) {
      const refused = await created.app.request(path, { method: 'POST', headers })
      expect(refused.status, path).toBe(403)
      expect(await refused.json(), path).toMatchObject({ code: 'TOKEN_SCOPE', detail: { servers: ['gateway'], id: 'files' } })
    }
  })

  it('is refused in a workspace it may not use, even for a server id it names', async () => {
    const created = await fixture()
    const { headers, accountId } = grant(created, ['gateway'])
    created.globalSecrets.updateAccount(accountId, { workspaces: ['default'] })

    expect((await created.app.request('/api/servers/gateway/restart?workspace=default', { method: 'POST', headers })).status).toBe(200)
    const other = await created.app.request('/api/servers/gateway/restart?workspace=staging', { method: 'POST', headers })
    expect(other.status).toBe(403)
    expect(await other.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
  })

  it('keeps reading every server, so it can still diagnose what it may not touch', async () => {
    const created = await fixture()
    const { headers } = grant(created, ['gateway'])
    expect((await created.app.request('/api/servers', { headers })).status).toBe(200)
    expect((await created.app.request('/api/servers/files', { headers })).status).toBe(200)
    // Freeing a port remains a separate lifecycle capability.
    expect((await created.app.request('/api/servers/files/free-port', { method: 'POST', headers })).status).toBe(200)
  })

  it('reads the logs and usage of the servers it names, and of no other server or job', async () => {
    const created = await fixture()
    const { headers } = grant(created, ['gateway'], 'read')
    const status = async (path: string, method = 'GET'): Promise<number> => {
      const response = await created.app.request(path, { method, headers })
      await response.body?.cancel()
      return response.status
    }
    for (const path of ['/api/logs/ID', '/api/servers/ID/logs', '/api/servers/ID/stream', '/api/servers/ID/usage']) {
      expect(await status(path.replace('ID', 'gateway')), path).toBe(200)
      expect(await status(path.replace('ID', 'files')), path).toBe(403)
    }
    expect(await status('/api/logs/files/download')).toBe(403)
    expect(await status('/api/jobs/nightly/log')).toBe(403)
    expect(await status('/api/jobs/nightly/runs/r1')).toBe(403)

    const listed = await (await created.app.request('/api/logs', { headers })).json() as { servers: Array<{ serverId: string }> }
    expect(listed.servers.map(server => server.serverId)).toEqual(['gateway'])
  })

  it('searches and streams only the logs of the servers it names', async () => {
    const created = await fixture()
    const { logFiles } = created.workspaces.get('default')!.runtime
    for (const id of ['gateway', 'files'])
      logFiles.append(id, { ts: Date.now(), stream: 'stdout', text: `token of ${id}` })
    const { headers } = grant(created, ['gateway'], 'read')
    const found = await (await created.app.request('/api/log-search?search=token', { headers })).json() as { lines: Array<{ id: string }> }
    expect(found.lines.map(line => line.id)).toEqual(['gateway'])

    const reader = (await created.app.request('/api/events', { headers })).body!.getReader()
    const line = (id: string) => ({ type: 'log' as const, ts: Date.now(), workspaceId: 'default', serverId: id, lines: [{ ts: Date.now(), stream: 'stdout' as const, text: `live from ${id}` }] })
    let text = new TextDecoder().decode((await reader.read()).value)
    created.hub.publish(line('files'))
    created.hub.publish(line('gateway'))
    while (!text.includes('live from gateway'))
      text += new TextDecoder().decode((await reader.read()).value)
    await reader.cancel()
    expect(text).not.toContain('live from files')
  })

  it('names none when the grant is empty, and every one when it is absent', async () => {
    const created = await fixture()
    const none = grant(created, [])
    const refused = await created.app.request('/api/servers/gateway/restart', { method: 'POST', headers: none.headers })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'TOKEN_SCOPE', detail: { servers: [] } })

    const every = grant(created, undefined)
    expect((await created.app.request('/api/servers/files/restart', { method: 'POST', headers: every.headers })).status).toBe(200)
  })

  it('cannot start or stop a whole workspace, which its grant never covered', async () => {
    const created = await fixture()
    const { headers } = grant(created, ['gateway'])
    for (const path of ['/api/servers/start-all', '/api/servers/stop-all']) {
      const refused = await created.app.request(path, { method: 'POST', headers })
      expect(refused.status, path).toBe(403)
      expect(await refused.json(), path).toMatchObject({ code: 'TOKEN_SCOPE' })
    }
    // A credential with no narrowing still may.
    expect((await created.app.request('/api/servers/start-all', { method: 'POST', headers: grant(created, undefined).headers })).status).toBe(200)
  })

  it('authorizes an MCP start before freeing its port, even with an omitted workspace', async () => {
    const created = await fixture()
    const free = vi.spyOn(created.supervisor, 'freePort')
    const start = vi.spyOn(created.supervisor, 'start')
    const invoke = async (id: string, headers: Record<string, string>) => (await created.app.request('/api/mcp', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_server', arguments: { id, freePort: true } } }),
    })).json()
    const { headers } = grant(created, ['gateway'])
    expect(await invoke('files', headers)).toMatchObject({ result: { isError: true } })
    expect(await invoke('gateway', grant(created, ['gateway'], 'read').headers)).toMatchObject({ result: { isError: true } })
    const other = grant(created, ['gateway'])
    created.globalSecrets.updateAccount(other.accountId, { workspaces: ['staging'] })
    expect(await invoke('gateway', other.headers)).toMatchObject({ result: { isError: true } })
    expect(free).not.toHaveBeenCalled()
    expect(start).not.toHaveBeenCalled()
    expect(await invoke('gateway', headers)).toMatchObject({ result: { isError: false } })
    expect(free).toHaveBeenCalledBefore(start)
    free.mockResolvedValueOnce({ ok: false, port: null, terminated: [], forced: [], skipped: [], free: false })
    expect(await invoke('gateway', headers)).toMatchObject({ result: { isError: true } })
    expect(start).toHaveBeenCalledTimes(1)
  })

  it('cannot deploy a server outside the grant, which would restart it', async () => {
    const created = await fixture()
    const { headers } = grant(created, ['gateway'])
    // `files` declares no deploy, so a refusal here is the grant's, not NO_DEPLOY's.
    const refused = await created.app.request('/api/servers/files/deploy', { method: 'POST', headers })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'TOKEN_SCOPE', detail: { id: 'files' }, message: expect.stringContaining('deploy') })
  })

  it('is told only about the workspaces it may use when an id is elsewhere', async () => {
    const created = await fixture()
    const { headers, accountId } = grant(created, ['gateway'])
    created.globalSecrets.updateAccount(accountId, { workspaces: ['default'] })
    // `worker` is declared only in staging, a workspace this credential may not use: naming it back
    // would hand it a map of workspaces it has no business knowing.
    const answer = await created.app.request('/api/servers/worker', { headers })
    expect(answer.status).toBe(404)
    const body = await answer.json() as { message: string }
    expect(body.message).toBe('unknown server "worker"')
    expect(body.message, 'a workspace it may not use is never named').not.toContain('staging')
  })
  it('still refuses a credential with no lifecycle scope, whatever names it was given', async () => {
    const created = await fixture()
    const { headers } = grant(created, ['gateway'], 'read')
    const refused = await created.app.request('/api/servers/gateway/restart', { method: 'POST', headers })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'TOKEN_SCOPE', detail: { needed: 'lifecycle' } })
  })
})

/** `logs` reads the output alone: it carries the URLs, tokens and customer data servers print. */
describe('the logs scope', () => {
  it('opens the log routes, and `read` opens them too, so a monitor that may watch still can', async () => {
    const created = await fixture()
    const mint = (scopes: 'read' | 'logs' | 'lifecycle' | 'config'): Record<string, string> => {
      const id = `l-${scopes}-${Math.random().toString(36).slice(2, 7)}`
      const { secret } = created.globalSecrets.createAccount({ id, label: id, scopes: [scopes] })
      return { authorization: `Bearer ${id}:${secret}` }
    }

    expect((await created.app.request('/api/servers/gateway/logs', { headers: mint('logs') })).status).toBe(200)
    expect((await created.app.request('/api/servers/gateway/logs', { headers: mint('read') })).status).toBe(200)
    expect((await created.app.request('/api/servers/gateway/logs', { headers: mint('lifecycle') })).status).toBe(200)
    expect((await created.app.request('/api/servers/gateway/logs', { headers: mint('config') })).status).toBe(200)

    // The converse: a log reader is not handed the panel's configuration or its lifecycle.
    const logsOnly = mint('logs')
    for (const path of ['/api/settings', '/api/servers/web']) {
      const refused = await created.app.request(path, { headers: logsOnly })
      expect(refused.status, path).toBe(403)
    }
  })
})
