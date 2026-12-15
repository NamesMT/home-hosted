import type { Fixture } from './fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture } from './fixture'

/**
 * `POST /api/mcp` and `POST /_hh/mcp` over the full app: a tool call re-enters `/api` as the caller,
 * so the API's own scopes and workspace limits decide, not the MCP layer.
 */
const fixtures: Fixture[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function fixture(): Promise<Fixture> {
  const created = await makeFixture({ password: 'a-long-enough-password', servers: [{ id: 'web', command: 'node' }], workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }] })
  fixtures.push(created)
  return created
}

function bearer(created: Fixture, scopes: string[], workspaces?: string[]): Record<string, string> {
  const id = `bot-${scopes.join('-')}-${workspaces?.join('-') ?? 'all'}`
  const { secret } = created.globalSecrets.createAccount({ id, label: id, scopes: scopes as never, ...(workspaces === undefined ? {} : { workspaces }) })
  return { 'authorization': `Bearer ${id}:${secret}`, 'content-type': 'application/json' }
}

async function rpc(created: Fixture, headers: Record<string, string>, method: string, params?: unknown, path = '/api/mcp'): Promise<{ status: number, body: any }> {
  const response = await created.app.request(path, { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }) })
  const text = await response.text()
  return { status: response.status, body: text.length === 0 ? null : JSON.parse(text) }
}

describe('the remote endpoint, POST /api/mcp', () => {
  it('refuses a caller without a credential, like any /api route', async () => {
    const created = await fixture()
    expect((await rpc(created, { 'content-type': 'application/json' }, 'tools/list')).status).toBe(401)
  })

  it('lists only the tools the credential\'s scopes allow, and runs them through the API', async () => {
    const created = await fixture()
    const read = bearer(created, ['read'])
    const tools = (await rpc(created, read, 'tools/list')).body.result.tools.map((tool: { name: string }) => tool.name)
    expect(tools).toContain('list_servers')
    expect(tools).not.toContain('start_server')

    const listed = await rpc(created, read, 'tools/call', { name: 'list_workspaces', arguments: {} })
    expect(listed.body.result.structuredContent.workspaces.map((workspace: { id: string }) => workspace.id).sort()).toEqual(['default', 'staging'])
  })

  it('starts a server with a lifecycle credential, through the supervisor', async () => {
    const created = await fixture()
    const start = vi.spyOn(created.supervisor, 'start')
    const answer = await rpc(created, bearer(created, ['lifecycle']), 'tools/call', { name: 'start_server', arguments: { id: 'web' } })
    expect(answer.body.result).toMatchObject({ isError: false })
    expect(start).toHaveBeenCalledWith('web', expect.anything())
  })

  it('lets the API refuse what a workspace limit forbids, even for a tool the scope offers', async () => {
    const created = await fixture()
    const limited = bearer(created, ['read'], ['staging'])
    const answer = await rpc(created, limited, 'tools/call', { name: 'list_servers', arguments: {} })
    expect(answer.body.result.isError).toBe(true)
    expect(answer.body.result.content[0].text).toContain('TOKEN_SCOPE')
    const own = await rpc(created, limited, 'tools/call', { name: 'list_servers', arguments: { workspace: 'staging' } })
    expect(own.body.result).toMatchObject({ isError: false, structuredContent: { servers: [] } })
  })

  it('accepts a notification with 202, rejects a header that disagrees with the body, and answers only POST', async () => {
    const created = await fixture()
    const headers = bearer(created, ['read'])
    const notification = await created.app.request('/api/mcp', { method: 'POST', headers, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) })
    expect(notification.status).toBe(202)
    expect(await notification.text()).toBe('')

    const mismatch = await rpc(created, { ...headers, 'mcp-method': 'tools/call' }, 'tools/list')
    expect(mismatch.status).toBe(400)
    expect(mismatch.body.error.code).toBe(-32020)

    const get = await created.app.request('/api/mcp', { headers })
    expect(get.status).toBe(405)
    expect(get.headers.get('allow')).toBe('POST')
    expect(await get.json()).toMatchObject({ code: 'METHOD_NOT_ALLOWED' })
    expect((await created.app.request('/api/mcp', { method: 'DELETE', headers })).status).toBe(405)
  })
})

describe('job tools', () => {
  it('declares, changes (keeping the other env) and removes a job through the API', async () => {
    const created = await fixture()
    const config = bearer(created, ['config'])
    const tool = async (name: string, args: Record<string, unknown>): Promise<any> => (await rpc(created, config, 'tools/call', { name, arguments: args })).body.result

    expect(await tool('add_job', { id: 'nightly', schedule: '0 3 * * *', command: 'node', env: { A: '1', B: '2' } })).toMatchObject({ isError: false })
    expect(await tool('update_job', { id: 'nightly', changes: { env: { B: null, C: '3' }, schedule: '0 4 * * *' } })).toMatchObject({ isError: false })
    const job = (await created.app.request('/api/jobs/nightly', { headers: config })).json()
    expect(await job).toMatchObject({ job: { schedule: '0 4 * * *', env: { A: '1', C: '3' } } })
    expect((await job as any).job.env).not.toHaveProperty('B')

    // The refusal names the field, so the model can correct the call.
    const refused = await tool('update_job', { id: 'nightly', changes: { schedule: 'often' } })
    expect(refused.isError).toBe(true)
    expect(refused.content[0].text).toMatch(/^validation failed: .*schedule.* \(INVALID_INPUT\)$/)

    expect(await tool('remove_job', { id: 'nightly' })).toMatchObject({ isError: false })
    expect((await created.app.request('/api/jobs/nightly', { headers: config })).status).toBe(404)
  })
})

describe('the local channel, POST /_hh/mcp', () => {
  const local = { 'x-home-hosted-token': 'runtime-token', 'content-type': 'application/json' }

  it('needs the run.json token', async () => {
    const created = await fixture()
    expect((await rpc(created, { 'content-type': 'application/json', 'x-home-hosted-token': 'wrong' }, 'tools/list', undefined, '/_hh/mcp')).status).toBe(403)
  })

  it('acts with every scope, or with the ones the bridge narrowed it to', async () => {
    const created = await fixture()
    const all = (await rpc(created, local, 'tools/list', undefined, '/_hh/mcp')).body.result.tools
    expect(all.map((tool: { name: string }) => tool.name)).toContain('add_server')

    const narrowed = { ...local, 'x-home-hosted-mcp-scope': 'read' }
    expect((await rpc(created, narrowed, 'tools/list', undefined, '/_hh/mcp')).body.result.tools.map((tool: { name: string }) => tool.name)).not.toContain('stop_server')
    const added = await rpc(created, local, 'tools/call', { name: 'add_server', arguments: { id: 'api', command: 'node', args: ['api.js'], port: 6891 } }, '/_hh/mcp')
    expect(added.body.result.isError).toBe(false)
    expect(created.store.getServer('api')).toMatchObject({ command: 'node', args: ['api.js'], port: 6891 })
  })
})
