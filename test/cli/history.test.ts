import type { Fixture } from '../api/fixture'
import { afterEach, expect, it } from 'vitest'
import { makeFixture } from '../api/fixture'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { serveApp } from '../support/serve-app'

const { runCli, servers, writeRuntime } = await cliPanelFixture()

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function panel(): Promise<Fixture> {
  const created = await makeFixture({ workspaces: [{ id: 'media', servers: [{ id: 'web', command: 'node', port: 3000 }] }] })
  fixtures.push(created)
  writeRuntime(await serveApp(created.app, servers))
  return created
}

it('lists what changed and takes one change back, once confirmed', async () => {
  const { app, workspaces } = await panel()
  const { store } = workspaces.get('media')!
  const edited = await app.request('/api/servers/web?workspace=media', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: '{"port":4000}' })
  expect(edited.status).toBe(200)

  const listed = await runCli(['history', 'ls', '-w', 'media'])
  expect(listed.stdout).toContain('servers.web.port: 3000 → 4000')
  expect(listed.stdout).toContain('API, no sign-in')
  const { changes } = JSON.parse((await runCli(['history', 'ls', '-w', 'media', '--json'])).stdout) as { changes: Array<{ id: string }> }
  const { id } = changes[0]!

  const unasked = await runCli(['history', 'undo', id, '-w', 'media'])
  expect(unasked.status).toBe(1)
  expect(unasked.stderr).toContain('--yes')
  expect(store.getServer('web')!.port).toBe(4000)

  const undone = await runCli(['history', 'undo', id, '-w', 'media', '--yes'])
  expect(undone.status, undone.stderr).toBe(0)
  expect(store.getServer('web')!.port).toBe(3000)

  const again = await runCli(['history', 'undo', id, '-w', 'media', '--yes'])
  expect(again.status).toBe(1)
  expect(again.stderr).toContain('changed again since')
})

it('reads the panel-wide changes, and refuses what it cannot find', async () => {
  const { settings } = await panel()
  settings.updateHost({ diskUsedPercent: 40 })
  const listed = await runCli(['history', 'ls', '--panel'])
  expect(listed.stdout).toContain('host.diskUsedPercent')
  expect(listed.stdout).toContain('the panel')
  for (const [args, message] of [
    [['undo', 'nope', '--panel', '--yes'], 'no change here has the id "nope"'],
    [['undo'], 'which change?'],
    [['ls', '--panel', '-w', 'media'], 'takes no --workspace'],
    [['ls', '--limit', '0'], '--limit needs'],
  ] as const) {
    const refused = await runCli(['history', ...args])
    expect(refused.status, args.join(' ')).toBe(1)
    expect(refused.stderr).toContain(message)
  }
})
