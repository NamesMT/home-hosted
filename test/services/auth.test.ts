import type { AuthConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { hashApiToken, hashPassword, SecretsStore, verifyApiToken, verifyPassword } from '#src/config/secrets'
import { AuthService, bearerToken } from '#src/services/auth'
import { authSchema } from '#src/shared/contracts'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function makeAuth(overrides: Partial<AuthConfig> = {}) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-auth-'))
  dirs.push(dir)
  const file = path.join(dir, 'secrets.json')
  const secrets = new SecretsStore(file)

  const parsed = authSchema({ enabled: true, ...overrides })
  if (parsed instanceof type.errors)
    throw parsed
  const auth = new AuthService(secrets, () => parsed)

  return { auth, secrets, file, config: parsed }
}

describe('password hashing', () => {
  it('round-trips a password and rejects a wrong one', () => {
    const record = hashPassword('correct horse battery staple')
    expect(record.algo).toBe('scrypt')
    expect(verifyPassword('correct horse battery staple', record)).toBe(true)
    expect(verifyPassword('correct horse battery stapl', record)).toBe(false)
    expect(verifyPassword('', record)).toBe(false)
  })

  it('salts every hash, so identical passwords differ on disk', () => {
    const a = hashPassword('same password')
    const b = hashPassword('same password')
    expect(a.salt).not.toBe(b.salt)
    expect(a.hash).not.toBe(b.hash)
    expect(verifyPassword('same password', a)).toBe(true)
    expect(verifyPassword('same password', b)).toBe(true)
  })

  it('normalises unicode so the same typed password verifies', () => {
    const record = hashPassword('pässwörd-with-composed-é')
    expect(verifyPassword('pässwörd-with-composed-é'.normalize('NFC'), record)).toBe(true)
  })

  // NTFS has no POSIX mode bits; Node reports a fixed mode there whatever the write asked for.
  it.skipIf(process.platform === 'win32')('writes the secrets file with mode 0600', async () => {
    const { secrets, file } = await makeAuth()
    seedAccount(null, secrets, 'a-good-password')

    const mode = fs.statSync(file).mode & 0o777
    expect(mode).toBe(0o600)
  })

  it('does not treat a corrupt secrets file as an accessible one', async () => {
    const { secrets, file } = await makeAuth()
    seedAccount(null, secrets, 'a-good-password')
    await fs.promises.writeFile(file, '{ not json')

    const reloaded = new SecretsStore(file)
    expect(reloaded.passwordSet).toBe(false)
  })
})

function seedAccount(auth: { secrets?: never } | unknown, secrets: SecretsStore, secret: string, options: { id?: string, scopes?: string[], generated?: boolean } = {}): void {
  void auth
  const id = options.id ?? 'default'
  // An existing account is rotated, not re-created: createAccount throws on a duplicate id.
  if (secrets.account(id) !== null) {
    secrets.setAccountSecret(id, secret)
    return
  }
  secrets.createAccount({
    id,
    label: id,
    scopes: (options.scopes ?? ['read', 'lifecycle', 'config', 'admin']) as never,
    secret,
    ...(options.generated === true ? { isDefault: true, keepInitial: true } : {}),
  })
}

describe('auth service', () => {
  it('requires both the switch and a password to be armed', async () => {
    const { auth, secrets } = await makeAuth({ enabled: true })
    expect(auth.isEnabled()).toBe(true)
    expect(auth.isRequired()).toBe(false)

    seedAccount(auth, secrets, 'a-good-password')
    expect(auth.isRequired()).toBe(true)
  })

  it('never sends the first-run secret over the API, and drops it once replaced', async () => {
    const { auth, secrets } = await makeAuth({ enabled: true })

    seedAccount(auth, secrets, 'abcd-efgh-jkmn', { generated: true })
    expect(auth.usingDefaultPassword).toBe(true)
    expect(auth.sessionView(false)).not.toHaveProperty('defaultPassword')
    expect(secrets.initialPassword, 'the machine can still read it back').toBe('abcd-efgh-jkmn')

    seedAccount(auth, secrets, 'a-real-password')
    expect(auth.usingDefaultPassword).toBe(false)
    expect(secrets.initialPassword).toBeNull()
  })

  it('still recognises a home on the pre-0.12 shared default', async () => {
    const { secrets } = await makeAuth({ enabled: true })
    seedAccount(null, secrets, 'hh', { generated: true })
    expect(secrets.initialPassword).toBe('hh')
  })

  it('logs in, validates the session and signs out', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')

    const outcome = auth.login('default', 'a-good-password', '127.0.0.1')
    expect(outcome.ok).toBe(true)
    if (!outcome.ok)
      return

    const session = auth.validate(outcome.token)
    expect(session?.ip).toBe('127.0.0.1')

    auth.logout(outcome.token)
    expect(auth.validate(outcome.token)).toBeNull()
  })

  it('extends the session on each use, so the lifetime is idle rather than absolute', async () => {
    vi.useFakeTimers()
    try {
      const { auth, secrets } = await makeAuth({ sessionTtlMs: 60_000 })
      seedAccount(auth, secrets, 'a-good-password')
      const outcome = auth.login('default', 'a-good-password', '127.0.0.1')
      if (!outcome.ok)
        throw new Error('login failed')

      for (let i = 0; i < 20; i++) {
        vi.advanceTimersByTime(30_000)
        expect(auth.validate(outcome.token), `still valid at step ${i}`).not.toBeNull()
      }

      vi.advanceTimersByTime(60_001)
      expect(auth.validate(outcome.token), 'idle past the lifetime ends it').toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('records a sign-in as a use, so the signed-in account does not read "never used"', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')
    expect(auth.login('default', 'wrong', '127.0.0.1').ok).toBe(false)
    expect(secrets.account('default')?.lastUsedAt, 'a failed sign-in is not a use').toBeUndefined()

    const updatedAt = secrets.account('default')?.updatedAt
    const before = Date.now()
    expect(auth.login('default', 'a-good-password', '127.0.0.1').ok).toBe(true)
    expect(secrets.account('default')?.lastUsedAt).toBeGreaterThanOrEqual(before)
    // `updatedAt` is the session revision: moving it would sign the new session straight out.
    expect(secrets.account('default')?.updatedAt).toBe(updatedAt)
  })

  it('rejects a wrong password with 401', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')

    const outcome = auth.login('default', 'nope', '127.0.0.1')
    expect(outcome).toEqual({ ok: false, status: 401, code: 'LOGIN_FAILED', error: 'invalid account id or secret' })
  })

  it('refuses to log in when no account can sign in', async () => {
    const { auth } = await makeAuth()
    const outcome = auth.login('default', 'anything', '127.0.0.1')
    expect(outcome.ok).toBe(false)
    if (!outcome.ok)
      expect(outcome.status).toBe(409)
  })

  it('locks out an address after the configured failures and then escalates', async () => {
    const { auth, secrets } = await makeAuth({ maxLoginAttempts: 2, lockoutMs: 60000 })

    seedAccount(auth, secrets, 'a-good-password')
    expect(auth.login('default', 'bad', '10.0.0.1').ok).toBe(false)
    expect(auth.login('default', 'bad', '10.0.0.1').ok).toBe(false)

    const locked = auth.login('default', 'a-good-password', '10.0.0.1')
    expect(locked.ok).toBe(false)
    if (!locked.ok) {
      expect(locked.status).toBe(429)
      expect(locked.retryAfterMs).toBeGreaterThan(0)
    }

    expect(auth.login('default', 'a-good-password', '10.0.0.2').ok).toBe(true)
  })

  it('locks nobody out of the panel over guesses at an app', async () => {
    const { auth, secrets } = await makeAuth({ maxLoginAttempts: 1000 })
    seedAccount(auth, secrets, 'a-good-password')
    let status = 0
    for (let index = 0; index < 200 && status !== 429; index++) {
      const guess = auth.verifyCredentials('default', 'bad', '127.0.0.1', '', 'app')
      status = guess.ok ? 200 : guess.status
    }
    expect(status, 'the apps have a budget too').toBe(429)
    expect(auth.login('default', 'a-good-password', '127.0.0.1').ok).toBe(true)
  })

  it('counts an IPv6 network as one guesser', async () => {
    const { auth, secrets } = await makeAuth({ maxLoginAttempts: 2, lockoutMs: 60000 })
    seedAccount(auth, secrets, 'a-good-password')
    auth.login('default', 'bad', '2001:db8:0:1::1')
    auth.login('default', 'bad', '2001:DB8::1:aaaa:0:0:2')
    expect(auth.login('default', 'a-good-password', '2001:db8:0:1:ffff::3')).toMatchObject({ status: 429 })
    expect(auth.login('default', 'a-good-password', '2001:db8:0:2::1').ok).toBe(true)
    for (const address of ['::ffff:10.0.0.1', '::ffff:10.0.0.1', '::ffff:10.0.0.2'])
      auth.login('default', 'bad', address)
    expect(auth.login('default', 'a-good-password', '::ffff:10.0.0.2').ok, 'IPv4 written as IPv6 is one address').toBe(true)
  })

  it('invalidates the sessions of the account whose secret changed, and no others', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')
    seedAccount(auth, secrets, 'teammate-password', { id: 'teammate', scopes: ['read'] })

    const mine = auth.login('default', 'a-good-password', null)
    const theirs = auth.login('teammate', 'teammate-password', null)
    if (!mine.ok || !theirs.ok)
      throw new Error('login failed')
    expect(auth.validate(mine.token)).not.toBeNull()
    expect(auth.validate(theirs.token)).not.toBeNull()

    new SecretsStore(secrets.path, undefined, 'global').setAccountSecret('default', 'rotated')
    expect(auth.validate(mine.token), 'the rotated account is signed out').toBeNull()
    expect(auth.validate(theirs.token), 'another account is untouched').not.toBeNull()
  })

  it('lets another process rotate an account secret without the panel noticing a stale session', async () => {
    const { auth, secrets, file } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')

    const outcome = auth.login('default', 'a-good-password', null)
    if (!outcome.ok)
      throw new Error('could not sign in')
    expect(auth.validate(outcome.token)).not.toBeNull()

    const second = new SecretsStore(file)
    second.setAccountSecret('default', 'written-by-the-cli')

    expect(auth.validate(outcome.token), 'the old cookie must not survive a rotation').toBeNull()
  })

  it('keeps the session that changed the secret, and drops that account\'s others', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')

    const mine = auth.login('default', 'a-good-password', null)
    const other = auth.login('default', 'a-good-password', '10.0.0.9')
    if (!mine.ok || !other.ok)
      throw new Error('could not sign in twice')

    auth.setAccountSecret('default', 'a-different-password', { keepToken: mine.token })

    expect(auth.validate(mine.token), 'the session that made the change stays').not.toBeNull()
    expect(auth.validate(other.token), 'the account\'s other sessions end').toBeNull()
  })

  it('keeps that session for an account other than `default`', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')
    seedAccount(auth, secrets, 'another-password', { id: 'teammate', scopes: ['read'] })

    const mine = auth.login('teammate', 'another-password', null)
    if (!mine.ok)
      throw new Error('login failed')
    auth.setAccountSecret('teammate', 'a-different-password', { keepToken: mine.token })

    expect(auth.validate(mine.token)).not.toBeNull()
  })

  it('ends the sessions of the account it revokes, and no others', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')
    seedAccount(auth, secrets, 'another-password', { id: 'teammate', scopes: ['read'] })

    const mine = auth.login('default', 'a-good-password', null)
    const theirs = auth.login('teammate', 'another-password', null)
    if (!mine.ok || !theirs.ok)
      throw new Error('login failed')
    expect(auth.validate(mine.token)).not.toBeNull()
    expect(auth.validate(theirs.token)).not.toBeNull()

    auth.revokeAccount('default')
    expect(auth.validate(mine.token), 'the revoked account is signed out').toBeNull()
    expect(auth.validate(theirs.token), 'another account is untouched').not.toBeNull()
    expect(auth.verifyAccountSecret('default', 'a-good-password'), 'and its secret stops working').toBe(false)
  })

  it('expires a session once the configured lifetime passes', async () => {
    const { auth, secrets } = await makeAuth({ sessionTtlMs: 60000 })
    seedAccount(auth, secrets, 'a-good-password')

    const outcome = auth.login('default', 'a-good-password', null)
    if (!outcome.ok)
      throw new Error('login failed')

    const session = auth.validate(outcome.token)
    expect(session).not.toBeNull()
    if (session)
      session.expiresAt = Date.now() - 1
    expect(auth.validate(outcome.token)).toBeNull()
  })
})

describe('secrets store', () => {
  it('picks up an account created by another process without a restart', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-secrets-'))
    dirs.push(dir)
    const file = path.join(dir, 'secrets.json')

    const live = new SecretsStore(file)
    expect(live.passwordSet).toBe(false)

    new SecretsStore(file).createAccount({ id: 'admin', label: 'admin', scopes: ['read', 'admin'], secret: 'a-good-password' })

    expect(live.passwordSet, 'a panel that was up sees the new account').toBe(true)
    expect(live.verifyAccountSecret('admin', 'a-good-password')).toBe(true)
    expect(live.listAccounts().map(entry => entry.id)).toEqual(['admin'])
  })

  it('also notices an account being revoked', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-secrets-'))
    dirs.push(dir)
    const file = path.join(dir, 'secrets.json')

    const live = new SecretsStore(file)
    live.createAccount({ id: 'admin', label: 'admin', scopes: ['read'], secret: 'a-good-password' })
    expect(live.passwordSet).toBe(true)

    new SecretsStore(file).revokeAccount('admin')
    expect(live.passwordSet, 'and notices it going away').toBe(false)
  })
})

describe('bearer credentials', () => {
  it('verifies only the token it hashed, and never stores it readably', () => {
    const record = { hash: hashApiToken('hh_secret-value') }

    expect(verifyApiToken('hh_secret-value', record)).toBe(true)
    expect(verifyApiToken('hh_secret-valu3', record)).toBe(false)
    expect(verifyApiToken('', record)).toBe(false)
    expect(record.hash).not.toContain('secret-value')
  })

  it('refuses a corrupt token hash instead of throwing on every request', () => {
    const record = { hash: hashApiToken('hh_secret-value') }

    expect(verifyApiToken('hh_secret-value', { hash: record.hash.slice(0, 8) })).toBe(false)
    expect(verifyApiToken('hh_secret-value', { hash: '' })).toBe(false)
  })

  it('reports the address of each accepted credential, and of no refused one', async () => {
    const { auth, secrets } = await makeAuth()
    const { secret } = secrets.createAccount({ id: 'ops', scopes: ['read'] })
    const used: Array<[string, string | null]> = []
    auth.onUsed = (id, ip) => used.push([id, ip])

    auth.login('ops', 'wrong', '203.0.113.1')
    auth.authenticate({ cookieToken: null, bearerToken: 'ops:wrong' }, { ip: '203.0.113.2' })
    expect(used).toEqual([])
    auth.login('ops', secret, '203.0.113.3')
    auth.authenticate({ cookieToken: null, bearerToken: `ops:${secret}` }, { ip: '203.0.113.4' })
    expect(used).toEqual([['ops', '203.0.113.3'], ['ops', '203.0.113.4']])
  })

  it('reads the Authorization header, header scheme included', () => {
    expect(bearerToken('Bearer abc123')).toBe('abc123')
    expect(bearerToken('bearer   abc123  ')).toBe('abc123')
    expect(bearerToken('Token abc123')).toBeNull()
    expect(bearerToken('Bearer')).toBeNull()
    expect(bearerToken('')).toBeNull()
    expect(bearerToken(undefined)).toBeNull()
  })

  it('treats a bearer credential as a first-class one', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-script-secret', { id: 'script', scopes: ['read'] })

    expect(auth.apiTokenSet, 'an account can authenticate the API').toBe(true)
    expect(auth.accountFromBearer('script:a-script-secret')).toMatchObject({ id: 'script' })
    expect(auth.accountFromBearer('script:wrong')).toBeNull()
    expect(auth.accountFromBearer('ghost:a-script-secret')).toBeNull()
    expect(auth.accountFromBearer('a-script-secret')).toBeNull()
    expect(auth.accountFromBearer(':a-script-secret')).toBeNull()

    const identity = auth.authenticate({ cookieToken: null, bearerToken: 'script:a-script-secret' })
    expect(identity.authenticated).toBe(true)
    expect(identity.method).toBe('token')
    expect(identity.session).toBeNull()
    expect(identity.account?.id).toBe('script')

    expect(auth.authenticate({ cookieToken: null, bearerToken: 'script:not-the-secret' }).authenticated).toBe(false)
  })

  /** Contained per address, not panel-wide: the panel-wide budget would let one stranger lock out every script. */
  it('contains failed bearer guesses per address, and leaves other clients alone', async () => {
    const { secrets, config } = await makeAuth()
    const auth = new AuthService(secrets, () => config)
    seedAccount(auth, secrets, 'a-good-secret-value', { id: 'script', scopes: ['read'] })

    const attempts = config.maxLoginAttempts
    for (let index = 0; index < attempts; index++)
      expect(auth.accountFromBearer(`script:wrong-${index}`, '203.0.113.7')).toBeNull()

    expect(auth.accountFromBearer('script:a-good-secret-value', '203.0.113.7')).toBeNull()

    expect(auth.accountFromBearer('script:a-good-secret-value', '198.51.100.2')).toMatchObject({ id: 'script' })

    auth.dispose()
  })

  it('keeps a bearer credential working across a session rotation', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-good-password')
    seedAccount(auth, secrets, 'a-script-secret', { id: 'script', scopes: ['read'] })

    const outcome = auth.login('default', 'a-good-password', null)
    if (!outcome.ok)
      throw new Error('login failed')

    seedAccount(auth, secrets, 'a-different-password')
    expect(auth.validate(outcome.token)).toBeNull()
    expect(auth.authenticate({ cookieToken: null, bearerToken: 'script:a-script-secret' })).toMatchObject({ authenticated: true, method: 'token' })

    auth.revokeAccount('script')
    expect(auth.authenticate({ cookieToken: null, bearerToken: 'script:a-script-secret' }).authenticated).toBe(false)
  })

  it('prefers a live session when a request carries both credentials', async () => {
    const { auth, secrets } = await makeAuth()
    seedAccount(auth, secrets, 'a-script-secret', { id: 'script', scopes: ['read'] })
    seedAccount(auth, secrets, 'a-good-password')

    const outcome = auth.login('default', 'a-good-password', null)
    if (!outcome.ok)
      throw new Error('login failed')

    const identity = auth.authenticate({ cookieToken: outcome.token, bearerToken: 'script:a-script-secret' })
    expect(identity.method).toBe('cookie')
    expect(identity.session?.token).toBe(outcome.token)
  })

  it('reports a credential as a flag, never as a value', async () => {
    const { auth, secrets } = await makeAuth()
    expect(auth.sessionView(false).apiTokenSet).toBe(false)

    const { secret } = secrets.createAccount({ id: 'script', scopes: ['read'] })
    const view = auth.sessionView(true)
    expect(view.apiTokenSet).toBe(true)
    expect(JSON.stringify(view)).not.toContain(secret)
  })

  it('stores a generated secret as a hash only', async () => {
    const { secrets, file } = await makeAuth()
    const { secret } = secrets.createAccount({ id: 'script', scopes: ['read'] })
    expect(await fs.promises.readFile(file, 'utf8')).not.toContain(secret)
    if (process.platform !== 'win32')
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('reads a file that names no account', async () => {
    const { file } = await makeAuth()
    await fs.promises.writeFile(file, JSON.stringify({ password: null, telegram: null }))
    expect(new SecretsStore(file).passwordSet).toBe(false)
  })
})

/** With trustProxy the per-address key is the leftmost X-Forwarded-For, which a client can respell per attempt. */
describe('login limits that do not trust the address', () => {
  async function limited(limits: ConstructorParameters<typeof AuthService>[2]) {
    const { secrets, config } = await makeAuth()
    const auth = new AuthService(secrets, () => config, limits)
    seedAccount(auth, secrets, 'a-good-password')
    return auth
  }

  it('caps the guesses across every address, a correct one included', async () => {
    const auth = await limited({ globalFailureBudget: 3 })
    for (let index = 0; index < 3; index++)
      expect(auth.login('default', 'wrong', `198.51.100.${index}`)).toMatchObject({ ok: false, status: 401 })

    const refused = auth.login('default', 'a-good-password', '198.51.100.99')
    expect(refused).toMatchObject({ ok: false, status: 429 })
    expect((refused as { retryAfterMs?: number }).retryAfterMs).toBeGreaterThan(0)
    auth.dispose()
  })

  it('opens again once the window closes', async () => {
    vi.useFakeTimers()
    try {
      const auth = await limited({ globalFailureBudget: 1, globalFailureWindowMs: 60_000 })
      auth.login('default', 'wrong', '198.51.100.1')
      expect(auth.login('default', 'a-good-password', '198.51.100.2')).toMatchObject({ status: 429 })
      vi.advanceTimersByTime(60_000)
      expect(auth.login('default', 'a-good-password', '198.51.100.2')).toMatchObject({ ok: true })
      auth.dispose()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('bounds the per-address records on insert, not only in the sweep', async () => {
    const auth = await limited({ maxAttemptRecords: 3, globalFailureBudget: 1000 })
    for (let index = 0; index < 10; index++)
      auth.login('default', 'wrong', `203.0.113.${index}`)
    expect(auth.attemptRecords()).toBe(3)
    auth.dispose()
  })
})
