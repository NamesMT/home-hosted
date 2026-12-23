import type { ApiTokenScope } from '#src/config/secrets'
import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

const fixtures: Fixture[] = []

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function app(password?: string): Promise<Fixture> {
  const created = await makeFixture({ workspaces: [{ id: 'lab' }], ...(password === undefined ? {} : { password }) })
  fixtures.push(created)
  return created
}

async function save(created: Fixture, offsite: Record<string, unknown>, headers: Record<string, string> = {}): Promise<Response> {
  return await created.app.request('/api/settings', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify({ backups: { offsite } }),
  })
}

const GOOD = { enabled: true, command: 'rclone', args: ['copy', '{archive}', 'remote:backups'] }

describe('the off-site copy setting', () => {
  it('merges key by key, and answers with every field', async () => {
    const created = await app()
    expect((await save(created, GOOD)).status).toBe(200)
    expect((await save(created, { timeoutMs: 60_000 })).status).toBe(200)
    expect((await save(created, { verify: { command: 'rclone', args: ['hashsum', 'sha256', 'remote:backups/{name}'] } })).status).toBe(200)
    expect((await save(created, { verify: { expectSha256: true } })).status, 'one key keeps the others').toBe(200)
    const view = await (await created.app.request('/api/settings')).json() as { backups: { offsite: unknown, copies: unknown } }
    expect(view.backups.offsite).toMatchObject({ ...GOOD, timeoutMs: 60_000, allowUnencrypted: false, verify: { command: 'rclone', expectSha256: true } })
    expect(view.backups.copies).toEqual({})
  })

  it('refuses one that cannot send the archive, and leaves the saved one alone', async () => {
    const created = await app()
    await save(created, GOOD)
    for (const bad of [{ command: '' }, { args: ['copy', '/srv/backups', 'remote:'] }, { timeoutMs: 5 }, { verify: { expectSha256: true } }, { env: { TOKEN: 'x' } }])
      expect((await save(created, bad)).status, JSON.stringify(bad)).toBe(400)
    expect(created.settings.backups.offsite).toMatchObject(GOOD)
  })

  it('is open only to an account that may already run commands on the whole panel', async () => {
    const created = await app('correct-horse-battery')
    const as = (id: string, scopes: ApiTokenScope[], workspaces?: string[]): Record<string, string> => {
      const { secret } = created.globalSecrets.createAccount({ id, scopes, ...(workspaces === undefined ? {} : { workspaces }) })
      return { authorization: `Bearer ${id}:${secret}` }
    }
    for (const headers of [as('reader', ['read', 'logs', 'lifecycle', 'proxy']), as('lab', ['config'], ['lab']), as('lab-admin', ['admin'], ['lab'])]) {
      const response = await save(created, GOOD, headers)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
    }
    expect(created.settings.backups.offsite).toBeUndefined()
    expect((await save(created, GOOD, as('ops', ['config']))).status).toBe(200)
  })
})
