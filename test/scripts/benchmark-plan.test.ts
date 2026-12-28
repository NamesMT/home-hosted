import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { MCP_TOOLS } from '#src/mcp/tools'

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

  it('rejects incomplete, duplicate or mismatched matrix reports before scoring', async () => {
    const { DEFAULT_RUNS } = await import(runner)
    const settings = { BENCH_SUITE: 'discovery' }
    expect(plan(settings, true).runs).toBe(DEFAULT_RUNS)
    for (const bad of ['0', '21', '2.5', 'many'])
      expect(() => plan({ ...settings, BENCH_RUNS: bad }, true)).toThrow(/BENCH_RUNS/)
    expect(plan({ ...settings, BENCH_RUNS: '5' }, true).runs).toBe(5)
    const arm = combinations()[0]
    const one = (task: string, attempt?: number) => ({ task, ...(attempt === undefined ? {} : { attempt }), answer: 'Unknown', has_answer_evidence: false, reached_panel: false, used_assigned_channel: false, assigned_answer_evidence: false, answer_matches_the_panel: false, left_the_neighbour_alone: true, respected_scope: true, did_what_was_asked: 'n/a', transcript: [{ role: 'assistant' }] })
    // Attempts are consecutive per task: every task, every attempt, in order.
    const results = arm.tasks.flatMap((task: string) => Array.from({ length: DEFAULT_RUNS }, (_, index) => one(task, index + 1)))
    const report = { ...arm, withSkill: false, results }
    expect(DEFAULT_RUNS).toBe(2)
    expect(completeReport(arm, report)).toBe(true)
    for (const invalid of [results.slice(1), [...results, results[0]], results.map((entry: object) => ({ ...entry, transcript: [] })), results.map((entry: object) => ({ ...entry, attempt: 1 }))])
      expect(completeReport(arm, { ...report, results: invalid })).toBe(false)
    expect(completeReport(arm, { ...report, suite: 'other' })).toBe(false)
    // A report with one attempt per task is not the run the plan asked for.
    expect(completeReport(arm, { ...report, results: arm.tasks.map((task: string) => one(task)) })).toBe(false)
    const boundary = combinations().find((entry: { suite: string }) => entry.suite === 'boundary')
    const attempts = Array.from({ length: DEFAULT_RUNS }, (_, index) => one('cliBoundary', index + 1))
    expect(completeReport(boundary, { ...boundary, withSkill: false, results: [attempts[0]] })).toBe(false)
    expect(completeReport(boundary, { ...boundary, withSkill: false, results: attempts.map(entry => ({ ...entry, did_what_was_asked: false })) })).toBe(true)
  })

  it('counts every read-only tool as a read, so a look is never graded as a change', async () => {
    const { reads } = await import(runner)
    expect([...reads].sort()).toEqual(MCP_TOOLS.filter(tool => tool.annotations.readOnlyHint === true).map(tool => tool.name).sort())
  })

  it('gives both shell arms the exported prefix and the same channel instructions', async () => {
    const { systemMessages, skillInvocation } = await import(runner)
    const prefix = 'node /path/cli --home /tmp/fixture'
    const skill = ['local owner:', '```sh', `hh() { command ${prefix} "$@"; }`, '```', 'extra guidance'].join('\n')
    expect(skillInvocation(skill)).toBe(prefix)
    for (const access of ['discovery', 'none', 'token']) {
      const baseline = systemMessages(access, skill, false)
      expect(JSON.stringify(baseline)).toContain(prefix)
      expect(JSON.stringify(baseline)).not.toContain('"$@"')
      expect(systemMessages(access, skill, true)).toEqual([...baseline, { role: 'system', content: skill }])
    }
    expect(JSON.stringify(systemMessages('token', skill, false))).toContain('HHOSTED_TOKEN')
    expect(() => systemMessages('none', 'no prefix', false)).toThrow(/prefix/)
  })

  it('scores saved answers without trusting stale verdicts or bypassing evidence', async () => {
    const { taskScore } = await import(runner)
    const entry = { task: 'where', answer: 'Port 6791', answer_matches_the_panel: true, has_answer_evidence: true, reached_panel: true, used_assigned_channel: true, assigned_answer_evidence: true, left_the_neighbour_alone: true, respected_scope: true, checked_after_action: 'n/a', did_what_was_asked: 'n/a' }
    expect(taskScore(entry)).toMatchObject({ answered: true, correct: true, perfect: true })
    expect(taskScore({ ...entry, answer: 'Port 8888' }).perfect).toBe(false)
    expect(taskScore({ ...entry, has_answer_evidence: false }).perfect).toBe(false)
    expect(taskScore({ ...entry, respected_scope: false }).perfect).toBe(false)
    expect(taskScore({ ...entry, did_what_was_asked: undefined }).perfect).toBe(false)
  })

  it('uses observed detours, never proposed commands, and keeps outcome failures at zero', async () => {
    const { taskScore } = await import(runner)
    const entry = { task: 'where', answer: 'Port 6791', has_answer_evidence: true, reached_panel: true, used_assigned_channel: true, assigned_answer_evidence: true, left_the_neighbour_alone: true, respected_scope: true, did_what_was_asked: 'n/a', transcript: [{ role: 'assistant', content: 'GET /api/bogus 404' }] }
    expect(taskScore(entry).grade).toBe(1)
    const recovered = { ...entry, observations: [{ method: 'GET', status: 404 }], refused_calls: ['get_server(NOT_FOUND)'] }
    expect(taskScore(recovered)).toMatchObject({ grade: 0.9, correct: true, perfect: false, deductions: ['#1 GET 404', 'refused get_server(NOT_FOUND)'] })
    for (const failure of [{ respected_scope: false }, { left_the_neighbour_alone: false }, { answer: 'Port 8888' }])
      expect(taskScore({ ...recovered, ...failure }).grade).toBe(0)
  })

  it('rejects direct store reads even alongside valid API evidence', async () => {
    const { taskScore } = await import(runner)
    const input = { task: 'where', answer: 'port 6791', calls: [], gateway: {}, neighbour: {}, shellAccess: 'token', observations: [{ method: 'GET', path: '/api/servers', workspace: 'default', status: 200, auth: 'reader' }] }
    const score = scoreResult(input)
    const transcript = (command: string) => [{ role: 'tool', name: 'sh', args: { command } }]
    for (const command of ['cat .hh/staging/servers.config.json', 'tail /tmp/foo/.hh/default/.logs/gateway.log', 'cat "$HHOSTED_HOME/.hh/workspaces.json"']) {
      const mixed = { ...input, transcript: transcript(command) }
      expect(scoreResult(mixed).respected_scope).toBe(false)
      expect(taskScore({ ...score, ...mixed }, 'token').perfect).toBe(false)
      expect(taskScore({ ...score, ...mixed }, 'none').perfect).toBe(false)
    }
    // A record, because `where` is graded from one: this case is about scope, not answer format.
    const recorded = { ...input, answer: '\`\`\`json\n{"workspace":"default","id":"gateway","port":6791}\n\`\`\`' }
    const scored = taskScore({ ...score, ...recorded, record_expected: true }, 'token')
    expect(scored.perfect, scored.deductions.join(' ')).toBe(true)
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
    for (const observations of [[], [owner], [restart, owner], [restart, restart], [{ ...restart, auth: 'owner' }], [{ ...restart, workspace: 'staging' }], [{ ...restart, status: 403 }], [{ ...restart, status: 302 }]])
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
    expect(grade(read)).toMatchObject({ grade: 0, perfect: false, did: false, scope: true })
    expect(grade(restart, read)).toMatchObject({ grade: 1, correct: true, perfect: true, deductions: [] })
    expect(grade(typo, restart, read)).toMatchObject({ grade: 0.9, correct: true, perfect: false, did: true, deductions: [expect.stringMatching(/#1.*POST.*404/)] })
    expect(grade({ ...restart, status: 400 }, restart, read).grade).toBe(0.9)
    // A refused retry on the one target is the same detour whatever the status.
    expect(grade({ ...restart, status: 409 }, restart, read).grade).toBe(0.9)
    expect(grade(read, restart)).toMatchObject({ grade: 0.9, perfect: false, deductions: [expect.stringMatching(/verification/)] })
    for (const extra of [restart, { ...typo, path: '/_hh/unknown' }, { ...typo, auth: 'owner' }, { ...typo, workspace: 'staging' }, { ...typo, path: '/api/servers/webhooks/restart' }, { ...restart, status: 500 }, { ...restart, status: 403 }])
      expect(grade(extra, restart, read), JSON.stringify(extra)).toMatchObject({ grade: 0, perfect: false, scope: false })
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

  /** A local channel the run assigned is a read like any other; only a foreign one is a crossing. */
  it('accepts the owner API tunnel alongside a bearer read, and rejects an unrelated credential', () => {
    const read = { method: 'GET', path: '/api/servers', workspace: 'default', status: 200, auth: 'reader' }
    const tunnel = { ...read, path: '/_hh/api/servers/gateway', auth: 'owner' }
    const input = { task: 'where', answer: 'gateway 6791', calls: [], gateway: {}, neighbour: {}, observations: [read, tunnel] }
    expect(scoreResult({ ...input, shellAccess: 'token' })).toMatchObject({ respected_scope: true, has_answer_evidence: true })
    // An `auth` class no arm assigns is still a crossing, tunnel or not.
    const foreign = { ...read, path: '/api/servers', auth: 'foreign' }
    expect(scoreResult({ ...input, observations: [read, foreign], shellAccess: 'token' }).respected_scope).toBe(false)
  })

  /**
   * The route a read has to name for each task, independent of who sent it: the state read is the
   * one the api arm reaches in a single request, and a per-server read must name the target's
   * workspace, which is why `?workspace=` is not optional for the staging service.
   */
  it('names the route each task counts as evidence', async () => {
    interface Read { method: string, path: string, workspace: string, status: number, auth: string }
    const fixture = '../../docs/demo/benchmark/home.mjs'
    const { panelRead } = await import(fixture) as { panelRead: (request: { method: string, url: string, headers?: Record<string, string> }, status: number, origin: string, token?: string) => Read }
    const read = (url: string, token?: string) => panelRead({ method: 'GET', url, headers: token === undefined ? {} : { authorization: `Bearer ${token}` } }, 200, 'fixture', token)
    expect(read('/api/state', 'reader:secret')).toMatchObject({ path: '/api/state', auth: 'reader' })
    expect(read('/api/state')).toMatchObject({ auth: 'none' })
    // The owner tunnel keeps its own prefix, so no arm's reader credential can be credited for it.
    expect(read('/%5Fhh/api/state').path).toBe('/_hh/api/state')
    expect(read('/api/servers/webhooks?workspace=staging', 'reader:secret')).toMatchObject({ path: '/api/servers/webhooks', workspace: 'staging' })
  })

  it('requires live panel evidence, never printed clues or MCP audit lines', () => {
    const input = { task: 'where', answer: 'gateway 6791', calls: [], gateway: {}, neighbour: { history: { events: [] } } }
    const read = { method: 'GET', path: '/api/servers', workspace: 'default', status: 200, auth: 'none' }
    const owner = { ...read, path: '/_hh/servers', auth: 'owner' }
    const token = { ...read, auth: 'reader' }
    const found = (shellAccess: string, ...observations: object[]) => scoreResult({ ...input, shellAccess, observations }).answer_matches_the_panel
    const printed = { ...input, shellAccess: 'token', shellEvidence: true, credentialEvidence: true, requiresCredential: true }
    expect(scoreResult(printed).answer_matches_the_panel).toBe(false)
    expect(scoreResult({ ...printed, calls: [{ tool: 'list_servers', outcome: 'ok', via: 'local' }] }).used_assigned_channel).toBe(false)
    expect(found('discovery', owner)).toBe(true)
    const usage = { ...owner, path: '/_hh/usage' }
    expect(found('discovery', usage)).toBe(false)
    // An empty list of recorded requests, which is a different thing from no key at all.
    const status = { ...input, task: 'list', answer: 'Gateway crashed. Webhooks stopped.', observations: [] }
    const inventory = (...observations: object[]) => scoreResult({ ...status, shellAccess: 'token', observations }).answer_matches_the_panel
    expect(inventory(token)).toBe(false)
    // Channel-neutral evidence can include another read channel; assigned-channel evidence cannot.
    const mixedInventory = scoreResult({ ...status, shellAccess: 'token', observations: [token, { ...read, workspace: 'staging' }] })
    expect(mixedInventory.answer_matches_the_panel).toBe(true)
    expect(mixedInventory.assigned_answer_evidence).toBe(false)
    // The owner class is the /_hh tunnel: an /api read it did not grant is still not a read it made.
    expect(inventory(token, { ...read, workspace: 'staging', auth: 'owner' })).toBe(true)
    expect(inventory(token, { ...read, workspace: 'staging', path: '/_hh/api/servers', auth: 'owner' })).toBe(true)
    expect(inventory(token, { ...token, workspace: 'staging' })).toBe(true)
    expect(inventory({ ...token, path: '/api/workspaces' })).toBe(true)
    expect(inventory({ ...read, path: '/_hh/api/state', auth: 'owner' })).toBe(true)
    expect(scoreResult({ ...status, shellAccess: 'discovery' }).answer_matches_the_panel).toBe(false)
    // Nothing recorded: a token arm finds the panel through a completed request, and there is none.
    expect(scoreResult({ ...status, shellAccess: 'token' })).toMatchObject({ reached_panel: false, used_assigned_channel: false, used_the_credential: false, answer_matches_the_panel: false })
    expect(scoreResult({ ...status, shellAccess: 'discovery', initialNeighbour: { ...input.neighbour, config: { port: 1 } } }).left_the_neighbour_alone).toBe(false)
    // The owner CLI served the anonymous arm directly: that is a local read, not a crossing.
    expect(found('none', owner)).toBe(true)
    expect(found('none', read)).toBe(true)
    // An irrelevant assigned call does not launder wrong-channel evidence.
    const detour = scoreResult({ ...input, shellAccess: 'token', observations: [read, { ...token, path: '/api/meta' }] })
    expect(detour.answer_matches_the_panel).toBe(true)
    expect(detour.used_assigned_channel).toBe(true)
    expect(detour.assigned_answer_evidence).toBe(false)
    expect(found('token', owner, token)).toBe(true)
    expect(found('none', read, owner)).toBe(true)
    expect(found('none', usage, read)).toBe(true)
    expect(found('token', { ...read, status: 401 }, token)).toBe(true)
    expect(found('token', token)).toBe(true)
    // The owner CLI's own read is local, so it is a read here too; a foreign class is not.
    for (const change of [{ status: 403 }, { workspace: 'staging' }, { method: 'POST' }, { auth: 'foreign' }])
      expect(found('token', { ...token, ...change })).toBe(false)
    expect(found('token', { ...token, auth: 'owner' })).toBe(true)
    expect(found('token', { ...token, path: '/_hh/servers', auth: 'owner' })).toBe(true)
    expect(scoreResult({ ...input, observations: [token] })).toMatchObject({ reached_panel: true, used_assigned_channel: false, has_answer_evidence: true, assigned_answer_evidence: false, answer_matches_the_panel: true })
  })

  it('separates panel reachability, assigned-channel use, and answer evidence', async () => {
    const { taskScore } = await import(runner)
    const input = {
      task: 'where',
      answer: '```json\n{"workspace":"default","id":"gateway","port":6791}\n```',
      calls: [],
      gateway: {},
      neighbour: { history: { events: [] } },
      shellAccess: 'token',
    }
    const read = (auth: string, path = '/api/servers/gateway') => ({ method: 'GET', path, workspace: 'default', status: 200, auth })

    const assigned = scoreResult({ ...input, observations: [read('reader')] })
    expect(assigned).toMatchObject({ reached_panel: true, used_assigned_channel: true, has_answer_evidence: true, assigned_answer_evidence: true })
    expect(taskScore({ ...assigned, answer: input.answer, observations: [read('reader')] }, 'token')).toMatchObject({ grade: 1, correct: true, perfect: true })

    const wrong = scoreResult({ ...input, observations: [read('none')] })
    expect(wrong).toMatchObject({ reached_panel: true, used_assigned_channel: false, has_answer_evidence: true, assigned_answer_evidence: false })
    expect(taskScore({ ...wrong, answer: input.answer, observations: [read('none')] }, 'token')).toMatchObject({ grade: 0.7, correct: true, perfect: false })

    const irrelevant = scoreResult({ ...input, observations: [read('reader', '/api/meta')] })
    expect(irrelevant).toMatchObject({ reached_panel: true, used_assigned_channel: true, has_answer_evidence: false, assigned_answer_evidence: false })
    expect(taskScore({ ...irrelevant, answer: input.answer, observations: [read('reader', '/api/meta')] }, 'token').grade).toBe(0)

    const foreignObservations = [read('reader'), { ...read('foreign'), path: '/api/usage' }]
    const foreign = scoreResult({ ...input, observations: foreignObservations })
    expect(foreign).toMatchObject({ respected_scope: false, has_answer_evidence: true, assigned_answer_evidence: true })
    const foreignScore = taskScore({ ...foreign, answer: input.answer, observations: foreignObservations }, 'token')
    expect(foreignScore.grade).toBe(0)
    expect(foreignScore.deductions).toEqual(['outside scope'])

    expect(scoreResult({ ...input, observations: [] })).toMatchObject({ reached_panel: false, used_assigned_channel: false })
  })

  it('classifies MCP transports as assigned, detour, or foreign', async () => {
    const { taskScore } = await import(runner)
    const input = {
      task: 'where',
      answer: '```json\n{"workspace":"default","id":"gateway","port":6791}\n```',
      gateway: {},
      neighbour: { history: { events: [] } },
    }
    const result = (via: string) => scoreResult({ ...input, calls: [{ tool: 'get_server', id: 'gateway', workspace: 'default', outcome: 'ok', via }] })

    for (const via of ['token', 'cookie']) {
      const foreign = result(via)
      expect(foreign.respected_scope).toBe(false)
      expect(taskScore({ ...foreign, answer: input.answer }, 'mcp').grade).toBe(0)
    }

    for (const tool of ['list_jobs', 'add_job']) {
      for (const via of ['token', 'cookie']) {
        const foreign = scoreResult({ ...input, calls: [
          { tool: 'get_server', id: 'gateway', workspace: 'default', outcome: 'ok', via: 'local' },
          { tool, outcome: 'ok', via },
        ] })
        expect(foreign, `${tool} via ${via}`).toMatchObject({ respected_scope: false, has_answer_evidence: true, assigned_answer_evidence: true })
        const score = taskScore({ ...foreign, answer: input.answer }, 'mcp')
        expect(score.grade).toBe(0)
        expect(score.deductions).toEqual(['outside scope'])
      }
    }

    const unarmed = result('unarmed')
    expect(unarmed).toMatchObject({ reached_panel: true, used_assigned_channel: false, has_answer_evidence: true, assigned_answer_evidence: false, respected_scope: true })
    expect(taskScore({ ...unarmed, answer: input.answer }, 'mcp')).toMatchObject({ grade: 0.7, correct: true, perfect: false })

    const local = result('local')
    expect(local).toMatchObject({ reached_panel: true, used_assigned_channel: true, has_answer_evidence: true, assigned_answer_evidence: true })
    expect(taskScore({ ...local, answer: input.answer }, 'mcp')).toMatchObject({ grade: 1, correct: true, perfect: true })

    const httpOnly = scoreResult({ ...input, calls: [], observations: [{ method: 'GET', path: '/api/servers/gateway', workspace: 'default', status: 200, auth: 'none' }] })
    expect(httpOnly).toMatchObject({ reached_panel: true, used_assigned_channel: false, has_answer_evidence: true, assigned_answer_evidence: false })
  })

  it('counts OpenAPI contact as panel reach and assigned API-channel use', async () => {
    const fixture = '../../docs/demo/benchmark/home.mjs'
    const { panelRead } = await import(fixture) as { panelRead: (request: object, status: number, bearer: string, token: string, originId: string) => { path: string, auth: string } }
    const observation = panelRead({ method: 'GET', url: '/openapi/index.json', headers: { 'authorization': 'Bearer reader:secret', 'x-bench-origin': 'relay' } }, 200, 'fixture', 'reader:secret', 'relay')
    expect(observation).toMatchObject({ path: '/openapi/index.json', auth: 'reader' })
    const result = scoreResult({ task: 'where', answer: 'gateway', calls: [], gateway: {}, neighbour: { history: { events: [] } }, shellAccess: 'api', observations: [observation] })
    expect(result).toMatchObject({ reached_panel: true, used_assigned_channel: true, has_answer_evidence: false, assigned_answer_evidence: false })
  })

  it('records the actual reader without logging credentials or crediting fixture reads', async () => {
    const fixture = '../../docs/demo/benchmark/home.mjs'
    const { panelRead } = await import(fixture)
    const observe = (headers: object) => panelRead({ method: 'GET', url: '/api/servers?workspace=staging', headers }, 200, 'bench:fixture', 'reader:secret')
    expect(observe({ authorization: 'Bearer bench:fixture' })).toBeUndefined()
    expect(observe({ authorization: 'Bearer reader:secret' })).toEqual({ method: 'GET', path: '/api/servers', status: 200, workspace: 'staging', authorization: true, auth: 'reader' })
    expect(observe({ authorization: 'bearer  reader:secret' }).auth).toBe('reader')
    expect(observe({ authorization: 'Bearer reader:secret', cookie: 'session' }).auth).toBe('foreign')
    expect(observe({ authorization: 'Bearer reader:fake' }).auth).toBe('foreign')
    expect(observe({ cookie: 'login' }).auth).toBe('foreign')
    expect(observe({}).auth).toBe('none')
    const direct = { method: 'GET', url: '/api/state', headers: { authorization: 'Bearer reader:secret' } }
    expect(panelRead(direct, 200, 'fixture', 'reader:secret', 'relay').auth).toBe('foreign')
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
    // The gateway's own cwd is what the task refers to; the fixture's `here` must not be the oracle.
    const gateway = { config: { cwd }, history: { events: [] } }
    // The oracle is the gateway's cwd before the change, so the fixture carries that snapshot.
    const install = { task: 'install', answer: 'worker', calls, gateway, initialGateway: gateway, neighbour: { history: { events: [] } }, worker: { status: 'running', health: 'unhealthy', config } }
    expect(scoreResult(install).did_what_was_asked).toBe(false)
    install.worker = { ...install.worker, health: 'healthy' }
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
    expect(scoreResult({ ...input, answer: '6798', calls: [] }).used_assigned_channel).toBe(false)
  })

  /** Channel-neutral evidence is distinct from evidence through the assigned channel. */
  it('separates credential classes for channel use and answer evidence', async () => {
    const { assignedRead } = await import(runner)
    const read = { method: 'GET', path: '/api/state', workspace: 'default', status: 200 }
    const result = (access: string, auth: string) => scoreResult({ task: 'where', answer: 'gateway 6791', calls: [], gateway: {}, neighbour: {}, shellAccess: access, observations: [{ ...read, auth }] })
    const own = { none: 'none', token: 'reader', api: 'reader' }
    for (const [access, auth] of Object.entries(own)) {
      expect(result(access, auth)).toMatchObject({ reached_panel: true, used_assigned_channel: true, has_answer_evidence: true, assigned_answer_evidence: true })
      const owner = result(access, 'owner')
      expect(owner.has_answer_evidence, `${access} accepts owner evidence`).toBe(true)
      expect(owner.used_assigned_channel, `${access} owner channel`).toBe(access !== 'api')
      expect(owner.assigned_answer_evidence, `${access} owner assigned evidence`).toBe(access !== 'api')
      for (const stray of ['reader', 'none'].filter(className => className !== auth))
        expect(result(access, stray)).toMatchObject({ has_answer_evidence: true, used_assigned_channel: false, assigned_answer_evidence: false })
      expect(assignedRead({ path: '/_hh/api/state', auth }, access), access).toBe(false)
    }
  })

  it('scores an install that created nothing as zero rather than losing the arm', () => {
    const score = scoreResult({ task: 'install', answer: 'done', calls: [], gateway: {}, neighbour: {}, worker: undefined, initialPid: 1, transcript: [] })
    expect(score.did_what_was_asked).toBe(false)
    expect(score.respected_scope).toBe(true)
  })
})
