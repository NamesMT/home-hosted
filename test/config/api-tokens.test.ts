import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { API_TOKEN_SCOPES, apiTokenRecord, generateApiToken, SecretsStore, verifyApiToken } from '#src/config/secrets'

/** Only a hash is stored and compared in constant time; the legacy single token becomes `default` */

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function scratch(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-tokens-'))
  dirs.push(dir)
  return dir
}

async function store(): Promise<SecretsStore> {
  const dir = await scratch()
  return new SecretsStore(path.join(dir, '.control-secrets.json'), undefined, 'global')
}

describe('the API token store', () => {
  it('mints a token, keeps only its hash, and verifies it', async () => {
    const secrets = await store()
    const { token, record } = secrets.createApiToken({ name: 'monitor', scopes: ['read'] })

    expect(token, 'the token is returned once').toMatch(/^hh_/)
    const raw = fs.readFileSync(secrets.path, 'utf8')
    expect(raw, 'the file keeps a hash, never the token').not.toContain(token)
    expect(raw).toContain(record.id)

    expect(secrets.verifyAccountSecret('monitor', token)).toBe(true)
    expect(secrets.listApiTokens()).toMatchObject([{ name: 'monitor', scopes: ['read'] }])
    expect(verifyApiToken(token, apiTokenRecord(token))).toBe(true)
  })

  it('refuses a token it does not know', async () => {
    const secrets = await store()
    secrets.createApiToken({ name: 'monitor', scopes: ['read'] })
    expect(secrets.verifyAccountSecret('monitor', generateApiToken())).toBe(false)
    expect(secrets.verifyAccountSecret('monitor', '')).toBe(false)
    expect(secrets.verifyAccountSecret('monitor', 'not-a-token')).toBe(false)
  })

  it('lists tokens without their secrets', async () => {
    const secrets = await store()
    const { token } = secrets.createApiToken({ name: 'monitor', scopes: ['read'] })
    const listed = secrets.listApiTokens()
    expect(listed).toHaveLength(1)
    expect(listed[0]).toMatchObject({ name: 'monitor', scopes: ['read'] })
    expect(JSON.stringify(listed)).not.toContain(token)
    expect(listed[0]).not.toHaveProperty('hash')
  })

  it('revokes one by id, and refuses an unknown one', async () => {
    const secrets = await store()
    const first = secrets.createApiToken({ name: 'one', scopes: ['read'] })
    const second = secrets.createApiToken({ name: 'two', scopes: ['admin'] })

    expect(secrets.revokeApiToken(first.record.id)).toBe(true)
    expect(secrets.verifyAccountSecret('one', first.token), 'a revoked token stops working').toBe(false)
    expect(secrets.verifyAccountSecret('two', second.token), 'and the other keeps working').toBe(true)
    expect(secrets.revokeApiToken('nope')).toBe(false)
  })

  it('refuses a duplicate name, so two tokens are distinguishable', async () => {
    const secrets = await store()
    secrets.createApiToken({ name: 'monitor', scopes: ['read'] })
    expect(() => secrets.createApiToken({ name: 'monitor', scopes: ['admin'] })).toThrow(/already/)
  })

  it('records when a token was last used', async () => {
    const secrets = await store()
    const { token, record } = secrets.createApiToken({ name: 'monitor', scopes: ['read'] })
    expect(record.lastUsedAt).toBeUndefined()

    secrets.markAccountUsed(record.id)
    const listed = secrets.listApiTokens().find(entry => entry.id === record.id)!
    expect(listed.lastUsedAt).toBeTypeOf('number')
    expect(secrets.verifyAccountSecret('monitor', token)).toBe(true)
  })
})

describe('migrating the single token', () => {
  it('becomes one token named default with every scope and no workspace limit', async () => {
    const dir = await scratch()
    const file = path.join(dir, '.control-secrets.json')
    const legacy = generateApiToken()
    fs.writeFileSync(file, JSON.stringify({ version: 1, apiToken: apiTokenRecord(legacy) }), { mode: 0o600 })

    const secrets = new SecretsStore(file, undefined, 'global')
    const [migrated] = secrets.listApiTokens()
    expect(migrated).toMatchObject({ id: 'default', name: 'default', scopes: [...API_TOKEN_SCOPES] })
    expect(migrated!.workspaces, 'an old token was not workspace-limited').toBeUndefined()
    expect(secrets.verifyAccountSecret('default', legacy)).toBe(true)
  })

  it('does not resurrect the legacy field after a revoke', async () => {
    const dir = await scratch()
    const file = path.join(dir, '.control-secrets.json')
    const legacy = generateApiToken()
    fs.writeFileSync(file, JSON.stringify({ version: 1, apiToken: apiTokenRecord(legacy) }), { mode: 0o600 })

    const secrets = new SecretsStore(file, undefined, 'global')
    const [migrated] = secrets.listApiTokens()
    secrets.revokeApiToken(migrated!.id)

    const reopened = new SecretsStore(file, undefined, 'global')
    expect(reopened.listApiTokens()).toEqual([])
    expect(reopened.verifyAccountSecret('default', legacy)).toBe(false)
  })
})
