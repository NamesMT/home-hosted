import { describe, expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, runCli, routes, writeRuntime } = await cliPanelFixture()

const healthz = { status: 503, body: { status: 'degraded', authRequired: false, defaultWorkspaceId: 'default', servers: { total: 2, running: 1 } } }
const usage = { body: { servers: [{ id: 'web', workspaceId: 'default', status: 'crashed', label: 'web' }] } }

describe('status --json, by what the panel can answer', () => {
  it('starts with every entry and problem, exits 0 while degraded, and leaves `servers` alone', async () => {
    const { url } = await routes({
      '/healthz': healthz,
      '/_hh/api/state': { body: { workspaces: [
        { id: 'default', servers: [{ id: 'web', status: 'running', health: 'healthy', lastError: null }] },
        { id: 'media', configError: 'unexpected token', servers: [{ id: 'web', status: 'crashed', health: 'unknown', lastError: 'exited' }] },
      ] } },
    })
    writeRuntime(url)
    const result = await runCli(['status', '--json'])
    expect(result.status, result.stderr).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(Object.keys(parsed).slice(0, 2)).toEqual(['entries', 'problems'])
    expect(parsed.entries).toEqual([
      { workspaceId: 'default', id: 'web', status: 'running', health: 'healthy' },
      { workspaceId: 'media', id: 'web', status: 'crashed', health: 'unknown', attention: true, lastError: 'exited' },
    ])
    expect(parsed.problems).toEqual([{ kind: 'config', workspaceId: 'media', message: 'unexpected token' }])
    expect(parsed.servers).toEqual({ total: 2, running: 1 })
  })

  it.each([
    ['no such route', undefined],
    ['200 with another shape', { body: { hello: 1 } }],
  ])('falls back to the usage route for an older panel (%s), without claiming no problems', async (_name, state) => {
    const { url } = await routes({ '/healthz': healthz, '/_hh/usage': usage, ...(state === undefined ? {} : { '/_hh/api/state': state }) })
    writeRuntime(url)
    const parsed = JSON.parse((await runCli(['status', '--json'])).stdout)
    expect(parsed.entries).toEqual([{ workspaceId: 'default', id: 'web', status: 'crashed', attention: true }])
    expect(parsed).not.toHaveProperty('problems')
  })

  it('omits both keys when neither route answers', async () => {
    const { url } = await routes({ '/healthz': healthz })
    writeRuntime(url)
    const result = await runCli(['status', '--json'])
    expect(result.status, result.stderr).toBe(0)
    const parsed = JSON.parse(result.stdout)
    expect(parsed.running).toBe(true)
    expect(parsed).not.toHaveProperty('entries')
    expect(parsed).not.toHaveProperty('problems')
  })
})

it('keeps older restart warnings without guessing shutdown impact', async () => {
  const { url } = await routes({
    '/healthz': healthz,
    '/_hh/api/state': { body: { workspaces: [
      { id: 'default', servers: [{ id: 'web', status: 'running', restartRequired: true, config: { command: 'private' } }] },
    ] } },
  })
  writeRuntime(url)
  const result = await runCli(['status', '--upgrade'])
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).entries).toEqual([{ id: 'web', workspaceId: 'default', status: 'running', restartRequired: true }])
})

it('filters duplicate ids and problems in compact status and upgrade reports', async () => {
  const { url } = await routes({
    '/healthz': healthz,
    '/_hh/api/state': { body: { workspaces: [
      { id: 'default', servers: [{ id: 'web', status: 'running' }] },
      {
        id: 'media',
        configError: 'invalid',
        jobs: [{ id: 'web', problem: 'bad job' }],
        servers: [{ id: 'web', status: 'crashed' }, { id: 'db', status: 'running' }],
      },
      { id: 'old', servers: [], orphans: [{ serverId: 'web', pid: 42, startedAt: null }] },
    ] } },
  })
  writeRuntime(url)
  const read = async (...flags: string[]) => {
    const result = await runCli(['status', ...flags])
    expect(result.status, result.stderr).toBe(0)
    return JSON.parse(result.stdout)
  }
  const both = await read('--server', 'web')
  expect(both.entries.map((row: { workspaceId: string }) => row.workspaceId)).toEqual(['default', 'media'])
  expect(both).not.toHaveProperty('logsDir')
  expect(both.problems).toMatchObject([
    { kind: 'config', workspaceId: 'media', message: 'invalid' },
    { kind: 'orphan', workspaceId: 'old', id: 'web' },
  ])
  expect(both.home).toBe(home)
  expect(await read('-w', 'media', '--attention')).toMatchObject({
    inventoryAvailable: true,
    entries: [{ id: 'web', attention: true }],
    problems: [{ kind: 'config', workspaceId: 'media' }, { kind: 'job-broken', id: 'web' }],
  })
  expect(await read('--upgrade', '--workspace', 'default', '--server', 'web')).toMatchObject({
    home,
    entries: [{ workspaceId: 'default', id: 'web' }],
    problems: [],
    comparison: expect.any(String),
  })
  expect(await read('--server', 'missing')).toMatchObject({ inventoryAvailable: true, entries: [], problems: [{ kind: 'config', workspaceId: 'media' }] })
})

it.each([
  ['--server', 'web', '--server=db'],
  ['-w', 'media', '--workspace', 'default'],
])('refuses repeated status selectors starting with %s', async (...flags) => {
  const result = await runCli(['status', ...flags])
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('at most one')
})

it.each([
  ['ok', 200, '0.30.4', 'verified'],
  ['degraded', 503, '0.30.4', 'degraded'],
  ['ok', 200, '0.30.3', 'version-mismatch'],
  ['ok', 500, '0.30.4', 'unavailable'],
  ['unexpected', 200, '0.30.4', 'unavailable'],
] as const)('verifies a running release with health %s HTTP %i and version %s', async (status, http, version, expected) => {
  const { url, asked } = await routes({
    '/healthz': { status: http, body: { status } },
    '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: [] }] } },
  })
  writeRuntime(url, version)
  const result = await runCli(['status', '--upgrade', '--verify-version', '0.30.4'])
  expect(result.status).toBe(expected === 'verified' ? 0 : 1)
  expect(JSON.parse(result.stdout).verification).toEqual({ expected: '0.30.4', result: expected })
  expect(asked.every(request => request.startsWith('GET '))).toBe(true)
})

it('will not verify a matching version without a full inventory', async () => {
  const { url } = await routes({ '/healthz': { body: { status: 'ok' } }, '/_hh/usage': usage })
  writeRuntime(url, '0.30.4')
  const result = await runCli(['status', '--upgrade', '--verify-version', '0.30.4'])
  expect(result.status).toBe(1)
  expect(JSON.parse(result.stdout).verification.result).toBe('unavailable')
})

it.each([null, { id: 'second' }, { id: 'second', servers: [{}] }])('rejects partial inventory with %j during verification', async (invalid) => {
  const { url } = await routes({
    '/healthz': { body: { status: 'ok' } },
    '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: [] }, invalid] } },
  })
  writeRuntime(url, '0.30.4')
  const focused = await runCli(['status', '--server', 'web'])
  expect(JSON.parse(focused.stdout).inventoryAvailable).toBe(false)
  const result = await runCli(['status', '--upgrade', '--verify-version', '0.30.4'])
  expect(result.status).toBe(1)
  expect(JSON.parse(result.stdout).verification.result).toBe('unavailable')
})

it('shows stopping dependencies through retained services before filtering and within the same workspace', async () => {
  const workspace = (id: string, action: string) => ({
    id,
    servers: [
      { id: 'db', panelStopAction: action, config: { dependsOn: ['web'] } },
      { id: 'api', panelStopAction: 'leave-running', config: { dependsOn: ['db'] } },
      { id: 'web', panelStopAction: 'leave-running', config: { dependsOn: ['api', 'db'], command: 'private' } },
    ],
  })
  const { url } = await routes({
    '/healthz': healthz,
    '/_hh/api/state': { body: { workspaces: [workspace('default', 'stop'), workspace('media', 'leave-running')] } },
  })
  writeRuntime(url)
  const result = await runCli(['status', '--upgrade', '--server', 'web'])
  expect(result.status).toBe(0)
  const { entries } = JSON.parse(result.stdout)
  expect(entries).toHaveLength(2)
  expect(entries[0]).toMatchObject({ workspaceId: 'default', id: 'web', stoppingDependencies: ['db'] })
  expect(entries[1]).not.toHaveProperty('stoppingDependencies')
  expect(result.stdout).not.toContain('private')
})
