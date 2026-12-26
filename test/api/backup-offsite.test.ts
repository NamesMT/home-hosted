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
  it('stays with the whole panel: an account limited to servers does not see it', async () => {
    const created = await app('admin-password')
    const owner = created.globalSecrets.createAccount({ id: 'owner', scopes: ['admin', 'config', 'read'] })
    expect((await save(created, GOOD, { authorization: `Bearer owner:${owner.secret}` })).status).toBe(200)
    const { secret } = created.globalSecrets.createAccount({ id: 'sam', scopes: ['read'], servers: ['a'] })
    const headers = { authorization: `Bearer sam:${secret}` }
    for (const path of ['/api/settings', '/api/state'])
      expect(JSON.stringify(await (await created.app.request(path, { headers })).json()), path).not.toContain('rclone')
  })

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

  it('shows a workspace-limited account whether copies work, not the command or what it printed', async () => {
    const created = await app('correct-horse-battery')
    const as = (id: string, workspaces?: string[]): Record<string, string> => {
      const { secret } = created.globalSecrets.createAccount({ id, scopes: ['read'], ...(workspaces === undefined ? {} : { workspaces }) })
      return { authorization: `Bearer ${id}:${secret}` }
    }
    created.settings.updateBackups({ offsite: { enabled: true, command: process.execPath, args: ['-e', 'console.error("PRINTED"); process.exit(1)', '{archive}', 'ARGUMENT'], allowUnencrypted: true } })
    await created.backups.create({ automatic: true })
    await created.backups.copiesIdle()
    const limited = as('lab', ['lab'])
    const whole = as('reader')
    for (const url of ['/api/settings', '/api/state']) {
      const cut = await (await created.app.request(url, { headers: limited })).text()
      expect(cut, url).not.toMatch(/PRINTED|ARGUMENT/)
      const { backups } = JSON.parse(cut) as { backups: Record<string, unknown> }
      expect(backups, url).not.toHaveProperty('offsite')
      expect(backups.copies, url).toMatchObject({ last: { status: 'failed' }, failing: { since: expect.any(Number) } })
      expect(await (await created.app.request(url, { headers: whole })).text(), url).toMatch(/PRINTED/)
    }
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

describe('sending an archive again', () => {
  it('copies it in the background, and says why it cannot', async () => {
    const created = await app()
    const copy = (name: string) => created.app.request(`/api/backups/${name}/copy`, { method: 'POST' })
    const { file } = await created.backups.create({})
    const off = await copy(file!.name)
    expect([off.status, await off.json()]).toMatchObject([409, { code: 'OFFSITE_UNAVAILABLE' }])

    created.settings.updateBackups({ offsite: { enabled: true, command: process.execPath, args: ['-e', '', '{archive}'], allowUnencrypted: true } })
    expect((await copy('nope.zip')).status).toBe(404)
    expect((await copy(file!.name)).status).toBe(202)
    expect((await copy(file!.name)).status, 'one at a time').toBe(409)
    await created.backups.copiesIdle()
    expect(created.backups.list()[0]!.copy).toMatchObject({ status: 'copied' })
  })

  it('clears the alert only for the newest automatic archive', async () => {
    const created = await app()
    const use = (code: string): void => {
      created.settings.updateBackups({ offsite: { enabled: true, command: process.execPath, args: ['-e', code, '{archive}'], allowUnencrypted: true } })
    }
    use('process.exit(1)')
    const older = (await created.backups.create({ automatic: true })).file!.name
    await created.backups.copiesIdle()
    const newest = (await created.backups.create({ automatic: true })).file!.name
    await created.backups.copiesIdle()
    use('')
    await created.backups.copyNow(older)
    await created.backups.copiesIdle()
    expect(created.backups.view().copies?.failing).toBeDefined()
    await created.backups.copyNow(newest)
    await created.backups.copiesIdle()
    expect(created.backups.view().copies?.failing).toBeUndefined()
  })

  it('sends every archive asked for, however many wait', async () => {
    const created = await app()
    const names: string[] = []
    for (let i = 0; i < 4; i++)
      names.push((await created.backups.create({})).file!.name)
    created.settings.updateBackups({ offsite: { enabled: true, command: process.execPath, args: ['-e', '', '{archive}'], allowUnencrypted: true } })
    for (const name of names)
      expect(await created.backups.copyNow(name)).toBeNull()
    expect(await created.backups.copyNow(names[3]!), 'one still waiting is not queued twice').toMatchObject({ code: 'OFFSITE_UNAVAILABLE' })
    await created.backups.copiesIdle()
    expect(created.backups.list().map(file => file.copy?.status)).toEqual(['copied', 'copied', 'copied', 'copied'])
  })
})

describe('pOST /api/backups/:name/test', () => {
  it('says what the archive would bring back, and refuses an unknown name', async () => {
    const created = await app()
    const { file } = await created.backups.create({})
    const test = (name: string) => created.app.request(`/api/backups/${name}/test`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    const answer = await test(file!.name)
    expect(answer.status).toBe(200)
    expect(await answer.json()).toMatchObject({ needsPassword: false, restored: expect.any(Array), missing: expect.any(Array) })
    expect((await test('backup-nope.zip')).status).toBe(404)
  })
})
