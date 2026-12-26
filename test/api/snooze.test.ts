import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0)) await created.cleanup()
})

async function setup() {
  const created = await makeFixture({ password: 'admin-password', servers: [{ id: 'web', command: 'node' }, { id: 'db', command: 'node' }] })
  fixtures.push(created)
  const { secret } = created.globalSecrets.createAccount({ id: 'operator', scopes: ['lifecycle'], servers: ['web'] })
  return async (method: string, path: string, body?: unknown, as = `operator:${secret}`) => {
    const answer = await created.app.request(path, { method, headers: { 'authorization': `Bearer ${as}`, 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: answer.status, body: await answer.json() as any }
  }
}

describe('snoozing over the API', () => {
  it('answers when it ends, a week away at most, and only for a server the account may act on', async () => {
    const call = await setup()
    const before = Date.now()
    const { status, body } = await call('POST', '/api/servers/web/snooze', { minutes: 60 })
    expect(status).toBe(200)
    expect(body.until).toBeGreaterThanOrEqual(before + 3_600_000)
    for (const minutes of [0, 10_081, 1.5])
      expect((await call('POST', '/api/servers/web/snooze', { minutes })).status).toBe(400)
    expect((await call('POST', '/api/servers/db/snooze', { minutes: 5 })).status).toBe(403)
    expect((await call('DELETE', '/api/servers/web/snooze')).body).toEqual({ ok: true })
  })

  it('takes quiet hours in the settings, refuses equal ends, and null switches them off', async () => {
    const created = await makeFixture({ password: 'admin-password' })
    fixtures.push(created)
    const { secret } = created.globalSecrets.createAccount({ id: 'cfg', scopes: ['config'] })
    const patch = async (quietHours: unknown) => (await created.app.request('/api/settings/workspace', { method: 'PATCH', headers: { 'authorization': `Bearer cfg:${secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ notifications: { quietHours } }) })).status
    expect(await patch({ from: '22:00', to: '07:00' })).toBe(200)
    expect(created.store.notifications.quietHours).toEqual({ from: '22:00', to: '07:00' })
    for (const bad of [{ from: '22:00', to: '22:00' }, { from: '24:00', to: '07:00' }, { from: '9:00', to: '10:00' }, { from: '22:00' }])
      expect(await patch(bad)).toBe(400)
    expect(await patch(null)).toBe(200)
    expect(created.store.notifications.quietHours).toBeUndefined()
  })
})
