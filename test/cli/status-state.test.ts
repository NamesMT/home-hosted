import { describe, expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { runCli, routes, writeRuntime } = await cliPanelFixture()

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
