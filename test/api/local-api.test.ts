import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture, makeView } from './fixture'

/**
 * `/_hh/api/*`: the CLI reaches the real `/api` route through the local channel, so a password-armed
 * panel's own validation and refusals apply, and nothing else gets in.
 */
const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function fixture(): Promise<Fixture> {
  const config = { id: 'web', command: 'node', env: { A: '1' } }
  const created = await makeFixture({ password: 'a-long-enough-password', servers: [config], views: [makeView('web', { config: config as never })] })
  fixtures.push(created)
  return created
}

const local = { 'x-home-hosted-token': 'runtime-token', 'content-type': 'application/json' }

describe('the local API channel, /_hh/api/*', () => {
  it('refuses a wrong token, and the API itself stays closed without a session', async () => {
    const created = await fixture()
    expect((await created.app.request('/_hh/api/servers/web', { headers: { 'x-home-hosted-token': 'wrong' } })).status).toBe(403)
    expect((await created.app.request('/_hh/api/servers/web')).status).toBe(403)
    expect((await created.app.request('/api/servers/web')).status).toBe(401)
  })

  it('reads, patches and removes through the API route, with its validation', async () => {
    const created = await fixture()
    const read = await created.app.request('/_hh/api/servers/web', { headers: local })
    expect(read.status).toBe(200)
    expect(await read.json()).toMatchObject({ server: { config: { id: 'web', env: { A: '1' } } } })

    const patched = await created.app.request('/_hh/api/servers/web', { method: 'PATCH', headers: local, body: JSON.stringify({ env: { A: '1', B: '2' }, port: 6893 }) })
    expect(patched.status).toBe(200)
    expect(created.store.getServer('web')).toMatchObject({ env: { A: '1', B: '2' }, port: 6893 })

    const invalid = await created.app.request('/_hh/api/servers/web', { method: 'PATCH', headers: local, body: JSON.stringify({ nope: 1 }) })
    expect(invalid.status).toBe(400)

    const removed = await created.app.request('/_hh/api/servers/web', { method: 'DELETE', headers: local })
    expect(removed.status).toBe(200)
    expect(created.store.getServer('web')).toBeUndefined()
  })

  it('routes on the path the router matched, and forwards the raw body and its headers', async () => {
    const created = await fixture()
    expect((await created.app.request('/%5Fhh/api/servers/web', { headers: local })).status).toBe(200)
    const patched = await created.app.request('/_hh/api/servers/web', { method: 'PATCH', headers: local, body: new TextEncoder().encode(JSON.stringify({ label: 'Wéb' })) })
    expect(patched.status).toBe(200)
    expect(created.store.getServer('web')).toMatchObject({ label: 'Wéb' })
  })

  it('names the missing /api route, not the channel, so the CLI can tell an old panel apart', async () => {
    const created = await fixture()
    const missing = await created.app.request('/_hh/api/nothing-here', { headers: local })
    expect(missing.status).toBe(404)
    const body = await missing.json() as { message: string }
    expect(body.message).toContain('/api/nothing-here')
    expect(body.message).not.toContain('/_hh/api/')
  })
})
