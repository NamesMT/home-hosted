import type { McpContext } from '#src/mcp/protocol'
import { describe, expect, it } from 'vitest'
import { handleMcpMessage, headerMismatch, httpStatusFor, JSONRPC, LEGACY_VERSIONS, MODERN_VERSIONS } from '#src/mcp/protocol'
import { MCP_TOOLS, McpApiError } from '#src/mcp/tools'

/** The protocol in isolation: no panel, an `api` the test controls. */
function context(overrides: Partial<McpContext> = {}): McpContext {
  return {
    version: '9.9.9',
    scopes: null,
    api: { request: async () => ({ servers: [] }) },
    ...overrides,
  }
}

const modern = { _meta: { 'io.modelcontextprotocol/protocolVersion': MODERN_VERSIONS[0], 'io.modelcontextprotocol/clientCapabilities': {} } }

async function call(method: string, params?: Record<string, unknown>, ctx = context()): Promise<Record<string, any>> {
  return (await handleMcpMessage({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) }, ctx))!
}

describe('the handshake, in both eras', () => {
  it('answers a legacy initialize with the version asked for, or its newest legacy one', async () => {
    const asked = await call('initialize', { protocolVersion: '2025-06-18', capabilities: {} })
    expect(asked.result).toMatchObject({ protocolVersion: '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'home-hosted', version: '9.9.9' } })
    expect(asked.result.instructions).toContain('list_servers')
    expect((await call('initialize', { protocolVersion: '2099-01-01' })).result.protocolVersion).toBe(LEGACY_VERSIONS[0])
  })

  it('only recommends visible tools, including on logs-only connections', async () => {
    for (const scopes of [['logs'], ['read'], ['config'], ['lifecycle'], ['proxy'], null] as const) {
      const ctx = context({ scopes })
      const legacy = (await call('initialize', {}, ctx)).result
      const modernResult = (await call('server/discover', modern, ctx)).result
      expect(modernResult.cacheScope).toBe('private')
      expect(modernResult.instructions).toBe(legacy.instructions)
      const visible = (await call('tools/list', undefined, ctx)).result.tools.map((tool: { name: string }) => tool.name)
      for (const { name } of MCP_TOOLS) {
        if (legacy.instructions.includes(name))
          expect(visible, name).toContain(name)
      }
    }
  })

  it('answers server/discover with every version it serves, its instructions and a cache hint', async () => {
    const { result } = await call('server/discover', modern)
    expect(result.resultType).toBe('complete')
    expect(result.supportedVersions).toEqual([...MODERN_VERSIONS, ...LEGACY_VERSIONS])
    expect(result.instructions).toEqual(expect.any(String))
    expect(result._meta['io.modelcontextprotocol/serverInfo']).toMatchObject({ name: 'home-hosted' })
    expect(result.ttlMs).toBeGreaterThan(0)
  })

  it('refuses a version it does not serve with -32022, naming the ones it does', async () => {
    const answer = await call('tools/list', { _meta: { 'io.modelcontextprotocol/protocolVersion': '1999-01-01' } })
    expect(answer.error).toMatchObject({ code: JSONRPC.UNSUPPORTED_VERSION, data: { requested: '1999-01-01' } })
    expect(httpStatusFor(answer as never, true)).toBe(400)
  })

  it('answers ping, ignores notifications and responses, and refuses an unknown method', async () => {
    expect((await call('ping')).result).toMatchObject({ resultType: 'complete' })
    expect(await handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, context())).toBeNull()
    expect(await handleMcpMessage({ jsonrpc: '2.0', id: 3, result: {} }, context())).toBeNull()
    const unknown = await call('resources/list')
    expect(unknown.error.code).toBe(JSONRPC.METHOD_NOT_FOUND)
    expect(httpStatusFor(unknown as never, true)).toBe(404)
    expect(httpStatusFor(unknown as never, false)).toBe(200)
    expect(httpStatusFor(null, true)).toBe(202)
  })
})

describe('tools/list', () => {
  it('distinguishes a repair from changing policy before a patch', async () => {
    const { result } = await call('tools/list')
    const update = result.tools.find((tool: { name: string }) => tool.name === 'update_server')
    expect(update.description).toMatch(/retry policy.*requested recovery/i)
    expect(update.description).toMatch(/autostart.*persistence.*explicit/i)
  })

  it('flags manual job execution as potentially destructive', async () => {
    const { result } = await call('tools/list')
    const run = result.tools.find((tool: { name: string }) => tool.name === 'run_job')
    expect(run.annotations.destructiveHint).toBe(true)
  })

  it('describes every tool with an object schema that names no draft and refuses unknown keys', async () => {
    const { result } = await call('tools/list')
    expect(result.tools.map((tool: { name: string }) => tool.name)).toEqual(MCP_TOOLS.map(tool => tool.name))
    for (const tool of result.tools) {
      expect(tool.name, tool.name).toMatch(/^[\w-]{1,64}$/)
      expect(tool.description.length, tool.name).toBeGreaterThan(20)
      expect(tool.inputSchema).toMatchObject({ type: 'object', additionalProperties: false })
      expect(tool.inputSchema).not.toHaveProperty('$schema')
      expect(typeof tool.annotations.readOnlyHint, tool.name).toBe('boolean')
    }
    expect(result.cacheScope).toBe('private')
  })

  it('offers only what the scopes allow, with read implied by lifecycle or config', async () => {
    const names = async (scopes: McpContext['scopes']): Promise<string[]> =>
      (await call('tools/list', undefined, context({ scopes }))).result.tools.map((tool: { name: string }) => tool.name)
    const read = await names(['read'])
    expect(read).toContain('list_servers')
    expect(read).not.toContain('start_server')
    const lifecycle = await names(['lifecycle'])
    expect(lifecycle).toEqual(expect.arrayContaining(['list_servers', 'start_server']))
    expect(lifecycle).not.toContain('add_server')
    expect(await names(['admin'])).toEqual(MCP_TOOLS.map(tool => tool.name))
  })
})

describe('tools/call', () => {
  it('distinguishes failed jobs from cancellations, active runs and unavailable inventories', async () => {
    const jobs = ['failed', 'timeout', 'spawn-error', 'cancelled', 'interrupted', 'ok'].map(outcome => ({
      id: outcome,
      last: { outcome, runId: `run-${outcome}` },
    }))
    const api = { request: async () => ({ workspaces: [
      { id: 'main', jobs: [...jobs, { id: 'broken', problem: 'bad schedule' }, { id: 'busy', running: true }] },
      { id: 'media', jobs: [], jobsError: 'invalid file' },
      { id: 'older' },
    ] }) }
    const { result } = await call('tools/call', { name: 'list_jobs', arguments: { allWorkspaces: true, attention: true } }, context({ api }))
    expect(result.structuredContent.jobs).toMatchObject([
      { id: 'failed', last: { runId: 'run-failed' } },
      { id: 'timeout' },
      { id: 'spawn-error' },
      { id: 'broken' },
    ])
    expect(result.structuredContent.fileErrors).toEqual([
      { workspaceId: 'media', message: 'invalid file' },
      { workspaceId: 'older', message: 'Job inventory unavailable' },
    ])
  })

  it('bounds get_server dependency summaries and counts omitted rows', async () => {
    const dependencies = Array.from({ length: 24 }, (_, index) => ({ id: `db-${index}`, status: 'running' }))
    dependencies.unshift({ id: 'x'.repeat(201), status: 'missing' })
    const api = { request: async () => ({ server: { id: 'web' }, dependencies }) }
    const { result } = await call('tools/call', { name: 'get_server', arguments: { id: 'web' } }, context({ api }))
    expect(result.structuredContent.dependencies).toEqual(dependencies.slice(1, 21))
    expect(result.structuredContent.dependenciesOmitted).toBe(5)
  })

  it('shows the start of an ongoing health failure only on affected servers', async () => {
    const servers = ['healthy', 'unhealthy'].map(health => ({ id: health, status: 'running', health, unhealthySince: 123, config: {} }))
    const api = { request: async () => ({ servers }) }
    const { result } = await call('tools/call', { name: 'list_servers', arguments: {} }, context({ api }))
    expect(result.structuredContent.servers.find((row: any) => row.id === 'healthy')).not.toHaveProperty('unhealthySince')
    expect(result.structuredContent.servers.find((row: any) => row.id === 'unhealthy').unhealthySince).toBe(123)
  })

  it('keeps the resolved workspace on rows even when the caller omitted it', async () => {
    const api = { request: async () => ({ servers: [{ id: 'web', workspaceId: 'staging', status: 'stopped', pid: null, url: null, config: {} }] }) }
    const { result } = await call('tools/call', { name: 'list_servers', arguments: {} }, context({ api }))
    expect(JSON.parse(result.content[0].text).servers[0]).toMatchObject({ id: 'web', workspaceId: 'staging' })
  })

  it.each(['start_server', 'restart_server'])('does not present %s acceptance as readiness', async (name) => {
    const api = { request: async () => ({ ok: true }) }
    const { result } = await call('tools/call', { name, arguments: { id: 'web' } }, context({ api }))
    expect(result.content[0].text).toMatch(/web.*accepted.*get_server/)
    expect(result.structuredContent).toEqual({ ok: true })
  })

  it('returns a tool\'s answer as text and structured content', async () => {
    const api = { request: async () => ({ servers: [{ id: 'web', status: 'running', health: 'healthy', pid: 7, url: 'http://127.0.0.1:1', config: { port: 1 } }] }) }
    const { result } = await call('tools/call', { name: 'list_servers', arguments: {} }, context({ api }))
    expect(result.isError).toBe(false)
    expect(result.structuredContent).toEqual({ servers: [{ id: 'web', status: 'running', health: 'healthy', port: 1, url: 'http://127.0.0.1:1', pid: 7 }] })
    expect(JSON.parse(result.content[0].text)).toEqual(result.structuredContent)
  })

  it('turns bad arguments, an API refusal and a missing scope into results the model can read', async () => {
    const invalid = await call('tools/call', { name: 'stop_server', arguments: { id: 'web', extra: 1 } })
    expect(invalid.result).toMatchObject({ isError: true })
    expect(invalid.result.content[0].text).toContain('extra')

    const refusing = { request: async () => { throw new McpApiError('unknown server "web"', 404, 'UNKNOWN_SERVER') } }
    const refused = await call('tools/call', { name: 'stop_server', arguments: { id: 'web' } }, context({ api: refusing }))
    expect(refused.result.content[0].text).toBe('unknown server "web" (UNKNOWN_SERVER)')

    const scoped = await call('tools/call', { name: 'stop_server', arguments: { id: 'web' } }, context({ scopes: ['read'] }))
    expect(scoped.result.content[0].text).toContain('lifecycle')
  })

  it('reports a lifecycle refusal (`ok: false`) as an error', async () => {
    const api = { request: async () => ({ ok: false, error: 'port 80 is in use', code: 'PORT_IN_USE' }) }
    const { result } = await call('tools/call', { name: 'start_server', arguments: { id: 'web' } }, context({ api }))
    expect(result.isError).toBe(true)
    expect(result.content[0].text).toBe('port 80 is in use (PORT_IN_USE)')
  })

  it('submits a single guarded start with the port release requested', async () => {
    const calls: unknown[] = []
    const api = { request: async (method: string, path: string, options?: unknown) => {
      calls.push({ method, path, options })
      return { ok: false }
    } }
    const { result } = await call('tools/call', { name: 'start_server', arguments: { id: 'web', freePort: true } }, context({ api }))
    expect(calls).toEqual([{ method: 'POST', path: '/api/servers/web/start', options: { query: {}, freePortBeforeStart: true } }])
    expect(result.isError).toBe(true)
  })

  it('merges a change\'s env into the current variables, a null removing one, for a server and a job', async () => {
    const sent: Array<{ method: string, path: string, body?: unknown }> = []
    const api = { request: async (method: string, path: string, options?: { body?: unknown }) => {
      sent.push({ method, path, body: options?.body })
      if (method === 'GET')
        return path.startsWith('/api/jobs') ? { job: { env: { KEEP: '1', DROP: 'x' } } } : { server: { config: { env: { KEEP: '1', DROP: 'x' } } } }
      return {}
    } }
    for (const [name, path] of [['update_server', '/api/servers/web'], ['update_job', '/api/jobs/web']] as const) {
      sent.length = 0
      const { result } = await call('tools/call', { name, arguments: { id: 'web', changes: { env: { NEW: '2', DROP: null }, port: 1 } } }, context({ api }))
      expect(result.isError).toBe(false)
      // A server's answer needs the view, which says whether the running process is now stale.
      const readBack = name === 'update_server' ? [{ method: 'GET', path, body: undefined }] : []
      expect(sent).toEqual([{ method: 'GET', path, body: undefined }, { method: 'PATCH', path, body: { env: { KEEP: '1', NEW: '2' }, port: 1 } }, ...readBack])
    }

    sent.length = 0
    await call('tools/call', { name: 'update_server', arguments: { id: 'web', changes: { port: 2 } } }, context({ api }))
    // The entry's `env` is already known, so the merge needs no read first — but the view still does.
    expect(sent.map(entry => entry.method)).toEqual(['PATCH', 'GET'])
  })

  it('records the call once even when the observer throws, and still answers', async () => {
    const seen: unknown[] = []
    const observer = (call: unknown): void => {
      seen.push(call)
      throw new Error('the log is broken')
    }
    const observant = { ...context({ api: { request: async () => ({ ok: true }) } }), observe: observer }
    const { result } = await call('tools/call', { name: 'start_server', arguments: { id: 'web' } }, observant)
    expect(result.isError).toBe(false)
    expect(seen).toHaveLength(1)
  })

  it('refuses an unknown tool as a protocol error', async () => {
    expect((await call('tools/call', { name: 'rm_rf', arguments: {} })).error.code).toBe(JSONRPC.INVALID_PARAMS)
  })
})

describe('headerMismatch', () => {
  const message = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_server', ...modern } }
  const headers = (values: Record<string, string>) => (name: string): string | undefined => values[name]

  it('accepts matching or absent headers, including a base64-encoded name', () => {
    expect(headerMismatch(message, headers({}))).toBeNull()
    expect(headerMismatch(message, headers({ 'mcp-method': 'tools/call', 'mcp-name': `=?base64?${btoa('start_server')}?=`, 'mcp-protocol-version': MODERN_VERSIONS[0] }))).toBeNull()
  })

  it('names the header that disagrees with the body', () => {
    expect(headerMismatch(message, headers({ 'mcp-method': 'tools/list' }))).toContain('Mcp-Method')
    expect(headerMismatch(message, headers({ 'mcp-name': 'stop_server' }))).toContain('Mcp-Name')
    expect(headerMismatch(message, headers({ 'mcp-protocol-version': '2025-06-18' }))).toContain('MCP-Protocol-Version')
  })
})
