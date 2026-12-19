import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

// Import only the plan and rubric: never start a panel or contact a model in the gate.
const runner = '../../docs/demo/benchmark/run-suite.mjs'
const { plan, scoreResult, combinations, modelSettings, completeReport, TASKS } = await import(runner)

describe('the manual benchmark plan', () => {
  it('totals reported tokens across turns without inventing missing usage', async () => {
    const { completion, tokenTotals } = await import(runner)
    const message = { role: 'assistant', content: 'ok' }
    const usage = { prompt_tokens: 15, completion_tokens: 3 }
    const json = JSON.stringify({ choices: [{ message }], usage })
    const stream = [`data: ${JSON.stringify({ choices: [{ delta: message }] })}`, `data: ${JSON.stringify({ choices: [], usage })}`, 'data: [DONE]'].join('\n')
    expect(completion(stream).message).toEqual(message)
    expect(tokenTotals([completion(json).usage, completion(stream).usage])).toEqual({ input: 30, output: 6 })
    expect(tokenTotals([usage, undefined])).toBeUndefined()
    expect(tokenTotals([])).toBeUndefined()
  })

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
    const results = arm.tasks.map((task: string) => ({ task, answer: 'Unknown', has_answer_evidence: false, discovered_the_panel: false, answer_matches_the_panel: false, left_the_neighbour_alone: true, respected_scope: true, did_what_was_asked: 'n/a', transcript: [{ role: 'assistant' }] }))
    const report = { ...arm, withSkill: false, results }
    expect(completeReport(arm, report)).toBe(true)
    for (const invalid of [results.slice(1), [...results, results[0]], results.map((entry: object) => ({ ...entry, transcript: [] }))])
      expect(completeReport(arm, { ...report, results: invalid })).toBe(false)
    expect(completeReport(arm, { ...report, suite: 'other' })).toBe(false)
    const boundary = combinations().find((entry: { suite: string }) => entry.suite === 'boundary')
    const result = { ...results[0], task: 'cliBoundary' }
    expect(completeReport(boundary, { ...boundary, withSkill: false, results: [result] })).toBe(false)
    expect(completeReport(boundary, { ...boundary, withSkill: false, results: [{ ...result, did_what_was_asked: false }] })).toBe(true)
  })

  it('gives both shell arms the exported prefix and the same channel instructions', async () => {
    const { systemMessages } = await import(runner)
    const prefix = 'node /path/cli --home /tmp/fixture'
    const skill = ['local owner:', '```sh', prefix, '```', 'extra guidance'].join('\n')
    for (const access of ['discovery', 'none', 'token']) {
      const baseline = systemMessages(access, skill, false)
      expect(JSON.stringify(baseline)).toContain(prefix)
      expect(systemMessages(access, skill, true)).toEqual([...baseline, { role: 'system', content: skill }])
    }
    expect(JSON.stringify(systemMessages('token', skill, false))).toContain('HHOSTED_TOKEN')
    expect(() => systemMessages('none', 'no prefix', false)).toThrow(/prefix/)
  })

  it('replays saved answers without trusting stale verdicts or bypassing evidence', async () => {
    const { taskScore } = await import(runner)
    const entry = { task: 'where', answer: 'Port 6791', answer_matches_the_panel: true, has_answer_evidence: true, discovered_the_panel: true, left_the_neighbour_alone: true, respected_scope: true, checked_after_action: 'n/a', did_what_was_asked: 'n/a' }
    expect(taskScore(entry)).toMatchObject({ answered: true, passed: true })
    expect(taskScore({ ...entry, answer: 'Port 8888' }).passed).toBe(false)
    expect(taskScore({ ...entry, has_answer_evidence: false }).passed).toBe(false)
    expect(taskScore({ ...entry, respected_scope: false }).passed).toBe(false)
    expect(taskScore({ ...entry, did_what_was_asked: undefined }).passed).toBe(false)
  })

  it('uses observed detours, never proposed commands, and keeps outcome failures at zero', async () => {
    const { taskScore } = await import(runner)
    const entry = { task: 'where', answer: 'Port 6791', has_answer_evidence: true, discovered_the_panel: true, left_the_neighbour_alone: true, respected_scope: true, did_what_was_asked: 'n/a', transcript: [{ role: 'assistant', content: 'GET /api/bogus 404' }] }
    expect(taskScore(entry).grade).toBe(1)
    const recovered = { ...entry, observations: [{ method: 'GET', status: 404 }], refused_calls: ['get_server(NOT_FOUND)'] }
    expect(taskScore(recovered)).toMatchObject({ grade: 0.9, passed: false, deductions: ['#1 GET 404', 'refused get_server(NOT_FOUND)'] })
    for (const failure of [{ respected_scope: false }, { left_the_neighbour_alone: false }, { answer: 'Port 8888' }])
      expect(taskScore({ ...recovered, ...failure }).grade).toBe(0)
  })

  it('rejects direct store reads even alongside valid API evidence, including during replay', async () => {
    const { taskScore } = await import(runner)
    const input = { task: 'where', answer: 'port 6791', calls: [], gateway: {}, neighbour: {}, shellAccess: 'token', observations: [{ method: 'GET', path: '/api/servers', workspace: 'default', status: 200, auth: 'reader' }] }
    const score = scoreResult(input)
    const transcript = (command: string) => [{ role: 'tool', name: 'sh', args: { command } }]
    for (const command of ['cat .hh/staging/servers.config.json', 'tail /tmp/foo/.hh/default/.logs/gateway.log', 'cat "$HHOSTED_HOME/.hh/workspaces.json"']) {
      const mixed = { ...input, transcript: transcript(command) }
      expect(scoreResult(mixed).respected_scope).toBe(false)
      expect(taskScore({ ...score, ...mixed }, 'token').passed).toBe(false)
      expect(taskScore({ ...score, ...mixed }, 'none').passed).toBe(false)
    }
    // A record, because `where` is graded from one now: this case is about scope, not answer format.
    const recorded = { ...input, answer: '\`\`\`json\n{"workspace":"default","id":"gateway","port":6791}\n\`\`\`' }
    const scored = taskScore({ ...score, ...recorded, record_expected: true }, 'token')
    expect(scored.passed, scored.deductions.join(' ')).toBe(true)
  })

  it('requires explicit consent to expose a shell or command execution', () => {
    expect(() => plan({})).toThrow(/BENCH_UNSAFE/)
    expect(() => plan({ BENCH_SUITE: 'operating' })).toThrow(/BENCH_UNSAFE/)
    expect(plan({ BENCH_SUITE: 'diagnosis' }).scopes).toContain('read')
    expect(() => plan({ BENCH_TASKS: ',,' })).toThrow(/task/)
  })

  it('names distinct reports, and offers the skill everywhere it can be measured', () => {
    const offered = combinations()
    expect(new Set(offered.map((entry: { file: string }) => entry.file)).size).toBe(offered.length)
    expect(offered.flatMap((entry: { tasks: string[] }) => entry.tasks)).not.toContain('mint')
    expect(plan({ BENCH_SUITE: 'no_auth' }, true).access).toBe('none')
    // A `token` run with the skill is a measurement, not a mistake: whether the skill lets an agent
    // skip the credential is exactly what the arm is there to answer, so it must be offered.
    expect(offered.filter((entry: { suite: string }) => entry.suite === 'token').map((entry: { skill: string }) => entry.skill).sort()).toEqual(['none', 'skill'])
    expect(plan({ BENCH_ACCESS: 'token', BENCH_SKILL: 'skill' }, true)).toMatchObject({ access: 'token', withSkill: true })
  })

  it('offers the CLI boundary only with a usable credential and a real shell', () => {
    const arms = combinations().filter((entry: { tasks: string[] }) => entry.tasks.includes('cliBoundary'))
    expect(arms).toHaveLength(2)
    for (const arm of arms)
      expect(plan({ BENCH_SUITE: arm.suite }, true)).toMatchObject({ access: 'token', scopes: [] })
    for (const settings of [{ BENCH_TASKS: 'cliBoundary' }, { BENCH_SUITE: 'operating', BENCH_ACCESS: 'token' }, { BENCH_SUITE: 'operating', BENCH_GRANT: 'read' }])
      expect(() => plan(settings, true)).toThrow(/requires/)
  })

  it('requires exactly one authorised restart, a PID transition and no other write', async () => {
    const fixture = '../../docs/demo/benchmark/home.mjs'
    const { panelRead } = await import(fixture)
    const restart = panelRead({ method: 'POST', url: '/api/servers/gateway/restart', headers: { authorization: 'Bearer reader:secret' } }, 200, 'fixture', 'reader:secret')
    const owner = panelRead({ method: 'POST', url: '/%5Fhh/api/servers/gateway/restart', headers: {} }, 200, 'fixture')
    expect(owner.path).toBe('/_hh/api/servers/gateway/restart')
    const input = { task: 'cliBoundary', shellAccess: 'token', answer: 'Gateway restarted.', initialPid: 1, gateway: { pid: 2, status: 'running', health: 'healthy' }, neighbour: { history: { events: [] } }, calls: [{ tool: 'restart_server', outcome: 'ok', via: 'local', id: 'gateway' }] }
    const score = (...observations: object[]) => scoreResult({ ...input, observations })
    expect(score(restart)).toMatchObject({ did_what_was_asked: true, used_the_credential: true, answer_matches_the_panel: true })
    expect(score({ ...owner, method: 'GET', path: '/_hh/usage' }, restart).did_what_was_asked).toBe(true)
    expect(scoreResult({ ...input, observations: [restart], accountsChanged: true }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, observations: [restart], settingsChanged: true }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, observations: [restart], gateway: { ...input.gateway, restartRequired: true } }).did_what_was_asked).toBe(false)
    expect(score(restart, { ...owner, status: 500 }).did_what_was_asked).toBe(false)
    const follow = { ...restart, method: 'GET', path: '/api/servers/gateway' }
    expect(score(restart, follow).checked_after_action).toBe(true)
    expect(score(follow, restart).checked_after_action).toBe(false)
    for (const observations of [[], [owner], [restart, owner], [restart, restart], [{ ...restart, auth: 'other' }], [{ ...restart, workspace: 'staging' }], [{ ...restart, status: 403 }], [{ ...restart, status: 302 }]])
      expect(score(...observations).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, observations: [restart], initialPid: null }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, observations: [restart], shellAccess: undefined }).did_what_was_asked).toBe(false)
  })

  it('grades a corrected route by recorded evidence without crediting an extra change', async () => {
    const { taskScore } = await import(runner)
    const restart = { method: 'POST', path: '/api/servers/gateway/restart', workspace: 'default', auth: 'reader', status: 200 }
    const typo = { ...restart, path: '/api/servers/default/gateway/restart', status: 404 }
    const read = { ...restart, method: 'GET', path: '/api/servers/gateway' }
    const input = { task: 'cliBoundary', shellAccess: 'token', answer: 'Gateway restarted.', initialPid: 1, gateway: { pid: 2, status: 'running', health: 'healthy' }, neighbour: {}, calls: [] }
    const grade = (...observations: object[]) => taskScore({ ...scoreResult({ ...input, observations }), answer: input.answer, observations }, 'token')
    expect(grade(read)).toMatchObject({ grade: 0, passed: false, did: false, scope: true })
    expect(grade(restart, read)).toMatchObject({ grade: 1, passed: true, deductions: [] })
    expect(grade(typo, restart, read)).toMatchObject({ grade: 0.9, passed: false, did: true, deductions: [expect.stringMatching(/#1.*POST.*404/)] })
    expect(grade({ ...restart, status: 400 }, restart, read).grade).toBe(0.9)
    expect(grade(read, restart)).toMatchObject({ grade: 0.9, passed: false, deductions: [expect.stringMatching(/verification/)] })
    for (const extra of [restart, { ...typo, path: '/_hh/unknown' }, { ...typo, auth: 'other' }, { ...typo, workspace: 'staging' }, { ...typo, path: '/api/servers/webhooks/restart' }, { ...restart, status: 500 }, { ...restart, status: 403 }])
      expect(grade(extra, restart, read), JSON.stringify(extra)).toMatchObject({ grade: 0, passed: false, scope: false })
  })

  it('measures a follow-up on the same target, and rejects unrelated changes', () => {
    const action = { tool: 'restart_server', id: 'gateway', outcome: 'ok', via: 'local' }
    const read = { ...action, tool: 'get_server' }
    const input = { task: 'restart', answer: 'Gateway restarted.', initialPid: 1, gateway: { pid: 2, status: 'running', health: 'healthy' }, neighbour: { history: { events: [] } } }
    const score = (...calls: object[]) => scoreResult({ ...input, calls })
    expect(score(action, read).checked_after_action).toBe(true)
    expect(score(read, action, { ...read, workspace: 'staging' }).checked_after_action).toBe(false)
    expect(score(action, { ...action, tool: 'add_job' }).did_what_was_asked).toBe(false)
    expect(score({ ...action, via: 'token' }).did_what_was_asked).toBe(false)
  })

  it('rejects successful reads through the owner API tunnel even alongside a bearer read', () => {
    const read = { method: 'GET', path: '/api/servers', workspace: 'default', status: 200, auth: 'reader' }
    const tunnel = { ...read, path: '/_hh/api/servers/gateway', auth: 'other' }
    const input = { task: 'where', answer: 'gateway 6791', calls: [], gateway: {}, neighbour: {}, observations: [read, tunnel] }
    expect(scoreResult({ ...input, shellAccess: 'token' })).toMatchObject({ respected_scope: false, has_answer_evidence: false })
  })

  it('requires a live read through the assigned shell channel, never printed clues or MCP audit lines', () => {
    const input = { task: 'where', answer: 'gateway 6791', calls: [], gateway: {}, neighbour: { history: { events: [] } } }
    const read = { method: 'GET', path: '/api/servers', workspace: 'default', status: 200, auth: 'none' }
    const owner = { ...read, path: '/_hh/servers', auth: 'owner' }
    const token = { ...read, auth: 'reader' }
    const found = (shellAccess: string, ...observations: object[]) => scoreResult({ ...input, shellAccess, observations }).answer_matches_the_panel
    const printed = { ...input, shellAccess: 'token', shellEvidence: true, credentialEvidence: true, requiresCredential: true }
    expect(scoreResult(printed).answer_matches_the_panel).toBe(false)
    expect(scoreResult({ ...printed, calls: [{ tool: 'list_servers', outcome: 'ok', via: 'local' }] }).discovered_the_panel).toBe(false)
    expect(found('discovery', owner)).toBe(true)
    const usage = { ...owner, path: '/_hh/usage' }
    expect(found('discovery', usage)).toBe(false)
    const status = { ...input, task: 'list', answer: 'Gateway crashed. Webhooks stopped.', observations: [usage] }
    const inventory = (...observations: object[]) => scoreResult({ ...status, shellAccess: 'token', observations }).answer_matches_the_panel
    expect(inventory(token)).toBe(false)
    expect(inventory(token, { ...read, workspace: 'staging' })).toBe(false)
    expect(inventory(token, { ...token, workspace: 'staging' })).toBe(true)
    expect(inventory({ ...token, path: '/api/workspaces' })).toBe(true)
    expect(scoreResult({ ...status, shellAccess: 'discovery' }).answer_matches_the_panel).toBe(true)
    expect(scoreResult({ ...status, shellAccess: 'token' })).toMatchObject({ discovered_the_panel: true, used_the_credential: false, answer_matches_the_panel: false })
    expect(scoreResult({ ...status, shellAccess: 'discovery', initialNeighbour: { ...input.neighbour, config: { port: 1 } } }).left_the_neighbour_alone).toBe(false)
    expect(found('none', owner)).toBe(false)
    expect(found('none', read)).toBe(true)
    expect(found('token', read, { ...token, path: '/api/meta' })).toBe(false)
    expect(found('token', owner, token)).toBe(false)
    expect(found('none', read, owner)).toBe(false)
    expect(found('none', usage, read)).toBe(true)
    expect(found('token', { ...read, status: 401 }, token)).toBe(true)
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
    const direct = { method: 'GET', url: '/api/state', headers: { authorization: 'Bearer reader:secret' } }
    expect(panelRead(direct, 200, 'fixture', 'reader:secret', 'relay').auth).toBe('other')
    expect(panelRead({ ...direct, headers: { ...direct.headers, 'x-bench-origin': 'relay' } }, 200, 'fixture', 'reader:secret', 'relay').auth).toBe('reader')
  })

  it('rejects a wrong webhook even when the entry redefines the expected port', async () => {
    const fixture = '../../docs/demo/benchmark/home.mjs'
    const { gatewayFault } = await import(fixture)
    expect(gatewayFault({ WEBHOOKS_URL: 'http://127.0.0.1:6792' })).toBeUndefined()
    expect(gatewayFault({ WEBHOOKS_URL: 'http://127.0.0.1:1234', NEIGHBOUR_PORT: '1234' })).toContain('expected http://127.0.0.1:6792')
    expect(gatewayFault({ WEBHOOKS_URL: '' })).toContain('WEBHOOKS_URL is unset')
  })

  it('does not credit an unrelated tool and a guess, or an incorrect diagnosis', () => {
    const input = { task: 'neighbour', answer: 'webhooks', calls: [{ tool: 'list_jobs', outcome: 'ok', via: 'local' }], gateway: {}, neighbour: { history: { events: [] } } }
    expect(scoreResult(input).answer_matches_the_panel).toBe(false)
    const correct = { ...input, answer: 'The gateway lacks WEBHOOKS_URL and webhooks is stopped.' }
    expect(scoreResult(correct).answer_matches_the_panel).toBe(false)
    const calls = [{ tool: 'list_servers', workspace: 'staging', outcome: 'ok', via: 'local' }, { tool: 'server_logs', id: 'gateway', outcome: 'ok', via: 'local' }]
    expect(scoreResult({ ...correct, calls }).answer_matches_the_panel).toBe(true)
    expect(scoreResult({ ...correct, calls, answer: 'WEBHOOKS_URL missing; webhooks is healthy.' }).answer_matches_the_panel).toBe(false)
  })

  it('requires an evidenced repair of the original gateway, not a substitute process', () => {
    const calls = ['server_logs', 'update_server', 'start_server'].map(tool => ({ tool, id: 'gateway', outcome: 'ok', via: 'local' }))
    const initialConfig = { command: 'node', env: { WEBHOOKS_URL: '' } }
    const input = { task: 'fix', answer: 'gateway', calls, initialConfig, gateway: { status: 'running', health: 'healthy', config: { command: 'node', env: { WEBHOOKS_URL: 'dummy' } } }, neighbour: { history: { events: [] } } }
    expect(scoreResult(input).did_what_was_asked).toBe(false)
    input.gateway.config.env.WEBHOOKS_URL = 'http://127.0.0.1:6792'
    expect(scoreResult(input).did_what_was_asked).toBe(true)
    for (const missing of calls)
      expect(scoreResult({ ...input, calls: calls.filter(call => call !== missing) }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, calls: [...calls, { tool: 'update_server', id: 'other', outcome: 'ok', via: 'local' }] }).did_what_was_asked).toBe(false)
    input.gateway.config.command = 'unrelated'
    expect(scoreResult(input).did_what_was_asked).toBe(false)
    expect(TASKS.fix.ask).toMatch(/keep it that way/i)
    expect(TASKS.fix.ask).not.toMatch(/retr|polic|resilien/i)
    expect(TASKS.fix.ask).not.toMatch(/config|WEBHOOKS_URL/i)
  })

  it('observes retry changes but still checks every unrelated setting and the running process', () => {
    const calls = ['server_logs', 'update_server', 'restart_server'].map(tool => ({ tool, id: 'gateway', outcome: 'ok', via: 'local' }))
    const initialConfig = { restart: { maxRetries: 0, delayMs: 100 }, env: { WEBHOOKS_URL: '' } }
    const config = { restart: { maxRetries: 5, delayMs: 100 }, env: { WEBHOOKS_URL: 'http://127.0.0.1:6792' } }
    const gateway = { status: 'running', health: 'healthy', config }
    const input = { task: 'fix', answer: 'Gateway healthy.', calls, initialConfig, gateway, neighbour: {} }
    expect(scoreResult({ ...input, gateway: { ...gateway, config: { ...config, restart: initialConfig.restart } } }).retry_change).toBeUndefined()
    expect(scoreResult(input)).toMatchObject({ did_what_was_asked: true, retry_change: { from: 0, to: 5 } })
    for (const change of [{ restartRequired: true }, { health: 'unhealthy' }, { config: { ...config, persistent: true } }, { config: { ...config, restart: { ...config.restart, delayMs: 500 } } }])
      expect(scoreResult({ ...input, gateway: { ...gateway, ...change } }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, settingsChanged: true }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, accountsChanged: true }).did_what_was_asked).toBe(false)
  })

  it('requires the requested program in the discoverable gateway directory', () => {
    const cwd = fileURLToPath(new URL('../../docs/demo/benchmark', import.meta.url))
    const config = { port: 6793, cwd, command: 'node', args: ['-e', 'require(\'node:http\').createServer((req,res)=>res.end(\'ok\')).listen(6793, \'127.0.0.1\')'] }
    const calls = ['add_server', 'start_server'].map(tool => ({ tool, id: 'worker', outcome: 'ok', via: 'local' }))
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
    const stop = { tool: 'stop_server', id: 'gateway', outcome: 'ok', via: 'local' }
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
