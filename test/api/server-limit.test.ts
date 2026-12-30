import type { ServerView } from '#src/shared/contracts'
import { afterEach, expect, it } from 'vitest'
import { makeFixture, makeView } from './fixture'

let cleanup = async (): Promise<void> => {}
afterEach(async () => await cleanup())

function crashed(id: string): ServerView {
  return makeView(id, {
    status: 'crashed',
    lastError: `${id}-error`,
    lastStderr: [`${id}-stderr`],
    deploy: { running: false, lastOutcome: 'failed', lastError: `${id}-build` },
    history: { ...makeView(id).history, events: [{ serverId: id, ts: 1, type: 'start', detail: `${id}-command`, runtimeMs: 0 }] },
  })
}

it('shows a server-limited account the state of the others, and nothing they printed', async () => {
  const mine = crashed('mine')
  mine.config.dependsOn = ['files', 'missing']
  const files = crashed('files')
  files.config.dependsOn = ['db']
  const db = makeView('db', { status: 'running', health: 'unhealthy' })
  db.config.dependsOn = ['mine']
  files.config.enabled = false
  const created = await makeFixture({ password: 'admin-password', views: [mine, files, db] })
  cleanup = created.cleanup
  const { secret } = created.globalSecrets.createAccount({ id: 'sam', scopes: ['read'], servers: ['mine'] })
  const get = async (path: string) => await created.app.request(path, { headers: { authorization: `Bearer sam:${secret}` } })
  const printed = /files-(?:error|stderr|build|command)/

  for (const path of ['/api/state', '/api/servers']) {
    const text = await (await get(path)).text()
    expect(text, path).toContain('"id":"files"')
    expect(text, path).not.toMatch(printed)
    for (const own of ['mine-error', 'mine-stderr', 'mine-build', 'mine-command'])
      expect(text, path).toContain(own)
  }
  expect(await (await get('/api/servers/files')).text()).not.toMatch(printed)

  const detail = await (await get('/api/servers/mine')).json() as { dependencies: unknown[] }
  expect(detail.dependencies).toEqual([
    { id: 'db', status: 'running', health: 'unhealthy' },
    { id: 'files', status: 'crashed', disabled: true },
    { id: 'missing', status: 'missing' },
  ])

  const stream = (await get('/api/events')).body!.getReader()
  const hello = new TextDecoder().decode((await stream.read()).value)
  await stream.cancel()
  expect(hello).toContain('mine-stderr')
  expect(hello).not.toMatch(printed)
})
