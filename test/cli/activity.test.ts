import { expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { runCli, routes, writeRuntime } = await cliPanelFixture()

it('scopes audit and process events before limiting without guessing a historical default', async () => {
  const edit = { at: new Date(100).toISOString(), action: 'PATCH /api/servers/:id', workspace: 'media', id: 'web', fields: ['port'], outcome: 'ok' }
  const other = { ...edit, at: new Date(300).toISOString(), fields: ['unrelated'] }
  const server = (ts: number) => ({ id: 'web', history: { events: [{ type: 'unhealthy', ts, detail: 'private' }] } })
  const panel = await routes({
    '/_hh/api/audit': { body: { entries: [
      { ...other, workspace: 'default' },
      { ...other, workspace: undefined },
      { ...other, id: 'db' },
      { ...other, action: 'PATCH /api/jobs/:id' },
      edit,
    ] } },
    '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: [server(400)] }, { id: 'media', servers: [server(200)] }] } },
  })
  writeRuntime(panel.url)
  const result = await runCli(['activity', '--server', 'media/web', '--limit', '2'])
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({
    workspaceId: 'media',
    id: 'web',
    auditRecordsScanned: 5,
    entries: [{ event: 'unhealthy', ts: 200 }, { fields: ['port'], ts: 100 }],
  })
  expect(result.stdout).not.toContain('private')
  expect(panel.asked).toContain('GET /_hh/api/audit?limit=1000')
})

it('requires an explicit workspace when filtering activity', async () => {
  const result = await runCli(['activity', '--server', 'web'])
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('--server <workspace>/<id>')
})

it('includes CLI actions and refused requests even without process events', async () => {
  const actions = ['POST /_hh/servers', 'POST /api/servers', 'POST /_hh/servers/:id/start', 'PUT /_hh/servers/secrets/:id', 'cli import', 'cli secret (server)']
  const entries = [...actions, 'cli secret (job)', 'POST /_hh/jobs/:id/run'].map(action => ({
    at: new Date(100).toISOString(),
    workspace: 'media',
    id: 'web',
    action,
    outcome: 'refused',
  }))
  const panel = await routes({
    '/_hh/api/audit': { body: { entries } },
    '/_hh/api/state': { body: { workspaces: [] } },
  })
  writeRuntime(panel.url)
  const result = await runCli(['activity', '--server', 'media/web'])
  expect(JSON.parse(result.stdout).entries.map((entry: { action: string }) => entry.action)).toEqual(actions)
})
