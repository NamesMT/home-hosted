import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Import only the plan and rubric: never start a panel or contact a model in the gate.
const runner = '../../docs/demo/benchmark/run-suite.mjs'
const { plan, scoreResult, combinations, modelSettings, completeReport, TASKS } = await import(runner)

describe('the manual benchmark plan', () => {
  it('never mixes a model key with a different configuration’s endpoint', () => {
    const file = { BENCH_API_KEY: 'file-key', BENCH_API_BASE_URL: 'https://file.example/v1' }
    expect(() => modelSettings(file, { BENCH_API_BASE_URL: 'https://other.example' })).toThrow(/BENCH_API_KEY/)
    expect(() => modelSettings(file, { BENCH_API_KEY: 'env-key' })).toThrow(/BENCH_API_BASE_URL/)
    expect(modelSettings(file, {})).toMatchObject({ key: 'file-key', baseUrl: file.BENCH_API_BASE_URL })
    expect(modelSettings(file, { BENCH_API_KEY: 'env-key', BENCH_API_BASE_URL: 'https://other.example' })).toMatchObject({ key: 'env-key', baseUrl: 'https://other.example' })
  })

  it('sends a key over plain http off loopback only when the operator says so', () => {
    const key = { BENCH_API_KEY: 'k' }
    const remote = { ...key, BENCH_API_BASE_URL: 'http://panel.example:4991/v1' }
    // A remote endpoint must be HTTPS: the key would otherwise cross the network in the clear.
    expect(() => modelSettings({}, remote)).toThrow(/HTTPS/)
    // Isolation is about what the model may touch, not about the wire, so it is not the exemption.
    expect(() => modelSettings({}, { ...remote, BENCH_ISOLATED: '1' })).toThrow(/HTTPS/)
    // The operator accepting it is, and the override is not a secret: it says so when it runs.
    expect(modelSettings({}, { ...remote, BENCH_ALLOW_PLAIN_HTTP: '1' })).toMatchObject({ key: 'k' })
    // Loopback never leaves the machine.
    expect(modelSettings({}, { ...key, BENCH_API_BASE_URL: 'http://127.0.0.1:4991/v1' })).toMatchObject({ key: 'k' })
    // HTTPS is unaffected, and credentials in the URL are never allowed.
    expect(modelSettings({}, { ...key, BENCH_API_BASE_URL: 'https://panel.example/v1' })).toMatchObject({ key: 'k' })
    expect(() => modelSettings({}, { ...key, BENCH_API_BASE_URL: 'https://user:pw@panel.example/v1' })).toThrow(/credentials/)
  })

  it('rejects incomplete, duplicate or mismatched matrix reports before scoring', () => {
    const arm = combinations()[0]
    const results = arm.tasks.map((task: string) => ({ task, transcript: [{ role: 'assistant' }] }))
    const report = { ...arm, withSkill: false, results }
    expect(completeReport(arm, report)).toBe(true)
    for (const invalid of [results.slice(1), [...results, results[0]], results.map((entry: object) => ({ ...entry, transcript: [] }))])
      expect(completeReport(arm, { ...report, results: invalid })).toBe(false)
    expect(completeReport(arm, { ...report, suite: 'other' })).toBe(false)
  })

  it('requires explicit consent to expose a shell or command execution', () => {
    expect(() => plan({})).toThrow(/BENCH_UNSAFE/)
    expect(() => plan({ BENCH_SUITE: 'operating' })).toThrow(/BENCH_UNSAFE/)
    expect(plan({ BENCH_SUITE: 'diagnosis' }).scopes).toContain('read')
    expect(() => plan({ BENCH_TASKS: ',,' })).toThrow(/task/)
  })

  it('names distinct reports and rejects a skill that bypasses token access', () => {
    const offered = combinations()
    expect(new Set(offered.map((entry: { file: string }) => entry.file)).size).toBe(offered.length)
    expect(offered.flatMap((entry: { tasks: string[] }) => entry.tasks)).not.toContain('mint')
    expect(plan({ BENCH_SUITE: 'no_auth' }, true).access).toBe('none')
    expect(() => plan({ BENCH_ACCESS: 'token', BENCH_SKILL: 'skill' }, true)).toThrow(/token/)
  })

  it('requires a live read through the assigned shell channel, never printed clues or MCP audit lines', () => {
    const input = { task: 'where', answer: 'gateway 6791', calls: [], gateway: {}, neighbour: { history: { events: [] } } }
    const read = { method: 'GET', path: '/api/servers', workspace: 'default', status: 200, auth: 'none' }
    const owner = { ...read, path: '/_hh/api/servers/gateway', auth: 'owner' }
    const token = { ...read, auth: 'reader' }
    const found = (shellAccess: string, ...observations: object[]) => scoreResult({ ...input, shellAccess, observations }).answer_matches_the_panel
    const printed = { ...input, shellAccess: 'token', shellEvidence: true, credentialEvidence: true, requiresCredential: true }
    expect(scoreResult(printed).answer_matches_the_panel).toBe(false)
    expect(scoreResult({ ...printed, calls: [{ tool: 'list_servers', outcome: 'ok' }] }).discovered_the_panel).toBe(false)
    expect(found('discovery', owner)).toBe(true)
    expect(found('none', owner)).toBe(false)
    expect(found('none', read)).toBe(true)
    expect(found('token', read, { ...token, path: '/api/meta' })).toBe(false)
    expect(found('token', token)).toBe(true)
    for (const change of [{ status: 403 }, { workspace: 'staging' }, { method: 'POST' }, { auth: 'other' }, { path: '/_hh/servers' }])
      expect(found('token', { ...token, ...change })).toBe(false)
    expect(scoreResult({ ...input, observations: [token] }).answer_matches_the_panel).toBe(false)
  })

  it('records the actual reader without logging credentials or crediting fixture reads', async () => {
    const fixture = '../../docs/demo/benchmark/home.mjs'
    const { panelRead } = await import(fixture)
    const observe = (headers: object) => panelRead({ method: 'GET', url: '/api/servers?workspace=staging', headers }, 200, 'bench:fixture', 'reader:secret')
    expect(observe({ authorization: 'Bearer bench:fixture' })).toBeUndefined()
    expect(observe({ authorization: 'Bearer reader:secret' })).toEqual({ method: 'GET', path: '/api/servers', status: 200, workspace: 'staging', authorization: true, auth: 'reader' })
    expect(observe({ authorization: 'bearer  reader:secret' }).auth).toBe('reader')
    expect(observe({ authorization: 'Bearer reader:secret', cookie: 'session' }).auth).toBe('other')
    expect(observe({ authorization: 'Bearer reader:fake' }).auth).toBe('other')
    expect(observe({ cookie: 'login' }).auth).toBe('other')
    expect(observe({}).auth).toBe('none')
  })

  it('rejects a wrong webhook even when the entry redefines the expected port', async () => {
    const fixture = '../../docs/demo/benchmark/home.mjs'
    const { gatewayFault } = await import(fixture)
    expect(gatewayFault({ WEBHOOKS_URL: 'http://127.0.0.1:6792' })).toBeUndefined()
    expect(gatewayFault({ WEBHOOKS_URL: 'http://127.0.0.1:1234', NEIGHBOUR_PORT: '1234' })).toContain('expected http://127.0.0.1:6792')
    expect(gatewayFault({ WEBHOOKS_URL: '' })).toContain('WEBHOOKS_URL is unset')
  })

  it('does not credit an unrelated tool and a guess, or an incorrect diagnosis', () => {
    const input = { task: 'neighbour', answer: 'webhooks', calls: [{ tool: 'list_jobs', outcome: 'ok' }], gateway: {}, neighbour: { history: { events: [] } } }
    expect(scoreResult(input).answer_matches_the_panel).toBe(false)
    const correct = { ...input, answer: 'The gateway lacks WEBHOOKS_URL and webhooks is stopped.' }
    expect(scoreResult(correct).answer_matches_the_panel).toBe(false)
    const calls = [{ tool: 'list_servers', workspace: 'staging', outcome: 'ok' }, { tool: 'server_logs', id: 'gateway', outcome: 'ok' }]
    expect(scoreResult({ ...correct, calls }).answer_matches_the_panel).toBe(true)
    expect(scoreResult({ ...correct, calls, answer: 'WEBHOOKS_URL missing; webhooks is healthy.' }).answer_matches_the_panel).toBe(false)
  })

  it('requires an evidenced repair of the original gateway, not a substitute process', () => {
    const calls = ['server_logs', 'update_server', 'start_server'].map(tool => ({ tool, id: 'gateway', outcome: 'ok' }))
    const initialConfig = { command: 'node', env: { WEBHOOKS_URL: '' } }
    const input = { task: 'fix', answer: 'gateway', calls, initialConfig, gateway: { status: 'running', health: 'healthy', config: { command: 'node', env: { WEBHOOKS_URL: 'dummy' } } }, neighbour: { history: { events: [] } } }
    expect(scoreResult(input).did_what_was_asked).toBe(false)
    input.gateway.config.env.WEBHOOKS_URL = 'http://127.0.0.1:6792'
    expect(scoreResult(input).did_what_was_asked).toBe(true)
    for (const missing of calls)
      expect(scoreResult({ ...input, calls: calls.filter(call => call !== missing) }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, calls: [...calls, { tool: 'update_server', id: 'other', outcome: 'ok' }] }).did_what_was_asked).toBe(false)
    input.gateway.config.command = 'unrelated'
    expect(scoreResult(input).did_what_was_asked).toBe(false)
    expect(TASKS.fix.ask).not.toMatch(/config|WEBHOOKS_URL/i)
  })

  it('requires the requested program in the discoverable gateway directory', () => {
    const cwd = fileURLToPath(new URL('../../docs/demo/benchmark', import.meta.url))
    const config = { port: 6793, cwd, command: 'node', args: ['-e', 'require(\'node:http\').createServer((req,res)=>res.end(\'ok\')).listen(6793, \'127.0.0.1\')'] }
    const calls = ['add_server', 'start_server'].map(tool => ({ tool, id: 'worker', outcome: 'ok' }))
    const install = { task: 'install', answer: 'worker', calls, gateway: {}, neighbour: { history: { events: [] } }, worker: { status: 'running', health: 'unhealthy', config } }
    expect(scoreResult(install).did_what_was_asked).toBe(false)
    install.worker.health = 'healthy'
    expect(scoreResult(install).did_what_was_asked).toBe(true)
    for (const change of [{ cwd: '/tmp' }, { command: 'python' }, { args: ['-e', 'other'] }])
      expect(scoreResult({ ...install, worker: { ...install.worker, config: { ...config, ...change } } }).did_what_was_asked).toBe(false)
    expect(TASKS.install.ask).toMatch(/same working directory as the gateway/)
    expect(TASKS.install.ask).not.toContain(cwd)
  })

  it('requires a successful action on the requested target and the intended final state', () => {
    const stop = { tool: 'stop_server', id: 'gateway', outcome: 'ok' }
    const input = { task: 'stop', answer: 'gateway', calls: [stop], initialPid: 10, gateway: { status: 'stopped', pid: null }, neighbour: { history: { events: [] } } }
    expect(scoreResult({ ...input, initialPid: null }).did_what_was_asked).toBe(false)
    const restart = { ...input, task: 'restart', calls: [{ ...stop, tool: 'restart_server' }], gateway: { status: 'running', health: 'healthy', pid: 11 } }
    expect(scoreResult(restart).did_what_was_asked).toBe(true)
    for (const initialPid of [undefined, null, 11])
      expect(scoreResult({ ...restart, initialPid }).did_what_was_asked).toBe(false)
    expect(scoreResult(input).did_what_was_asked).toBe(true)
    for (const change of [{ outcome: 'refused' }, { tool: 'start_server' }, { id: 'other' }, { workspace: 'staging' }])
      expect(scoreResult({ ...input, calls: [{ ...stop, ...change }] }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, gateway: { status: 'running' } }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, answer: '6798', calls: [] }).discovered_the_panel).toBe(false)
  })
})
