import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { controlSchema } from '#src/config/schema'
import { generateAccountSecret, hashPassword, SecretsStore } from '#src/config/secrets'
import { AuthService } from '#src/services/auth'
import { API_TOKEN_SCOPES } from '#src/shared/api-scopes'
import { legacyTokenRecord } from '../support/legacy-token'

/** Every API token of a pre-0.15 file becomes an account, so an upgrade removes no access. */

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
  return { ...legacyTokenRecord(token, 1000), id, name: id, scopes: ['read'], ...extra }
}

describe('upgrading a home whose token id is taken', () => {
  it('keeps a named token under a free id, with its own scopes', async () => {
    const token = generateAccountSecret()
    const { store, bearer } = await open({ password: hashPassword('a-password', { now: 500 }), apiTokens: [named('default', token, { workspaces: ['media'] })] })

    expect(store.accounts.map(entry => entry.id)).toEqual(['default', 'default-token'])
    expect(store.account('default')).toMatchObject({ algo: 'scrypt', scopes: [...API_TOKEN_SCOPES] })
    expect(store.account('default-token')).toMatchObject({ scopes: ['read'], workspaces: ['media'] })
    expect(bearer(`default-token:${token}`)).toBe('default-token')
    expect(bearer(`default:${token}`), 'the token must not open the password account').toBeNull()
  })

  it('keeps the pre-0.14 single token beside a password', async () => {
    const token = generateAccountSecret()
    const { bearer } = await open({ password: hashPassword('a-password'), apiToken: legacyTokenRecord(token) })
    expect(bearer(`default-token:${token}`)).toBe('default-token')
  })

  it('makes a lone pre-0.14 token `default` with every scope, and a revoke is final', async () => {
    const token = generateAccountSecret()
    const { store, bearer, reopen } = await open({ apiToken: legacyTokenRecord(token) })
    expect(store.account('default')).toMatchObject({ label: 'default', scopes: [...API_TOKEN_SCOPES] })
    expect(store.account('default')?.workspaces).toBeUndefined()
    expect(bearer(`default:${token}`)).toBe('default')

    expect(store.revokeAccount('default')).toBe(true)
    expect(reopen().accounts).toEqual([])
  })

  it('leaves an id another token already uses to that token', async () => {
    const [moved, kept] = [generateAccountSecret(), generateAccountSecret()]
    const { bearer } = await open({ password: hashPassword('a-password'), apiTokens: [named('default', moved), named('default-token', kept)] })
    expect(bearer(`default-token:${kept}`)).toBe('default-token')
    expect(bearer(`default-token-2:${moved}`)).toBe('default-token-2')
  })

  it('gives an id no bearer header can carry a usable one', async () => {
    const token = generateAccountSecret()
    const { store, bearer } = await open({ apiTokens: [named(`_${'x'.repeat(50)}`, token)] })
    const [account] = store.accounts
    expect(bearer(`${account!.id}:${token}`)).toBe(account!.id)
  })

  it('does not bring back a single token the 0.14 list had replaced', async () => {
    const [replaced, current] = [generateAccountSecret(), generateAccountSecret()]
    const { store } = await open({ password: hashPassword('a-password'), apiToken: legacyTokenRecord(replaced), apiTokens: [named('default', current)] })
    expect(store.accounts.map(entry => entry.id)).toEqual(['default', 'default-token'])
    expect(store.verifyAccountSecret('default-token', replaced)).toBe(false)
  })

  it('answers the same on every read, before and after it is written', async () => {
    const token = generateAccountSecret()
    const { store, reopen } = await open({ password: hashPassword('a-password'), apiTokens: [named('default', token)] })
    const first = store.accounts
    expect(reopen().accounts).toEqual(first)

    store.setBackupPassword('unrelated')
    expect(reopen().accounts).toEqual(first)

    store.createAccount({ id: 'other', scopes: ['read'] })
    expect(reopen().accounts.slice(0, 2)).toEqual(first)
    expect(reopen().accounts.map(entry => entry.id)).toEqual(['default', 'default-token', 'other'])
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
