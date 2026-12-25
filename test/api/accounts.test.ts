import type { Fixture } from './fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture } from './fixture'

/** Account writes answer the refusal a person can act on, and never lock the panel out. */

const fixtures: Fixture[] = []

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function login(created: Fixture, id: string, secret: string): Promise<string> {
  const response = await created.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, secret }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')!.split(';')[0]!
}

async function signedIn(): Promise<{ created: Fixture, cookie: string }> {
  const created = await makeFixture({ password: 'correct horse' })
  fixtures.push(created)
  return { created, cookie: await login(created, 'default', 'correct horse') }
}

async function send(created: Fixture, cookie: string, method: string, url: string, body?: unknown): Promise<Response> {
  return created.app.request(url, {
    method,
    headers: { 'content-type': 'application/json', cookie },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

describe('creating an account', () => {
  it('answers 409 only for a duplicate id', async () => {
    const { created, cookie } = await signedIn()
    const response = await send(created, cookie, 'POST', '/api/auth/accounts', { id: 'default', scopes: ['read'] })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ code: 'ACCOUNT_EXISTS' })
  })

  it('answers 400 INVALID_INPUT for an id the store refuses', async () => {
    const { created, cookie } = await signedIn()
    const response = await send(created, cookie, 'POST', '/api/auth/accounts', { id: 'Not A Slug!', scopes: ['read'] })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('refuses an empty scope list at the schema', async () => {
    const { created, cookie } = await signedIn()
    const response = await send(created, cookie, 'POST', '/api/auth/accounts', { id: 'nobody', scopes: [] })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('stores the server grant it is given, on create and on change', async () => {
    const { created, cookie } = await signedIn()
    const posted = await send(created, cookie, 'POST', '/api/auth/accounts', { id: 'agent', scopes: ['read', 'lifecycle'], servers: ['gateway'] })
    expect(posted.status).toBe(201)
    expect(created.globalSecrets.account('agent')?.servers).toEqual(['gateway'])

    // `[]` is "no server" and must survive as an empty list, not be read as "no limit".
    const emptied = await send(created, cookie, 'PATCH', '/api/auth/accounts/agent', { servers: [] })
    expect(emptied.status).toBe(200)
    expect(created.globalSecrets.account('agent')?.servers).toEqual([])

    // `null` lifts the narrowing again.
    await send(created, cookie, 'PATCH', '/api/auth/accounts/agent', { servers: null })
    expect(created.globalSecrets.account('agent')?.servers).toBeUndefined()
  })
})

describe('changing an account', () => {
  it('refuses an empty scope list with a 400, not a 500', async () => {
    const { created, cookie } = await signedIn()
    created.globalSecrets.createAccount({ id: 'other', label: 'other', scopes: ['read'], secret: 'other-secret' })
    const response = await send(created, cookie, 'PATCH', '/api/auth/accounts/other', { scopes: [] })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('refuses disabling the account making the request', async () => {
    const { created, cookie } = await signedIn()
    created.globalSecrets.createAccount({ id: 'other', label: 'other', scopes: ['admin'], secret: 'other-secret' })
    const response = await send(created, cookie, 'PATCH', '/api/auth/accounts/default', { enabled: false })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'CANNOT_REVOKE_SELF' })
    expect(created.globalSecrets.account('default')?.enabled).toBe(true)
  })

  it('refuses taking `admin` from the last admin', async () => {
    const { created, cookie } = await signedIn()
    created.globalSecrets.createAccount({ id: 'viewer', label: 'viewer', scopes: ['read'], secret: 'viewer-secret' })
    const response = await send(created, cookie, 'PATCH', '/api/auth/accounts/default', { scopes: ['read', 'config'] })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'LAST_ADMIN' })
    expect(created.globalSecrets.account('default')?.scopes).toContain('admin')
  })

  it('lets you drop your own `admin` while another admin keeps it', async () => {
    const { created, cookie } = await signedIn()
    created.globalSecrets.createAccount({ id: 'boss', label: 'boss', scopes: ['admin'], secret: 'boss-secret' })
    const response = await send(created, cookie, 'PATCH', '/api/auth/accounts/default', { scopes: ['read'] })
    expect(response.status).toBe(200)
  })

  it('lets an admin change another account when an admin remains', async () => {
    const { created, cookie } = await signedIn()
    created.globalSecrets.createAccount({ id: 'other', label: 'other', scopes: ['admin'], secret: 'other-secret' })
    const response = await send(created, cookie, 'PATCH', '/api/auth/accounts/other', { scopes: ['read'], enabled: false })
    expect(response.status).toBe(200)
  })
})

describe('signing in', () => {
  it('answers a throttle as LOGIN_THROTTLED, apart from a wrong secret', async () => {
    const created = await makeFixture({ password: 'correct horse' })
    fixtures.push(created)
    const attempt = async (): Promise<Response> => created.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'default', secret: 'wrong' }),
    })
    const first = await attempt()
    expect(first.status).toBe(401)
    expect(await first.json()).toMatchObject({ code: 'LOGIN_FAILED' })
    let last = first
    for (let tries = 0; tries < 20 && last.status !== 429; tries++)
      last = await attempt()
    expect(last.status).toBe(429)
    expect(last.headers.get('retry-after')).not.toBeNull()
    expect(await last.json()).toMatchObject({ code: 'LOGIN_THROTTLED', detail: { retryAfterMs: expect.any(Number) } })
  })
})

describe('temporary access', () => {
  const HOUR = 60 * 60_000
  afterEach(() => {
    vi.useRealTimers()
  })

  async function granted(scopes = ['admin']) {
    const { created, cookie } = await signedIn()
    const { secret } = created.globalSecrets.createAccount({ id: 'agent', scopes: ['read'] })
    const answer = await send(created, cookie, 'PATCH', '/api/auth/accounts/agent', { temporary: { scopes, minutes: 60 } })
    expect(answer.status).toBe(200)
    const asAgent = (method: string, url: string, body?: unknown) => created.app.request(url, {
      method,
      headers: { 'content-type': 'application/json', 'authorization': `Bearer agent:${secret}` },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    return { created, cookie, secret, asAgent, account: (await answer.json() as { account: { scopes: string[], temporary?: { scopes: string[], until: number } } }).account }
  }

  it('adds scopes until the time is up, then drops them without anyone acting', async () => {
    const { created, asAgent, account } = await granted(['config'])
    expect(account).toMatchObject({ scopes: ['read'], temporary: { scopes: ['config'] } })
    expect(account.temporary!.until - Date.now()).toBeGreaterThan(HOUR - 10_000)
    expect((await asAgent('POST', '/api/workspaces', { id: 'extra' })).status).toBe(201)

    vi.useFakeTimers({ toFake: ['Date'], now: account.temporary!.until + 1 })
    expect((await asAgent('POST', '/api/workspaces', { id: 'later' })).status).toBe(403)
    expect((await asAgent('GET', '/api/state')).status).toBe(200)
    expect(created.globalSecrets.listAccounts().find(entry => entry.id === 'agent')).not.toHaveProperty('temporary')
  })

  it('cannot be used to keep the access: no account, no UI, no switching the guard off', async () => {
    const { created, secret } = await granted()
    const cookie = await login(created, 'agent', secret)
    expect((await send(created, cookie, 'GET', '/api/audit')).status, 'it is an admin meanwhile').toBe(200)
    const attempts: Array<[string, string, unknown?]> = [
      ['PATCH', '/api/auth/accounts/agent', { scopes: ['admin'] }],
      ['POST', '/api/auth/accounts', { id: 'mine', scopes: ['admin'] }],
      ['DELETE', '/api/auth/password'],
      ['PATCH', '/api/settings', { control: { auth: { enabled: false } } }],
      ['POST', '/api/settings/ui'],
    ]
    for (const [method, url, body] of attempts) {
      const response = await send(created, cookie, method, url, body)
      expect(response.status, `${method} ${url}`).toBe(403)
      expect(await response.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
    }
  })

  it('does not count as an admin the panel can fall back on', async () => {
    const { created, cookie } = await granted()
    const response = await send(created, cookie, 'PATCH', '/api/auth/accounts/default', { scopes: ['read'] })
    expect(await response.json()).toMatchObject({ code: 'LAST_ADMIN' })
  })

  it('ends a live feed that only the grant allowed', async () => {
    const { created, cookie } = await signedIn()
    const { secret } = created.globalSecrets.createAccount({ id: 'edge', scopes: ['proxy'] })
    await send(created, cookie, 'PATCH', '/api/auth/accounts/edge', { temporary: { scopes: ['read'], minutes: 60 } })
    const headers = { authorization: `Bearer edge:${secret}` }
    const response = await created.app.request('/api/events', { headers })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    expect((await reader.read()).done).toBe(false)

    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + HOUR + 1 })
    // What the ping does every 15 s.
    created.auth.notifyCredentialsChanged()
    const ended = (async () => {
      while (!(await reader.read()).done);
      return true
    })()
    expect(await ended).toBe(true)
    expect((await created.app.request('/api/events', { headers })).status).toBe(403)
  })

  it('ends at once on request, and refuses a length out of range', async () => {
    const { created, cookie, asAgent } = await granted()
    expect((await send(created, cookie, 'PATCH', '/api/auth/accounts/agent', { temporary: null })).status).toBe(200)
    expect((await asAgent('GET', '/api/audit')).status).toBe(403)
    for (const minutes of [0, 1.5, 7 * 24 * 60 + 1])
      expect((await send(created, cookie, 'PATCH', '/api/auth/accounts/agent', { temporary: { scopes: ['admin'], minutes } })).status).toBe(400)
  })
})
