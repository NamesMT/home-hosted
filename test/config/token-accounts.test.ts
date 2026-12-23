import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { controlSchema } from '#src/config/schema'
import { apiTokenRecord, generateApiToken, hashPassword, SecretsStore } from '#src/config/secrets'
import { AuthService } from '#src/services/auth'
import { API_TOKEN_SCOPES } from '#src/shared/api-scopes'

/** A token is an account a script holds: it authenticates as `<id>:<secret>` and survives every account write. */

const dirs: string[] = []
const services: AuthService[] = []

afterEach(async () => {
  for (const service of services.splice(0)) service.dispose()
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function open(contents?: Record<string, unknown>): Promise<{ store: SecretsStore, bearer: (value: string) => string | null, reopen: () => SecretsStore }> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-token-accounts-'))
  dirs.push(dir)
  const file = path.join(dir, '.control-secrets.json')
  if (contents !== undefined)
    fs.writeFileSync(file, JSON.stringify(contents), { mode: 0o600 })
  const reopen = () => new SecretsStore(file, undefined, 'global')
  const store = reopen()
  const auth = new AuthService(store, () => controlSchema.assert({}).auth)
  services.push(auth)
  return { store, reopen, bearer: value => auth.authenticate({ cookieToken: null, bearerToken: value }).account?.id ?? null }
}

/** A stored named token as 0.14 wrote it. */
function named(id: string, token: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { ...apiTokenRecord(token, 1000), id, name: id, scopes: ['read'], ...extra }
}

describe('a token made beside existing accounts', () => {
  it('authenticates, and still does after a later account write', async () => {
    const { store, bearer } = await open()
    store.createAccount({ id: 'admin', scopes: ['admin'], secret: 'a-password' })
    const { token, record } = store.createApiToken({ name: 'Deploy Hook', scopes: ['lifecycle'], workspaces: ['media'] })

    expect(record.id).toBe('deploy-hook')
    expect(bearer(`deploy-hook:${token}`)).toBe('deploy-hook')

    store.setAccountSecret('admin', 'another-password')
    expect(bearer(`deploy-hook:${token}`), 'an account write must not erase it').toBe('deploy-hook')
    expect(store.listApiTokens()).toMatchObject([{ id: 'deploy-hook', name: 'Deploy Hook', scopes: ['lifecycle'], workspaces: ['media'] }])
  })

  it('takes a free id, and never one the panel gives a person or the shared account', async () => {
    const { store } = await open()
    store.createAccount({ id: 'monitor', scopes: ['admin'], secret: 'a-password' })
    const id = (name: string) => store.createApiToken({ name, scopes: ['read'] }).record.id
    expect(id('monitor')).toBe('monitor-2')
    expect(id('default')).toBe('default-2')
    expect(id('agents')).toBe('agents-2')
  })

  it('makes an id that a bearer header accepts from any name', async () => {
    const { store, bearer } = await open()
    for (const name of ['_private', 'x'.repeat(60), `${'x'.repeat(60)}!`, '監視']) {
      const { token, record } = store.createApiToken({ name, scopes: ['read'] })
      expect(bearer(`${record.id}:${token}`), name).toBe(record.id)
    }
  })

  it('lists and revokes tokens only, never a person\'s account', async () => {
    const { store } = await open()
    store.createAccount({ id: 'admin', scopes: ['admin'], secret: 'a-password' })
    const { record } = store.createApiToken({ name: 'monitor', scopes: ['read'] })
    expect(store.listApiTokens().map(entry => entry.id)).toEqual(['monitor'])
    expect(store.revokeApiToken('admin')).toBe(false)
    expect(store.revokeApiToken(record.id)).toBe(true)
    expect(store.listAccounts().map(entry => entry.id)).toEqual(['admin'])
  })

  it('refuses to revoke the last enabled credential of a home with a disabled account', async () => {
    const { store } = await open()
    store.createAccount({ id: 'admin', scopes: ['admin'], secret: 'a-password' })
    const { record } = store.createApiToken({ name: 'monitor', scopes: ['read'] })
    store.updateAccount('admin', { enabled: false })
    expect(() => store.revokeApiToken(record.id), 'the panel would stop asking for a credential').toThrow(/last/)
    expect(store.anyAccountEnabled).toBe(true)
  })

  it('stops being a token once a person sets its secret', async () => {
    const { store } = await open()
    const { record } = store.createApiToken({ name: 'monitor', scopes: ['read'] })
    store.setAccountSecret(record.id, 'typed-by-a-person')
    expect(store.listApiTokens()).toEqual([])
    expect(store.revokeApiToken(record.id)).toBe(false)
  })
})

describe('upgrading a home whose token id is taken', () => {
  it('keeps a named token under a free id, with its own scopes', async () => {
    const token = generateApiToken()
    const { store, bearer } = await open({ password: hashPassword('a-password', { now: 500 }), apiTokens: [named('default', token, { workspaces: ['media'] })] })

    expect(store.accounts.map(entry => entry.id)).toEqual(['default', 'default-token'])
    expect(store.account('default')).toMatchObject({ algo: 'scrypt', scopes: [...API_TOKEN_SCOPES] })
    expect(store.account('default-token')).toMatchObject({ scopes: ['read'], workspaces: ['media'] })
    expect(bearer(`default-token:${token}`)).toBe('default-token')
    expect(bearer(`default:${token}`), 'the token must not open the password account').toBeNull()
  })

  it('keeps the pre-0.14 single token beside a password', async () => {
    const token = generateApiToken()
    const { bearer } = await open({ password: hashPassword('a-password'), apiToken: apiTokenRecord(token) })
    expect(bearer(`default-token:${token}`)).toBe('default-token')
  })

  it('leaves an id another token already uses to that token', async () => {
    const [moved, kept] = [generateApiToken(), generateApiToken()]
    const { bearer } = await open({ password: hashPassword('a-password'), apiTokens: [named('default', moved), named('default-token', kept)] })
    expect(bearer(`default-token:${kept}`)).toBe('default-token')
    expect(bearer(`default-token-2:${moved}`)).toBe('default-token-2')
  })

  it('gives an id no bearer header can carry a usable one', async () => {
    const token = generateApiToken()
    const { store, bearer } = await open({ apiTokens: [named(`_${'x'.repeat(50)}`, token)] })
    const [account] = store.accounts
    expect(bearer(`${account!.id}:${token}`)).toBe(account!.id)
  })

  it('does not bring back a single token the 0.14 list had replaced', async () => {
    const [replaced, current] = [generateApiToken(), generateApiToken()]
    const { store } = await open({ password: hashPassword('a-password'), apiToken: apiTokenRecord(replaced), apiTokens: [named('default', current)] })
    expect(store.accounts.map(entry => entry.id)).toEqual(['default', 'default-token'])
    expect(store.verifyAccountSecret('default-token', replaced)).toBe(false)
  })

  it('answers the same on every read, before and after it is written', async () => {
    const token = generateApiToken()
    const { store, reopen } = await open({ password: hashPassword('a-password'), apiTokens: [named('default', token)] })
    const first = store.accounts
    expect(reopen().accounts).toEqual(first)

    store.setBackupPassword('unrelated')
    expect(reopen().accounts).toEqual(first)

    store.createAccount({ id: 'other', scopes: ['read'] })
    expect(reopen().accounts.slice(0, 2)).toEqual(first)
    expect(reopen().listApiTokens().map(entry => entry.id)).toEqual(['default-token'])
  })
})

describe('the credential cache', () => {
  it('sees a same-size rewrite that kept the modification time', async () => {
    const { store } = await open()
    store.createAccount({ id: 'admin', label: 'aaaa', scopes: ['admin'] })
    expect(store.account('admin')?.label).toBe('aaaa')
    const before = fs.statSync(store.path)

    // Past the filesystem's timestamp granularity, so the change time differs.
    await new Promise(resolve => setTimeout(resolve, 30))
    fs.writeFileSync(store.path, fs.readFileSync(store.path, 'utf8').replace('"aaaa"', '"bbbb"'))
    fs.utimesSync(store.path, before.atime, before.mtime)
    store.load()
    const second = fs.statSync(store.path)
    expect(second.size).toBe(before.size)

    await new Promise(resolve => setTimeout(resolve, 30))
    fs.writeFileSync(store.path, fs.readFileSync(store.path, 'utf8').replace('"bbbb"', '"cccc"'))
    fs.utimesSync(store.path, second.atime, second.mtime)
    expect(fs.statSync(store.path).mtimeMs).toBe(second.mtimeMs)
    expect(store.account('admin')?.label).toBe('cccc')
  })
})
