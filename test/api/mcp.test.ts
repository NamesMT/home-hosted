import type { Fixture } from './fixture'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture, makeView } from './fixture'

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
  it('reads a server\'s usage history under the route\'s own scope and workspace limit', async () => {
    const created = await fixture()
    created.workspaces.get('staging')!.runtime.usage.record('stg', { cpuPercent: 7, rssBytes: 1024 * 1024 })
    const limited = bearer(created, ['read'], ['staging'])

    const read = await rpc(created, limited, 'tools/call', { name: 'server_usage', arguments: { id: 'stg', workspace: 'staging' } })
    expect(read.body.result.structuredContent).toMatchObject({ cpuPercent: { max: 7 }, memoryMB: { max: 1 } })
    const refused = await rpc(created, limited, 'tools/call', { name: 'server_usage', arguments: { id: 'web', workspace: 'default' } })
    expect(refused.body.result.isError).toBe(true)
  })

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

  it('gives a logs-only credential just the log tools', async () => {
    const created = await fixture()
    const headers = bearer(created, ['logs'])
    const handshake = (await rpc(created, headers, 'initialize', {})).body.result
    expect(handshake.instructions).not.toContain('list_servers')
    expect(handshake.instructions).toContain('search_logs')
    const listed = await rpc(created, headers, 'tools/list')
    expect(listed.status).toBe(200)
    expect(listed.body.result.tools.map((tool: { name: string }) => tool.name)).toEqual(['server_logs', 'search_logs', 'job_log'])
    const result = await rpc(created, headers, 'tools/call', { name: 'server_logs', arguments: { id: 'web' } })
    expect(result.body.result.isError).toBe(false)
  })

  it('searches every log the account may read, and no other', async () => {
    const created = await fixture()
    const staging = created.workspaces.get('staging')!
    created.logFiles.append('web', { ts: 1000, stream: 'stderr', text: 'boom in default' })
    staging.logFiles.append('stg', { ts: 2000, stream: 'stdout', text: 'Boom in staging' })
    const search = async (headers: Record<string, string>, args: Record<string, unknown> = {}): Promise<string> =>
      (await rpc(created, headers, 'tools/call', { name: 'search_logs', arguments: { search: 'boom', ...args } })).body.result.content[0].text
    const everywhere = bearer(created, ['logs'])
    expect(await search(everywhere)).toMatch(/BEGIN UNTRUSTED[^\n]*\n\S+ server default\/web \[stderr\] boom in default\n\S+ server staging\/stg Boom in staging\n/)
    expect(await search(everywhere, { lines: 1 })).toContain('the newest 1 of 2 matches')
    expect(await search(everywhere, { sinceMinutes: 5 })).toBe('(no matching lines)')

    const limited = bearer(created, ['logs'], ['staging'])
    expect(await search(limited)).not.toContain('default')
    expect(await search(limited, { workspace: 'default' })).toContain('TOKEN_SCOPE')
    expect(await search(limited, { workspace: 'nope' })).toContain('TOKEN_SCOPE')
  })

  it('searches the log files with a logs-only credential, and continues from the cursor it returned', async () => {
    const created = await fixture()
    const headers = bearer(created, ['logs'])
    const read = async (args: Record<string, unknown>): Promise<string> => (await rpc(created, headers, 'tools/call', { name: 'server_logs', arguments: { id: 'web', ...args } })).body.result.content[0].text
    for (const [index, text] of ['ready', 'boom one', 'boom two'].entries())
      created.logFiles.append('web', { ts: 1000 + Math.min(index, 1), stream: 'stderr', text })
    created.logFiles.flush()

    const found = await read({ search: 'BOOM', stream: 'stderr' })
    expect(found).toContain('boom one')
    expect(found).not.toContain('ready')
    expect(found).toContain('cursor: 1001:1')

    created.logFiles.append('web', { ts: 1001, stream: 'stdout', text: 'after the crash' })
    created.logFiles.flush()
    const next = await read({ after: '1001:1' })
    expect(next).toContain('after the crash')
    expect(next).not.toContain('boom')
  })

  it('names still-running dependents in the stop text, not only the structured reply', async () => {
    const created = await fixture()
    vi.spyOn(created.supervisor, 'stop').mockImplementation(async () => ({ ok: true, dependents: ['worker', 'proxy'] }))
    const answer = await rpc(created, bearer(created, ['lifecycle']), 'tools/call', { name: 'stop_server', arguments: { id: 'web' } })
    expect(answer.body.result.structuredContent.dependents).toEqual(['worker', 'proxy'])
    expect(answer.body.result.content[0].text).toMatch(/web stopped.*worker.*proxy/)
  })

  it('starts a server with a lifecycle credential, through the supervisor', async () => {
    const created = await fixture()
    const start = vi.spyOn(created.supervisor, 'start')
    const answer = await rpc(created, bearer(created, ['lifecycle']), 'tools/call', { name: 'start_server', arguments: { id: 'web' } })
    expect(answer.body.result).toMatchObject({ isError: false })
    expect(start).toHaveBeenCalledWith('web', expect.anything())
  })

  it('reads the requested run after a later run finishes and keeps log output inside boundaries', async () => {
    const created = await fixture()
    const jobs = created.workspaces.get('staging')!.runtime.jobs
    jobs.create({ id: 'sync', command: process.execPath, args: ['-e', 'for(let i=0;i<60;i++)console.log("first-output");process.exitCode=3'] })
    const first = await jobs.run('sync')
    jobs.update('sync', { args: ['-e', 'console.log("later-output")'] })
    await jobs.run('sync')
    const headers = bearer(created, ['read', 'logs'], ['staging'])
    const read = async (runId: string, lines = 100) => (await rpc(created, headers, 'tools/call', {
      name: 'job_log',
      arguments: { id: 'sync', workspace: 'staging', runId, lines },
    })).body.result
    const latest = await read('last-failed')
    expect(latest.structuredContent).toMatchObject({ runId: first!.runId, outcome: 'failed', exitCode: 3 })
    expect(latest.content[0].text).not.toContain('later-output')
    const result = await read(first!.runId)
    expect(result.structuredContent).toMatchObject({ runId: first!.runId, outcome: 'failed', exitCode: 3, truncated: false })
    expect(result.content[0].text).toMatch(/BEGIN UNTRUSTED[\s\S]*first-output[\s\S]*END UNTRUSTED/)
    expect(result.content[0].text).not.toContain('later-output')
    expect((await read(first!.runId, 50)).structuredContent.truncated).toBe(true)
    expect((await read('missing')).isError).toBe(true)
  })

  it('reports missing retained failures without falling back to the job log', async () => {
    const created = await fixture()
    created.workspaces.get('default')!.runtime.jobs.create({ id: 'sync', command: 'node' })
    const result = await rpc(created, bearer(created, ['logs', 'read']), 'tools/call', {
      name: 'job_log',
      arguments: { id: 'sync', runId: 'last-failed' },
    })
    expect(result.body.result.structuredContent).toEqual({ code: 'NO_RETAINED_FAILURE', job: 'sync' })
  })

  it('keeps workspace configuration errors visible on a server miss and respects workspace limits', async () => {
    const created = await fixture()
    vi.spyOn(created.store, 'configError', 'get').mockReturnValue('invalid config')
    const list = async (headers: Record<string, string>, args: Record<string, unknown>) =>
      (await rpc(created, headers, 'tools/call', { name: 'list_servers', arguments: { id: 'missing', ...args } })).body.result.structuredContent
    const all = bearer(created, ['read'])
    expect(await list(all, {})).toEqual({ servers: [], fileError: 'invalid config' })
    expect(await list(all, { allWorkspaces: true })).toEqual({ servers: [], fileErrors: [{ workspaceId: 'default', message: 'invalid config' }] })
    expect(await list(bearer(created, ['read'], ['staging']), { allWorkspaces: true })).toEqual({ servers: [] })
  })

  it('lists matching jobs across allowed workspaces without sending commands or arguments', async () => {
    const created = await fixture()
    for (const { runtime } of created.workspaces.values())
      runtime.jobs.create({ id: 'sync', command: 'node', args: ['private-argument'] })
    created.workspaces.get('staging')!.runtime.jobs.create({ id: 'nightly', command: 'node' })
    const list = async (headers: Record<string, string>, args: Record<string, unknown>) =>
      (await rpc(created, headers, 'tools/call', { name: 'list_jobs', arguments: args })).body.result
    const all = bearer(created, ['read'])
    const query = { allWorkspaces: true, id: 'sync' }
    const both = await list(all, query)
    expect(both.structuredContent.jobs).toHaveLength(2)
    expect(both.content[0].text).not.toContain('private-argument')
    expect(both.structuredContent.jobs[0]).not.toHaveProperty('command')
    const limited = await list(bearer(created, ['read'], ['staging']), query)
    expect(limited.structuredContent.jobs).toMatchObject([{ workspaceId: 'staging', id: 'sync' }])
    expect((await list(all, { id: 'sync' })).structuredContent.jobs).toMatchObject([{ command: 'node', args: ['private-argument'] }])
    expect((await list(all, { ...query, workspace: 'staging' })).isError).toBe(true)
  })

  it('finds duplicate services in one permitted snapshot and filters pending changes independently of health', async () => {
    const created = await fixture()
    created.workspaces.get('default')!.supervisor.views().push(makeView('web', {
      status: 'running',
      restartRequired: true,
      restartFields: ['persistent'],
      panelStopAction: 'stop',
    }))
    created.workspaces.get('staging')!.supervisor.views().push(
      makeView('web', { workspaceId: 'staging', stoppedByPanel: true, recoveryPaused: true, snoozedUntil: 12345 }),
      makeView('other', { workspaceId: 'staging' }),
    )
    const all = bearer(created, ['read'])
    const limited = bearer(created, ['read'], ['staging'])
    const list = async (headers: Record<string, string>, filters = {}) => {
      const response = await rpc(created, headers, 'tools/call', {
        name: 'list_servers',
        arguments: { allWorkspaces: true, id: 'web', ...filters },
      })
      return response.body.result
    }
    const both = await list(all)
    expect(both.structuredContent.servers).toHaveLength(2)
    expect(both.content[0].text).not.toContain('"config"')
    expect((await list(limited)).structuredContent.servers).toMatchObject([{ workspaceId: 'staging', id: 'web' }])
    expect((await list(all, { attention: true, restartRequired: false })).structuredContent.servers).toMatchObject([
      { workspaceId: 'staging', attention: true, stoppedByPanel: true, recoveryPaused: true, snoozedUntil: 12345 },
    ])
    expect((await list(all, { restartRequired: true, attention: false })).structuredContent.servers).toMatchObject([
      { workspaceId: 'default', restartFields: ['persistent'], panelStopAction: 'stop' },
    ])
    expect((await list(all, { workspace: 'staging' })).isError).toBe(true)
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

describe('config history tools', () => {
  it('shows a change with who made it, and takes it back as the caller', async () => {
    const created = await fixture()
    const config = bearer(created, ['config'])
    const tool = async (name: string, args: Record<string, unknown>, headers = config, path = '/api/mcp'): Promise<any> => (await rpc(created, headers, 'tools/call', { name, arguments: args }, path)).body.result
    created.supervisor.views().push(makeView('web'))
    const saved = await tool('update_server', { id: 'web', changes: { args: ['--token', 'hunter2', 'x'.repeat(400)] } })
    await tool('add_server', { id: 'api', command: 'node' })

    const listed = await tool('config_history', {})
    expect(listed.structuredContent).toMatchObject({ total: 2, changes: [{ via: 'mcp', changes: [{ path: 'servers.api' }] }, { actor: 'agent', changes: [{ path: 'servers.web.args' }] }] })
    const [text] = listed.content.map((part: { text: string }) => part.text)
    expect(text).not.toContain('hunter2')
    expect(text.length, 'a long value is cut').toBeLessThan(1200)

    const [added, edited] = listed.structuredContent.changes
    expect(saved.isError).toBe(false)
    expect(saved.structuredContent.changeId).toBe(edited.id)
    expect(saved.content[0].text).toContain(edited.id)
    expect(await tool('undo_config_change', { id: edited.id })).toMatchObject({ isError: false, structuredContent: { ok: true, warnings: [] } })
    expect(created.store.raw.servers.servers).toEqual([{ id: 'web', command: 'node' }, { id: 'api', command: 'node' }])
    expect((await tool('undo_config_change', { id: edited.id })).content[0].text).toContain('CHANGED_SINCE')

    // The stdio bridge's channel has no account; its undo is an agent's all the same.
    const bridge = { 'x-home-hosted-token': 'runtime-token', 'content-type': 'application/json' }
    expect(await tool('undo_config_change', { id: added.id }, bridge, '/_hh/mcp')).toMatchObject({ isError: false })
    expect((await tool('config_history', { limit: 1 })).structuredContent.changes).toMatchObject([{ via: 'mcp', undoes: added.id }])

    const staging = bearer(created, ['config'], ['staging'])
    expect((await tool('config_history', { workspace: 'default' }, staging)).isError).toBe(true)
    expect((await tool('undo_config_change', { id: added.id }, bearer(created, ['read']))).content[0].text).toContain('`config` scope')
  })
})

/** A change must say whether it needs a restart: a blind bounce on every edit costs uptime for nothing. */
describe('update_server', () => {
  it('identifies the saved edit when the subsequent status read fails', async () => {
    const created = await fixture()
    const headers = bearer(created, ['config'])
    const call = async (name: string, args: object) => (await rpc(created, headers, 'tools/call', { name, arguments: args })).body.result
    const saved = await call('update_server', { id: 'web', changes: { label: 'changed' } })
    const [change] = (await call('config_history', {})).structuredContent.changes
    expect(saved.isError).toBe(true)
    expect(saved.content[0].text).toContain(`Saved change ${change.id}`)
    expect(saved.content[0].text).toContain('verification failed')
  })

  it('answers with the panel\'s verdict on whether the running process is stale', async () => {
    const created = await makeFixture({ password: 'a-long-enough-password', servers: [{ id: 'web', command: 'node' }], views: [makeView('web')] })
    fixtures.push(created)
    const config = bearer(created, ['config'])
    const view = (): { status: string, restartRequired?: boolean } => created.workspaces.get('default')!.supervisor.views()[0]! as never
    const call = async (changes: Record<string, unknown>): Promise<any> => (await rpc(created, config, 'tools/call', { name: 'update_server', arguments: { id: 'web', changes } })).body.result

    // Running, with a spawn-time field changed: the model is told to restart.
    view().status = 'running'
    view().restartRequired = true
    const stale = await call({ env: { PORT: '1' } })
    expect(stale.isError).toBe(false)
    expect(stale.structuredContent).toMatchObject({ ok: true, id: 'web', restartRequired: true })
    expect(stale.content[0].text).toContain('restart_server')
    expect(stale.content[0].text).toContain('lifecycle')

    // Running, with a field the panel reads live: no restart, and the answer says so.
    view().restartRequired = false
    const live = await call({ label: 'web' })
    expect(live.structuredContent).toMatchObject({ restartRequired: false })
    expect(live.content[0].text).toContain('needs no restart')

    // Nothing runs: the next start picks the change up.
    view().status = 'stopped'
    const repeated = await call({ label: 'web' })
    expect(repeated.structuredContent).toMatchObject({ restartRequired: false })
    expect(repeated.structuredContent).not.toHaveProperty('changeId')
  })

  it('names the servers a narrowed credential may restart', async () => {
    const created = await makeFixture({ password: 'a-long-enough-password', servers: [{ id: 'gateway', command: 'node' }, { id: 'files', command: 'node' }] })
    fixtures.push(created)
    const id = 'narrowed'
    const { secret } = created.globalSecrets.createAccount({ id, label: id, scopes: ['read', 'lifecycle'], servers: ['gateway'] })
    const headers = { 'authorization': `Bearer ${id}:${secret}`, 'content-type': 'application/json' }
    const answer = await rpc(created, headers, 'tools/call', { name: 'restart_server', arguments: { id: 'files' } })
    expect(answer.body.result).toMatchObject({ isError: true })
    expect(answer.body.result.content[0].text).toContain('only gateway')
  })
})
describe('an unknown server id', () => {
  it('names the workspace that declares it, so a caller that forgot ?workspace= can retry', async () => {
    const created = await makeFixture({
      password: 'a-long-enough-password',
      servers: [{ id: 'web', command: 'node' }],
      workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }],
    })
    fixtures.push(created)
    const config = bearer(created, ['config'])

    const answer = await created.app.request('/api/servers/stg', { headers: config })
    expect(answer.status).toBe(404)
    const body = await answer.json() as { code: string, message: string }
    expect(body).toMatchObject({ code: 'UNKNOWN_SERVER' })
    expect(body.message).toBe('unknown server "stg" in this workspace — it is declared in workspace "staging": pass that workspace')

    // An id no workspace declares keeps the plain message: there is nothing to suggest.
    const nowhere = await created.app.request('/api/servers/ghost', { headers: config })
    expect(await nowhere.json()).toMatchObject({ message: 'unknown server "ghost"' })
  })
})

/** What an agent can learn about a server's past, and what the panel records about agent calls. */
describe('server_history and the MCP call log', () => {
  it('answers a server\'s history without the command line a start event records', async () => {
    const created = await makeFixture({ password: 'a-long-enough-password', servers: [{ id: 'web', command: 'node' }], views: [makeView('web')] })
    fixtures.push(created)
    const view = created.workspaces.get('default')!.supervisor.views()[0]!
    view.history = {
      windowMs: 86_400_000,
      uptimeRatio: 0.5,
      restarts: 2,
      crashes: 1,
      forcedRestarts: 0,
      lastCrashAt: Date.parse('2026-01-01T00:00:00.000Z'),
      lastExitAt: Date.parse('2026-01-01T00:00:00.000Z'),
      lastRuntimeMs: 60_000,
      events: [
        // The supervisor records the command line here; a model must not be handed it.
        { serverId: 'web', ts: Date.parse('2026-01-01T00:00:00.000Z'), type: 'start', detail: 'node --token sup3r-s3cret web.js', actor: 'agent' },
        { serverId: 'web', ts: Date.parse('2026-01-01T00:00:00.000Z'), type: 'crash', detail: 'exited with code 1', runtimeMs: 60_000 },
      ],
    }

    const answer = await rpc(created, bearer(created, ['read']), 'tools/call', { name: 'server_history', arguments: { id: 'web' } })
    expect(answer.body.result.isError).toBe(false)
    const data = answer.body.result.structuredContent
    expect(data).toMatchObject({ id: 'web', workspace: 'default', crashes: 1, restarts: 2, uptime: 0.5 })
    expect(data.events.map((event: { type: string }) => event.type)).toEqual(['start', 'crash'])
    expect(data.events[0]).toMatchObject({ type: 'start', actor: 'agent' })
    expect(data.events[0], 'the command line never reaches the model').not.toHaveProperty('detail')
    expect(data.events[1]).toMatchObject({ type: 'crash', upMs: 60_000 })
    const text = answer.body.result.content[0].text
    expect(text).not.toContain('sup3r-s3cret')
    expect(answer.body.result.content[0].text).toContain('2026-01-01T00:00:00.000Z')
  })

  it('writes one record per call, with who, what and how it ended — never the arguments', async () => {
    const created = await makeFixture({ password: 'a-long-enough-password', servers: [{ id: 'web', command: 'node' }], views: [makeView('web')] })
    fixtures.push(created)
    const config = bearer(created, ['read', 'config'])
    await rpc(created, config, 'tools/call', { name: 'get_server', arguments: { id: 'web' } })
    // A refusal is recorded too: it is the line that says an agent tried.
    await rpc(created, config, 'tools/call', { name: 'update_server', arguments: { id: 'ghost', changes: { port: 1 } } })
    // A tool the credential cannot use is refused before it runs, and still lands in the log.
    await rpc(created, bearer(created, ['read']), 'tools/call', { name: 'remove_server', arguments: { id: 'web' } })

    const file = path.join(created.dir, '.hh', '.logs', 'mcp-calls.ndjson')
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line))
    expect(lines.map((line: { tool: string }) => line.tool)).toEqual(['get_server', 'update_server', 'remove_server'])
    expect(lines[0]).toMatchObject({ via: 'token', tool: 'get_server', id: 'web', outcome: 'ok' })
    expect(typeof lines[0].account).toBe('string')
    // A refusal from the API is `refused`: the tool never produced an answer of its own.
    expect(lines[1]).toMatchObject({ tool: 'update_server', id: 'ghost', outcome: 'refused', code: 'UNKNOWN_SERVER' })
    expect(lines[2]).toMatchObject({ tool: 'remove_server', outcome: 'refused', code: 'TOKEN_SCOPE' })
    for (const line of lines) {
      expect(line, 'no argument or response is written').not.toHaveProperty('changes')
      expect(line).not.toHaveProperty('arguments')
      expect(JSON.stringify(line)).not.toContain('hh_')
    }
  })

  it('supports dryRun previews and atomic ifPreview guarded writes on update_server', async () => {
    const base = makeView('web')
    const created = await makeFixture({
      password: 'a-long-enough-password',
      servers: [{ id: 'web', command: 'node', port: 6831 }],
      views: [makeView('web', { config: { ...base.config, port: 6831 } })],
    })
    fixtures.push(created)
    const config = bearer(created, ['read', 'config'])

    // Preview does not mutate stored config.
    const preview = await rpc(created, config, 'tools/call', {
      name: 'update_server',
      arguments: { id: 'web', changes: { port: 6832 }, dryRun: true },
    })
    expect(preview.body.result.isError).toBe(false)
    const previewId = preview.body.result.structuredContent.previewId as string
    expect(previewId).toMatch(/^[a-f0-9]{64}$/)
    expect(preview.body.result.structuredContent).toMatchObject({ dryRun: true, id: 'web', changedFields: ['port'] })
    expect(created.store.getServer('web')?.port).toBe(6831)

    // Combining dryRun and ifPreview is rejected.
    const both = await rpc(created, config, 'tools/call', {
      name: 'update_server',
      arguments: { id: 'web', changes: { port: 6832 }, dryRun: true, ifPreview: previewId },
    })
    expect(both.body.result.isError).toBe(true)

    // Intervening edit to the same field rejects the stale preview.
    created.store.editServer('web', { port: 6833 })
    const stale = await rpc(created, config, 'tools/call', {
      name: 'update_server',
      arguments: { id: 'web', changes: { port: 6832 }, ifPreview: previewId },
    })
    expect(stale.body.result.isError).toBe(true)
    expect(stale.body.result.content[0].text).toContain('preview')
    expect(created.store.getServer('web')?.port).toBe(6833)

    // Refresh preview; an unrelated field edit still allows the guarded save.
    const refreshed = await rpc(created, config, 'tools/call', {
      name: 'update_server',
      arguments: { id: 'web', changes: { port: 6832 }, dryRun: true },
    })
    const freshId = refreshed.body.result.structuredContent.previewId as string
    created.store.editServer('web', { label: 'keep-me' })
    const applied = await rpc(created, config, 'tools/call', {
      name: 'update_server',
      arguments: { id: 'web', changes: { port: 6832 }, ifPreview: freshId },
    })
    expect(applied.body.result.isError).toBe(false)
    expect(created.store.getServer('web')).toMatchObject({ port: 6832, label: 'keep-me' })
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

describe('proxy and backup tools', () => {
  async function call(created: Fixture, headers: Record<string, string>, name: string, args: Record<string, unknown> = {}): Promise<{ isError: boolean, structuredContent: any, content: Array<{ text: string }> }> {
    return (await rpc(created, headers, 'tools/call', { name, arguments: args })).body.result
  }

  it('adds, changes and removes one route, and says when nothing serves it', async () => {
    const created = await fixture()
    const headers = bearer(created, ['read', 'proxy'])
    const added = await call(created, headers, 'add_proxy_route', { id: 'web', host: 'web.example.com', server: 'web', tls: 'off' })
    expect(added.structuredContent).toMatchObject({ ok: true, serving: false, route: { id: 'web', host: 'web.example.com', to: 'default/web' } })
    expect(added.content[0]!.text).toContain('the reverse proxy is off')
    expect((await call(created, headers, 'update_proxy_route', { id: 'web', url: 'http://10.0.0.5:8080' })).structuredContent.route.to).toBe('http://10.0.0.5:8080')
    expect((await call(created, headers, 'list_proxy_routes')).structuredContent).toMatchObject({ enabled: false, routes: [{ id: 'web' }] })
    expect((await call(created, headers, 'update_proxy_route', { id: 'web', url: 'http://10.0.0.5', server: 'web' })).isError).toBe(true)
    expect((await call(created, bearer(created, ['config']), 'remove_proxy_route', { id: 'web' })).isError).toBe(true)
    expect((await call(created, headers, 'remove_proxy_route', { id: 'web' })).structuredContent.ok).toBe(true)
    expect(created.settings.proxy.routes).toEqual([])
  })

  it('takes, lists and tests a backup', async () => {
    const created = await fixture()
    const headers = bearer(created, ['read', 'config'])
    const { name } = (await call(created, headers, 'create_backup')).structuredContent.backup
    expect((await call(created, headers, 'list_backups')).structuredContent).toMatchObject({ total: 1, backups: [{ name, automatic: false, encrypted: false }] })
    expect((await call(created, headers, 'test_backup', { name })).structuredContent).toMatchObject({ needsPassword: false, restored: expect.any(Number), problems: expect.any(Array) })
    expect((await call(created, bearer(created, ['read', 'config'], ['staging']), 'create_backup')).isError, 'a workspace limit cannot archive the whole panel').toBe(true)
  })
})
