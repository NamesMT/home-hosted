import type { ApiTokenScope } from '#src/config/secrets'
import type { Fixture } from './fixture'
import fs from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

const PASSWORD = 'correct-horse-staple'
const fixtures: Fixture[] = []

async function app(password?: string): Promise<Fixture> {
  const created = await makeFixture({ workspaces: [{ id: 'lab' }], ...(password === undefined ? {} : { password }) })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function send(created: Fixture, method: string, url: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  return await created.app.request(url, {
    method,
    headers: { 'content-type': 'application/json', ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function mint(created: Fixture, id: string, scopes: ApiTokenScope[], workspaces?: string[]): Record<string, string> {
  const { secret } = created.globalSecrets.createAccount({ id, scopes, ...(workspaces === undefined ? {} : { workspaces }) })
  return { authorization: `Bearer ${id}:${secret}` }
}

describe('the backup password routes', () => {
  it('stores and clears it, and only ever answers whether it is set', async () => {
    const created = await app()
    const refused = await send(created, 'PATCH', '/api/settings', { backups: { schedule: { encrypt: true } } })
    expect(refused.status, 'no password yet').toBe(400)

    const stored = await send(created, 'PUT', '/api/settings/backup-password', { password: PASSWORD })
    expect(stored.status).toBe(200)
    expect(await stored.json()).toEqual({ ok: true })
    expect(created.globalSecrets.backupPassword).toBe(PASSWORD)

    expect((await send(created, 'PATCH', '/api/settings', { backups: { schedule: { encrypt: true } } })).status).toBe(200)
    for (const url of ['/api/settings', '/api/state', '/api/backups', '/api/metrics']) {
      const text = await (await created.app.request(url)).text()
      expect(text, url).not.toContain(PASSWORD)
    }
    expect(await (await created.app.request('/api/settings')).json()).toMatchObject({ backups: { schedulePasswordSet: true, schedule: { encrypt: true } } })
    expect(fs.readFileSync(created.settings.path, 'utf8')).not.toContain(PASSWORD)

    const inUse = await send(created, 'DELETE', '/api/settings/backup-password')
    expect(inUse.status).toBe(409)
    expect(await inUse.json()).toMatchObject({ code: 'BACKUP_PASSWORD_IN_USE' })

    await send(created, 'PATCH', '/api/settings', { backups: { schedule: { encrypt: false } } })
    expect((await send(created, 'DELETE', '/api/settings/backup-password')).status).toBe(200)
    expect(created.globalSecrets.backupPasswordSet).toBe(false)
  })

  it('keeps the backup policy and the temperature command from an account limited to a workspace', async () => {
    const created = await app('correct-horse-battery')
    const lab = mint(created, 'lab', ['config'], ['lab'])
    const patch = async (body: unknown, headers: Record<string, string>): Promise<number> => (await send(created, 'PATCH', '/api/settings', body, headers)).status
    expect(await patch({ host: { tempCommand: 'id' } }, lab)).toBe(403)
    expect(await patch({ backups: { includePaths: ['/etc'] } }, lab)).toBe(403)
    expect((await send(created, 'DELETE', '/api/host/temperature', undefined, lab)).status).toBe(403)
    expect(await patch({ host: { diskUsedPercent: 80 } }, lab)).toBe(200)
    expect(await patch({ host: { tempCommand: 'echo 40' }, backups: { keep: 3 } }, mint(created, 'whole', ['config']))).toBe(200)
  })

  it('is closed to an account without config, and to one limited to a workspace', async () => {
    const created = await app('correct-horse-battery')
    created.globalSecrets.setBackupPassword(PASSWORD)
    for (const headers of [mint(created, 'reader', ['read', 'lifecycle']), mint(created, 'lab', ['config'], ['lab'])]) {
      expect((await send(created, 'PUT', '/api/settings/backup-password', { password: 'mine' }, headers)).status).toBe(403)
      expect((await send(created, 'DELETE', '/api/settings/backup-password', undefined, headers)).status).toBe(403)
      expect((await send(created, 'PATCH', '/api/settings', { backups: { schedule: { encrypt: false } } }, headers)).status).toBe(403)
    }
    expect(created.globalSecrets.backupPassword).toBe(PASSWORD)
    const whole = mint(created, 'whole', ['config'])
    expect((await send(created, 'PUT', '/api/settings/backup-password', { password: 'mine' }, whole)).status).toBe(200)
  })
})
