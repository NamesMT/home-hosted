import type { Fixture } from '../api/fixture'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { makeFixture } from '../api/fixture'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { serveApp } from '../support/serve-app'

const { home, runCli, servers, writeRuntime, routes } = await cliPanelFixture()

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

it('edits panel settings through the live API', async () => {
  await panel()
  const saved = await runCli(['settings', 'set', 'host.diskUsedPercent=42'])
  expect(saved.status, saved.stderr).toBe(0)
  const file = path.join(home, 'patch.json')
  fs.writeFileSync(file, JSON.stringify({ control: { allowedHosts: ['evox1'] } }))
  const patched = await runCli(['settings', 'patch', '--file', file])
  expect(patched.status, patched.stderr).toBe(0)
  const shown = await runCli(['settings', 'show', '--json'])
  expect(JSON.parse(shown.stdout).control.allowedHosts).toEqual(['evox1'])
  expect(JSON.parse(shown.stdout).host.diskUsedPercent).toBe(42)
  expect((await runCli(['settings', 'set', 'host.diskUsedPercent=-1'])).status).toBe(1)
})

it('filters before limiting, omits values, and flags later edits on the same setting', async () => {
  const { app } = await panel()
  for (const port of [4000, 5000]) {
    const response = await app.request('/api/servers/web?workspace=media', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ port }),
    })
    expect(response.status).toBe(200)
  }
  const added = await app.request('/api/servers?workspace=media', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'web2', command: 'node', args: ['private-value'] }),
  })
  expect(added.status).toBe(201)
  const list = async (id: string) => {
    const result = await runCli(['history', 'ls', '--server', id, '-w', 'media', '--limit', '2'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain('private-value')
    return JSON.parse(result.stdout).changes
  }
  const web = await list('web')
  expect(web).toMatchObject([
    { paths: ['servers.web.port'], changedSince: [], removesOnUndo: [] },
    { paths: ['servers.web.port'], changedSince: ['servers.web.port'] },
  ])
  expect(web[0]).not.toHaveProperty('changes')
  expect(await list('web2')).toMatchObject([{ removesOnUndo: ['servers.web2'] }])
})

it('never posts a conflicting undo, even with --yes', async () => {
  const fake = await routes({ '/_hh/api/config-history': { body: { changes: [{ id: 'old', changedSince: ['servers.web.port'] }] } } })
  writeRuntime(fake.url)
  const result = await runCli(['history', 'undo', 'old', '--yes'])
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('changed again since')
  expect(fake.asked).toEqual(['GET /_hh/api/config-history'])
})

it('filters by effective changes inside a reordered list and warns about removals', async () => {
  const web = { id: 'web', command: 'node' }
  const db = { id: 'db', command: 'node' }
  const common = { actor: 'user', via: 'file', file: 'servers', at: Date.now(), changedSince: [] }
  const changes = [
    { ...common, id: 'mixed', changes: [{ path: 'servers', before: [web, db], after: [{ ...db, port: 5001 }, web, { id: 'new', command: 'node' }] }] },
    { ...common, id: 'older', changes: [{ path: 'servers.web.port', before: 5000 }] },
  ]
  const fake = await routes({ '/_hh/api/config-history': { body: { changes } } })
  writeRuntime(fake.url)
  const list = async (id: string) => JSON.parse((await runCli(['history', 'ls', '--server', id, '-w', 'media', '--limit', '1'])).stdout).changes
  expect(await list('web')).toMatchObject([{ id: 'older' }])
  expect(await list('db')).toMatchObject([{ id: 'mixed', wholeList: true, paths: ['servers.db.port', 'servers.new'], removesOnUndo: ['servers.new'] }])
  const unconfirmed = await runCli(['history', 'undo', 'mixed', '-w', 'media'])
  expect(unconfirmed.stderr).toContain('This removes servers.new')
})
