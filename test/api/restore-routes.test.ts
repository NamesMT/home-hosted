import type { Fixture } from './fixture'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { acquireRestoreLock } from '#src/helpers/restore-lock'
import { makeFixture } from './fixture'

/**
 * `POST /api/backups/restore` and `POST /_hh/backups/restore` share one restore (`src/api/backup-ops.ts`).
 * What differs is who may call, how the archive is named and how a refusal is answered: held here.
 */

const fixtures: Fixture[] = []

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

interface Answer { status: number, body: Record<string, unknown> }
interface Restore { name: string, confirm?: boolean, include?: string[], exclude?: string[], password?: string, server?: { id: string, workspaceId?: string } }

async function setup(password?: string): Promise<{ created: Fixture, name: string, api: (input: Restore, headers?: Record<string, string>) => Promise<Answer>, local: (input: Restore) => Promise<Answer> }> {
  const created = await makeFixture({ password: 'admin-password' })
  fixtures.push(created)
  created.settings.updateHost({ intervalMs: 7000 })
  const made = await created.backups.create({ password })
  const { secret } = created.globalSecrets.createAccount({ id: 'script', scopes: ['admin'] })
  const bearer = { authorization: `Bearer script:${secret}` }
  const read = async (response: Response): Promise<Answer> => ({ status: response.status, body: await response.json() as Record<string, unknown> })
  return {
    created,
    name: made.file!.name,
    api: async ({ confirm, ...body }, headers = bearer) => read(await created.app.request(`/api/backups/restore${confirm === true ? '?confirm=true' : ''}`, {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify(body),
    })),
    local: async ({ name, confirm, include, exclude, password, server }) => {
      const query = new URLSearchParams({ name, ...(confirm === true ? { confirm: 'true' } : {}), ...(include === undefined ? {} : { include: include.join(',') }), ...(exclude === undefined ? {} : { exclude: exclude.join(',') }), ...(server === undefined ? {} : { server: server.id, ...(server.workspaceId === undefined ? {} : { workspace: server.workspaceId }) }) })
      return read(await created.app.request(`/_hh/backups/restore?${query}`, {
        method: 'POST',
        headers: { 'x-home-hosted-token': 'runtime-token', ...(password === undefined ? {} : { 'x-home-hosted-backup-password': password }) },
      }))
    },
  }
}

describe('the two restore routes', () => {
  it('answer one plan for one request, and write nothing', async () => {
    const { created, name, api, local } = await setup()
    created.settings.updateHost({ intervalMs: 9000 })
    for (const selection of [{}, { include: ['global:settings'] }, { exclude: ['global:secrets'] }, { include: [] }]) {
      const remote = await api({ name, ...selection })
      expect(remote.status).toBe(200)
      expect(await local({ name, ...selection }), JSON.stringify(selection)).toEqual(remote)
    }
    expect(created.settings.host.intervalMs).toBe(9000)
  })

  it('apply the same items', async () => {
    const { created, name, api, local } = await setup()
    const outcomes: Answer[] = []
    for (const route of [api, local]) {
      created.settings.load()
      created.settings.updateHost({ intervalMs: 9000 })
      outcomes.push(await route({ name, confirm: true, include: ['global:settings'] }))
      expect((JSON.parse(fs.readFileSync(created.settings.path, 'utf8')) as { host: { intervalMs: number } }).host.intervalMs).toBe(7000)
    }
    expect(outcomes[0]).toMatchObject({ status: 200, body: { appliedIds: ['global:settings'] } })
    expect(outcomes[1]).toEqual(outcomes[0])
  })

  it('restore one server alike, which touches no account and so needs no owner', async () => {
    const { created, api, local } = await setup()
    created.store.addServer({ id: 'wiki', command: 'then' } as never)
    const name = (await created.backups.create({})).file!.name
    const whole = await api({ name })
    expect(whole.body.archivedServers).toContainEqual({ workspaceId: 'default', id: 'wiki' })
    for (const route of [api, local]) {
      created.store.updateServer('wiki', { command: 'now' })
      expect(await route({ name, confirm: true, server: { id: 'wiki' } })).toMatchObject({ status: 200, body: { appliedIds: ['workspace:default:server:wiki'] } })
      created.store.load()
      expect(created.store.getServer('wiki')!.command).toBe('then')
    }
    expect((await api({ name, confirm: true })).body.code).toBe('SESSION_REQUIRED')
    expect(await api({ name, server: { id: 'gone' } })).toMatchObject({ status: 400, body: { message: expect.stringContaining('no server "gone"') } })
  })

  it('ask for a password alike', async () => {
    const { name, api, local } = await setup('archive-password')
    for (const password of [undefined, 'wrong']) {
      const remote = await api({ name, ...(password === undefined ? {} : { password }) })
      expect(remote).toMatchObject({ status: 200, body: { needsPassword: true } })
      expect(await local({ name, ...(password === undefined ? {} : { password }) })).toEqual(remote)
    }
  })

  it('refuse a second restore alike', async () => {
    const { created, name, api, local } = await setup()
    const lock = acquireRestoreLock(path.dirname(path.dirname(created.settings.path)))
    expect(lock).not.toHaveProperty('heldBy')
    const request = { name, confirm: true, include: ['global:settings'] }
    for (const route of [api, local])
      expect(await route(request)).toMatchObject({ status: 409, body: { code: 'RESTORE_IN_PROGRESS' } })
    if (!('heldBy' in lock))
      lock.release()
  })

  it('differ on the panel\'s credentials: a bearer credential is refused, the owner of this machine is not', async () => {
    const { created, name, api, local } = await setup()
    for (const selection of [{}, { include: ['global:secrets'] }, { include: ['secrets'] }, { include: ['global:secrets:accounts'] }])
      expect(await api({ name, confirm: true, ...selection }), JSON.stringify(selection)).toMatchObject({ status: 403, body: { code: 'SESSION_REQUIRED' } })
    expect(created.globalSecrets.account('script'), 'nothing was restored').not.toBeNull()

    expect(await local({ name, confirm: true, include: ['global:secrets'] })).toMatchObject({ status: 200 })
    expect(created.globalSecrets.account('script'), 'the archive is from before that account').toBeNull()
  })

  it('differ on settings that switch authentication off, in the same way', async () => {
    const { created, api, local } = await setup()
    created.settings.updateControl({ auth: { enabled: false } })
    const { name } = (await created.backups.create({})).file!
    created.settings.updateControl({ auth: { enabled: true } })
    const request = { name, confirm: true, include: ['global:settings'] }
    expect(await api({ name, include: ['global:settings'] }), 'a plan is free').toMatchObject({ status: 200 })
    expect(await api(request)).toMatchObject({ status: 403, body: { code: 'SESSION_REQUIRED' } })
    const onDisk = (): boolean | undefined => (JSON.parse(fs.readFileSync(created.settings.path, 'utf8')) as { control: { auth?: { enabled?: boolean } } }).control.auth?.enabled
    expect(onDisk()).not.toBe(false)
    expect(await local(request)).toMatchObject({ status: 200 })
    expect(onDisk()).toBe(false)
  })

  it('are refused to a session without admin, for the credentials and for authentication', async () => {
    const { created, name, api } = await setup()
    const secret = 'an-agent-secret-of-its-own'
    created.globalSecrets.createAccount({ id: 'agents', scopes: ['read', 'logs', 'lifecycle', 'config', 'proxy'], secret })
    const login = await created.app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'agents', secret }) })
    const session = { authorization: '', cookie: login.headers.get('set-cookie')!.split(';')[0]! }
    const refused = { status: 403, body: { code: 'TOKEN_SCOPE' } }

    expect(await api({ name, confirm: true, include: ['global:secrets'] }, session)).toMatchObject(refused)
    expect(created.globalSecrets.account('agents'), 'nothing was restored').not.toBeNull()
    expect(await api({ name, confirm: true, include: ['global:settings'] }, session), 'config is enough').toMatchObject({ status: 200 })

    created.settings.updateControl({ auth: { enabled: false } })
    const open = (await created.backups.create({})).file!.name
    created.settings.updateControl({ auth: { enabled: true } })
    expect(await api({ name: open, confirm: true, include: ['global:settings'] }, session)).toMatchObject(refused)
    const off = await created.app.request('/api/settings', { method: 'PATCH', headers: { 'cookie': session.cookie, 'content-type': 'application/json' }, body: JSON.stringify({ control: { auth: { enabled: false } } }) })
    expect({ status: off.status, body: await off.json() }).toMatchObject(refused)
    expect(created.settings.control.auth.enabled).toBe(true)
  })

  it('take a folder in the backups directory for no archive', async () => {
    const { created, api, local } = await setup()
    fs.mkdirSync(path.join(created.backups.directory, 'uploads'), { recursive: true })
    for (const route of [api, local])
      expect(await route({ name: 'x'.repeat(300) }), 'longer than a file name can be').toMatchObject({ status: 404, body: { code: 'BACKUP_NOT_FOUND' } })
    for (const route of [api, local])
      expect(await route({ name: 'uploads' })).toMatchObject({ status: 404, body: { code: 'BACKUP_NOT_FOUND' } })
    expect(created.backups.remove('uploads')).toBe(false)
  })

  it('differ on how an unusable archive is answered', async () => {
    const { created, api, local } = await setup()
    fs.writeFileSync(path.join(created.backups.directory, 'junk.zip'), 'not a zip')
    const remote = await api({ name: 'junk.zip' })
    expect(remote).toMatchObject({ status: 400, body: { code: 'RESTORE_FAILED', detail: { applied: [] } } })
    expect(await local({ name: 'junk.zip' })).toMatchObject({ status: 200, body: { error: remote.body.message, applied: [] } })

    expect(await api({ name: 'gone.zip' })).toEqual({ status: 404, body: { code: 'BACKUP_NOT_FOUND', message: 'unknown backup' } })
    expect(await local({ name: 'gone.zip' })).toEqual({ status: 404, body: { code: 'BACKUP_NOT_FOUND', message: 'no backup named "gone.zip"' } })
  })
})
