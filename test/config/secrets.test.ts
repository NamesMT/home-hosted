import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { DEFAULT_DDNS_SECRET, SecretsStore } from '#src/config/secrets'
import { logger } from '#src/helpers/logger'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function tempFile(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-secrets-'))
  dirs.push(dir)
  return path.join(dir, '.control-secrets.json')
}

function read(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

describe('ddns credentials at rest', () => {
  it('round-trips, and leaves no plaintext in the file', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, 'a-real-secret')
    store.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'cf-token-value' })

    expect(store.getDdnsCredentials('cf', 'cloudflare')).toEqual({ provider: 'cloudflare', values: { apiToken: 'cf-token-value' } })
    const raw = fs.readFileSync(file, 'utf8')
    expect(raw).not.toContain('cf-token-value')
    expect(raw).not.toContain('cloudflare')
    expect(read(file).ddns.cf.algo).toBe('aes-256-gcm')
    expect(read(file).ddnsKdf.algo).toBe('scrypt')
  })

  it('reads back with a fresh store, using the same secret', async () => {
    const file = await tempFile()
    new SecretsStore(file, 'shared-secret').setDdnsCredentials('cf', 'cloudflare', { apiToken: 'x' })
    expect(new SecretsStore(file, 'shared-secret').getDdnsCredentials('cf', 'cloudflare')?.values).toEqual({ apiToken: 'x' })
  })

  it('returns nothing when the secret changed', async () => {
    const file = await tempFile()
    new SecretsStore(file, 'first').setDdnsCredentials('cf', 'cloudflare', { apiToken: 'x' })
    expect(new SecretsStore(file, 'second').getDdnsCredentials('cf', 'cloudflare')).toBeNull()
    expect(read(file).ddns.cf.algo).toBe('aes-256-gcm')
  })

  it('returns nothing when the ciphertext was edited', async () => {
    const file = await tempFile()
    new SecretsStore(file, 's').setDdnsCredentials('cf', 'cloudflare', { apiToken: 'x' })

    const contents = read(file)
    const data = contents.ddns.cf.data as string
    contents.ddns.cf.data = `${data.slice(0, -4)}AAAA`
    fs.writeFileSync(file, JSON.stringify(contents, null, 2))

    expect(new SecretsStore(file, 's').getDdnsCredentials('cf', 'cloudflare')).toBeNull()
  })

  it('refuses a sealed entry moved to another account id', async () => {
    const file = await tempFile()
    new SecretsStore(file, 's').setDdnsCredentials('cf', 'cloudflare', { apiToken: 'x' })

    const contents = read(file)
    contents.ddns.stolen = contents.ddns.cf
    delete contents.ddns.cf
    fs.writeFileSync(file, JSON.stringify(contents, null, 2))

    expect(new SecretsStore(file, 's').getDdnsCredentials('stolen', 'cloudflare')).toBeNull()
  })

  it('ignores an entry stored for another provider', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, 's')
    store.setDdnsCredentials('cf', 'namecheap', { password: 'pw' })

    expect(store.getDdnsCredentials('cf', 'cloudflare')).toBeNull()
    expect(store.getDdnsCredentials('cf', 'namecheap')?.values).toEqual({ password: 'pw' })
  })

  it('forgets an account when every field is cleared', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, 's')
    store.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'x' })
    store.setDdnsCredentials('cf', 'cloudflare', { apiToken: '' })

    expect(store.getDdnsCredentials('cf', 'cloudflare')).toBeNull()
    expect(read(file).ddns.cf).toBeUndefined()
  })

  it('drops every account the caller does not keep', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, 's')
    store.setDdnsCredentials('a', 'cloudflare', { apiToken: '1' })
    store.setDdnsCredentials('b', 'cloudflare', { apiToken: '2' })

    expect(store.pruneDdnsCredentials(['a'])).toBe(1)
    expect(store.ddnsAccountIds).toEqual(['a'])
    expect(store.pruneDdnsCredentials(['a'])).toBe(0)
  })

  it('defaults the secret so a first run is still sealed', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file)
    store.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'cf-token-value' })

    expect(DEFAULT_DDNS_SECRET).toBe('hh')
    expect(fs.readFileSync(file, 'utf8')).not.toContain('cf-token-value')
    expect(new SecretsStore(file).getDdnsCredentials('cf', 'cloudflare')?.values).toEqual({ apiToken: 'cf-token-value' })
  })

  it('warns once when credentials are sealed under the built-in key', async () => {
    const warnings: string[] = []
    const savedWarn = logger.warn
    logger.warn = ((...args: unknown[]) => { warnings.push(String(args[0])) }) as typeof logger.warn
    try {
      const withDefault = new SecretsStore(await tempFile())
      expect(withDefault.usingDefaultDdnsSecret).toBe(true)
      withDefault.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'cf-token-value' })
      const aboutSecret = (): number => warnings.filter(line => line.includes('HHOSTED_DDNS_SECRET')).length
      expect(aboutSecret(), 'warned exactly once').toBe(1)

      withDefault.setDdnsCredentials('cf2', 'cloudflare', { apiToken: 'another-token' })
      expect(aboutSecret(), 'still just the once').toBe(1)

      const explicit = new SecretsStore(await tempFile(), 'a-real-secret')
      expect(explicit.usingDefaultDdnsSecret).toBe(false)
      explicit.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'cf-token-value' })
      expect(aboutSecret(), 'a set secret says nothing').toBe(1)
    }
    finally {
      logger.warn = savedWarn
    }
  })
})

describe('ddns credentials on disk', () => {
  it('reads the recorded shape, and seals it on the next write', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, JSON.stringify({
      version: 3,
      password: null,
      apiToken: null,
      telegram: null,
      ddns: { cf: { provider: 'cloudflare', values: { apiToken: 'plain-token' } } },
    }, null, 2))

    const store = new SecretsStore(file, 's')
    expect(store.getDdnsCredentials('cf', 'cloudflare')?.values).toEqual({ apiToken: 'plain-token' })

    store.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a-password' })
    expect(fs.readFileSync(file, 'utf8')).not.toContain('plain-token')
    expect(read(file).ddns.cf.algo).toBe('aes-256-gcm')
    expect(read(file).version).toBeUndefined()
    expect(new SecretsStore(file, 's').getDdnsCredentials('cf', 'cloudflare')?.values).toEqual({ apiToken: 'plain-token' })
  })

  it('does not read a bare field map', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, JSON.stringify({
      password: null,
      apiToken: null,
      telegram: null,
      ddns: { cf: { apiToken: 'legacy-token' } },
    }, null, 2))

    const store = new SecretsStore(file, 's')
    expect(store.getDdnsCredentials('cf', 'cloudflare')).toBeNull()
    expect(store.ddnsAccountIds).toEqual([])
  })

  it('reads a plaintext entry that already carries its provider', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, JSON.stringify({
      password: null,
      apiToken: null,
      telegram: null,
      ddns: { cf: { provider: 'namecheap', values: { password: 'pw' } } },
    }, null, 2))

    const store = new SecretsStore(file, 's')
    expect(store.getDdnsCredentials('cf', 'cloudflare')).toBeNull()
    expect(store.getDdnsCredentials('cf', 'namecheap')?.values).toEqual({ password: 'pw' })
  })

  it('keeps the other secrets readable while the ddns entries are sealed', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, 's')
    store.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a-password' })
    store.setTelegramToken('tg', 'bot-token')
    store.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'x' })

    expect(read(file).accounts[0]!.algo).toBe('scrypt')
    expect(read(file).telegram.tg).toBe('bot-token')
    expect(new SecretsStore(file, 'different').passwordSet).toBe(true)
  })
})

describe('keys a newer release wrote', () => {
  it('survive a write from this one', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, JSON.stringify({ password: null, apiToken: null, telegram: {}, ddns: {}, ddnsKdf: null, futureSecret: { sealed: 'abc' } }), { mode: 0o600 })
    const store = new SecretsStore(file, 's', 'workspace')

    store.setTelegramToken('tg', 'bot-token')

    expect(read(file).futureSecret).toEqual({ sealed: 'abc' })
    expect(store.telegramToken('tg')).toBe('bot-token')
  })
})

describe('secret scopes', () => {
  it('a global store never persists the workspace half', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, 's', 'global')

    store.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a-password' })
    store.setApiToken('hh_a-token')
    store.setTelegramToken('tg', 'bot-token')
    store.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'cf-token-value' })

    expect(store.passwordSet).toBe(true)
    expect(store.apiTokenSet).toBe(true)
    expect(store.telegramToken('tg')).toBeNull()
    expect(store.ddnsAccountIds).toEqual([])
    expect(fs.readFileSync(file, 'utf8')).not.toContain('bot-token')
    expect(fs.readFileSync(file, 'utf8')).not.toContain('cf-token-value')
    expect(read(file).telegram).toEqual({})
    expect(read(file).ddns).toEqual({})
    expect(read(file).ddnsKdf).toBeNull()
  })

  it('a workspace store never persists the global half', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, 's', 'workspace')

    store.setTelegramToken('tg', 'bot-token')
    store.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'cf-token-value' })
    store.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a-password' })
    store.setApiToken('hh_a-token')

    expect(store.telegramToken('tg')).toBe('bot-token')
    expect(store.getDdnsCredentials('cf', 'cloudflare')?.values).toEqual({ apiToken: 'cf-token-value' })
    expect(store.passwordSet).toBe(false)
    expect(store.apiTokenSet).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).not.toContain('a-password')
    expect(read(file).password).toBeNull()
    expect(read(file).apiToken).toBeNull()
  })

  it('a scoped store reads only its own half of a file that carries both', async () => {
    const file = await tempFile()
    const both = new SecretsStore(file, 's', 'all')
    both.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a-password' })
    both.setApiToken('hh_a-token')
    both.setTelegramToken('tg', 'bot-token')
    both.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'cf-token-value' })

    const global = new SecretsStore(file, 's', 'global')
    expect(global.passwordSet).toBe(true)
    expect(global.apiTokenSet).toBe(true)
    expect(global.telegramToken('tg')).toBeNull()
    expect(global.ddnsAccountIds).toEqual([])

    const workspace = new SecretsStore(file, 's', 'workspace')
    expect(workspace.telegramToken('tg')).toBe('bot-token')
    expect(workspace.getDdnsCredentials('cf', 'cloudflare')?.values).toEqual({ apiToken: 'cf-token-value' })
    expect(workspace.passwordSet).toBe(false)
    expect(workspace.apiTokenSet).toBe(false)
  })

  it('a global store leaves the all-scope file it reads intact on a write', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, JSON.stringify({
      version: 3,
      password: null,
      apiToken: null,
      telegram: { botToken: 'bot-token' },
      ddns: { cf: { provider: 'cloudflare', values: { apiToken: 'cf-token-value' } } },
    }, null, 2))

    const global = new SecretsStore(file, 's', 'global')
    global.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a-password' })

    expect(read(file).telegram).toEqual({})
    expect(read(file).ddns ?? {}).toEqual({})
  })
})

/** `runControlPlane` writes a default-password file when none is set, so a corrupt file must not read as empty. */
describe('an unreadable secrets file', () => {
  it('reports the problem instead of reading as an empty one', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, '{ truncated')
    const store = new SecretsStore(file, 's', 'global')

    expect(store.configError).toContain('not readable JSON')
    expect(store.configError).toContain(file)
    expect(store.passwordSet).toBe(false)
    expect(store.apiTokenSet).toBe(false)
  })

  it('does not report an absent file, which is a real first boot', async () => {
    const store = new SecretsStore(await tempFile(), 's', 'global')

    expect(store.configError).toBeNull()
    expect(store.passwordSet).toBe(false)
  })

  it('never writes back over a file it could not parse', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, '{ truncated')
    const store = new SecretsStore(file, 's', 'global')
    expect(store.configError).not.toBeNull()

    expect(fs.readFileSync(file, 'utf8')).toBe('{ truncated')
  })

  it('refuses to write over it, so no command can replace it', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, '{ truncated')
    const store = new SecretsStore(file, 's', 'global')

    expect(() => store.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a-new-password' })).toThrowError(/refusing to write/)
    expect(fs.readFileSync(file, 'utf8')).toBe('{ truncated')
  })

  it('clears the report once the file is repaired', async () => {
    const file = await tempFile()
    fs.writeFileSync(file, '{ truncated')
    const store = new SecretsStore(file, 's', 'global')
    expect(store.configError).not.toBeNull()

    fs.writeFileSync(file, JSON.stringify({ password: null, apiToken: null, telegram: null, ddns: {}, ddnsKdf: null }))
    expect(store.configError).toBeNull()
  })
})

describe('a password too short for exposure', () => {
  it('is flagged when it is hashed, because the hash cannot be measured afterwards', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, undefined, 'global')
    store.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a' })
    expect(store.passwordTooShort).toBe(true)
    expect(read(file).accounts[0]!.short).toBe(true)

    store.setAccountSecret('default', 'twelve-chars')
    expect(store.passwordTooShort).toBe(false)
    expect(read(file).accounts[0]!.short).toBeUndefined()
  })

  it('counts characters, not UTF-16 units', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, undefined, 'global')
    store.createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: '🔑🔑🔑🔑🔑🔑' })
    expect(store.passwordTooShort).toBe(true)
  })

  it('reads a record written before the flag existed as long enough', async () => {
    const file = await tempFile()
    new SecretsStore(file, undefined, 'global').createAccount({ id: 'default', label: 'default', scopes: ['read', 'admin'], secret: 'a' })
    const raw = read(file)
    delete raw.accounts[0]!.short
    fs.writeFileSync(file, JSON.stringify(raw))
    expect(new SecretsStore(file, undefined, 'global').passwordTooShort).toBe(false)
  })
})

/** Pins equal hashing work, not a wall-clock gap; the 4x bound sits inside CI noise and far below the ~30x bug. */
describe('an unknown id costs what a wrong secret costs', () => {
  function medianMs(run: () => void): number {
    const samples: number[] = []
    for (let index = 0; index < 5; index++) {
      const start = process.hrtime.bigint()
      run()
      samples.push(Number(process.hrtime.bigint() - start) / 1e6)
    }
    samples.sort((left, right) => left - right)
    return samples[2]!
  }

  it('spends the same work on an unknown id as on a wrong secret', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, undefined, 'global')
    store.createAccount({ id: 'known', label: 'known', scopes: ['read'], secret: 'a-typed-secret-value' })

    const unknown = medianMs(() => store.verifyAccountSecret('no-such-id', 'a-wrong-secret-value'))
    const wrong = medianMs(() => store.verifyAccountSecret('known', 'a-wrong-secret-value'))

    expect(unknown, 'an unknown id must not answer before hashing').toBeGreaterThan(wrong / 4)
    expect(unknown).toBeLessThan(wrong * 4)
  })

  /** A generated secret is sha256 and verifies in microseconds, so a miss must not cost more than that. */
  it('spends no more on an unknown id than on a generated-secret account', async () => {
    const file = await tempFile()
    const store = new SecretsStore(file, undefined, 'global')
    const minted = store.createAccount({ id: 'generated', label: 'generated', scopes: ['read'] })

    const unknown = medianMs(() => store.verifyAccountSecret('no-such-id', 'a-wrong-secret-value'))
    const generated = medianMs(() => store.verifyAccountSecret(minted.account.id, 'a-wrong-secret-value'))

    // Asserted in both directions; the factor is generous against CI noise.
    expect(generated, 'a wrong secret for a real generated account must not be the cheap answer').toBeGreaterThan(unknown / 10)
    expect(unknown, 'an unknown id must not cost measurably more than a real generated account').toBeLessThan(generated * 10)
  })
})
