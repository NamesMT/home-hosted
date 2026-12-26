import type { Fixture } from './fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture } from './fixture'

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0)) await created.cleanup()
})

const APP = { id: 'app', host: 'app.lan', target: 'external', url: 'http://10.0.0.5:8080', access: { signIn: true } } as const

async function setup() {
  const created = await makeFixture({ password: 'admin-password' })
  fixtures.push(created)
  created.proxy.update({ routes: [APP] })
  const { secret } = created.globalSecrets.createAccount({ id: 'guest', scopes: ['apps'] })
  const engine = { 'x-hh-gate': created.proxy.gateSecrets().engine, 'x-hh-route': 'app', 'x-hh-host': 'app.lan', 'x-hh-client': '203.0.113.9', 'x-hh-scheme': 'https' }
  const signIn = (body: object, headers: Record<string, string> = {}) => created.app.request('/_gate/sign-in', { method: 'POST', headers: { ...engine, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) })
  return { created, engine, secret, signIn }
}

describe('the sign-in in front of an app', () => {
  it('answers the engine alone', async () => {
    const { created, engine } = await setup()
    expect((await created.app.request('/_gate/check', { headers: engine })).status).toBe(401)
    for (const headers of [{}, { ...engine, 'x-hh-gate': 'guess' }, { ...engine, 'x-hh-route': 'gone' }])
      expect((await created.app.request('/_gate/check', { headers })).status).toBe(404)
    expect((await created.app.request('/_gate/sign-in', { method: 'POST' })).status, 'before its body is read').toBe(404)
  })

  it('signs a visitor in for this hostname, and lets them on', async () => {
    const { created, engine, secret, signIn } = await setup()
    const page = await created.app.request('/_gate/check', { headers: { ...engine, accept: 'text/html' } })
    expect(page.status).toBe(401)
    expect(await page.text()).toContain('Sign in to open app.lan')

    const answer = await signIn({ id: 'guest', secret }, { origin: 'https://app.lan' })
    expect(answer.status).toBe(200)
    const cookie = answer.headers.get('set-cookie')!
    expect(cookie).toMatch(/HttpOnly; SameSite=Lax; Secure/)
    const check = (headers: Record<string, string>) => created.app.request('/_gate/check', { headers: { ...engine, cookie: cookie.split(';')[0]!, ...headers } })
    expect((await check({})).status).toBe(204)
    expect((await check({ 'x-hh-host': 'other.lan' })).status).toBe(401)
  })

  it('counts wrong secrets against the visitor\'s address, not the engine\'s', async () => {
    const { secret, signIn } = await setup()
    let last = 0
    for (let tries = 0; tries < 12 && last !== 429; tries++)
      last = (await signIn({ id: 'guest', secret: 'wrong' })).status
    expect(last).toBe(429)
    expect((await signIn({ id: 'guest', secret }, { 'x-hh-client': '198.51.100.7' })).status).toBe(200)
  })

  it('signs in an account limited to one of two apps on a hostname', async () => {
    const { created, engine, signIn } = await setup()
    const server = { host: 'app.lan', target: 'server', workspace: 'default', access: { signIn: true } } as const
    created.proxy.update({ routes: [{ ...server, id: 'app', server: 'a' }, { ...server, id: 'wiki', path: '/wiki', server: 'b' }] })
    const { secret } = created.globalSecrets.createAccount({ id: 'sam', scopes: ['apps'], servers: ['b'] })
    const answer = await signIn({ id: 'sam', secret })
    expect(answer.status).toBe(200)
    const check = async (route: string) => (await created.app.request('/_gate/check', { headers: { ...engine, 'x-hh-route': route, 'cookie': answer.headers.get('set-cookie')!.split(';')[0]! } })).status
    expect([await check('wiki'), await check('app')]).toEqual([204, 403])
  })

  it('opens nothing while the panel has its first-run secret, and says so only to an account', async () => {
    const { created, secret, signIn } = await setup()
    vi.spyOn(created.auth, 'usingDefaultPassword', 'get').mockReturnValue(true)
    expect(await (await signIn({ id: 'guest', secret })).text()).toContain('first-run secret')
    expect(await (await signIn({ id: 'guest', secret: 'wrong' })).text()).not.toContain('first-run secret')
  })

  it('tells an account that only opens apps nothing about the panel\'s servers', async () => {
    const { created, secret } = await setup()
    const reader = created.globalSecrets.createAccount({ id: 'reader', scopes: ['read'] })
    const health = async (credential: string) => await (await created.app.request('/healthz', { headers: { authorization: `Bearer ${credential}` } })).json()
    expect(await health(`guest:${secret}`)).not.toHaveProperty('servers')
    expect(await health(`reader:${reader.secret}`)).toHaveProperty('servers')
  })

  it('refuses another site\'s form, and an account without `apps`', async () => {
    const { created, secret, signIn } = await setup()
    expect((await signIn({ id: 'guest', secret }, { origin: 'https://evil.example' })).status).toBe(403)
    const reader = created.globalSecrets.createAccount({ id: 'reader', scopes: ['read'] })
    const refused = await signIn({ id: 'reader', secret: reader.secret })
    expect(refused.status).toBe(403)
    expect(refused.headers.get('set-cookie')).toBeNull()
  })

  it('gives an account that only opens apps no session in the panel', async () => {
    const { created, secret } = await setup()
    const answer = await created.app.request('/api/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'guest', secret }) })
    expect(answer.status).toBe(401)
    expect(answer.headers.get('set-cookie')).toBeNull()
  })
})

describe('the access rule of a route', () => {
  const patch = async (created: Fixture, path: string, body: object) => {
    const { secret } = created.globalSecrets.createAccount({ id: `p${Math.random().toString(36).slice(2, 8)}`, scopes: ['proxy', 'config'] })
    const { accounts } = { accounts: created.globalSecrets.listAccounts() }
    return await created.app.request(path, { method: 'PATCH', headers: { 'content-type': 'application/json', 'authorization': `Bearer ${accounts.at(-1)!.id}:${secret}` }, body: JSON.stringify(body) })
  }

  it('outlives a save by a client that does not know it, and ends only with `null`', async () => {
    const { created } = await setup()
    const { access: _access, ...known } = APP
    expect((await patch(created, '/api/proxy', { routes: [{ ...known, path: '/x' }] })).status).toBe(200)
    expect(created.proxy.config.routes[0]).toMatchObject({ path: '/x', access: { signIn: true } })
    expect((await patch(created, '/api/proxy', { routes: [{ ...known, id: 'renamed', path: '/x' }] })).status).toBe(200)
    expect(created.proxy.config.routes[0]).toMatchObject({ id: 'renamed', access: { signIn: true } })
    expect((await patch(created, '/api/proxy', { routes: [{ ...known, id: 'moved', host: 'new.lan' }, { ...known, id: 'other', host: 'else.lan', url: 'http://10.0.0.9' }] })).status).toBe(200)
    expect(created.proxy.config.routes.map(route => route.access?.signIn), 'a new id and hostname at once').toEqual([true, undefined])
    created.proxy.update({ routes: [{ ...APP, id: 'renamed' }] })
    expect((await patch(created, '/api/proxy/routes/renamed', { access: null })).status).toBe(200)
    expect(created.proxy.config.routes[0]).not.toHaveProperty('access')
  })

  it('is refused when it lets nobody in, names no network, or guards the panel twice', async () => {
    const { created } = await setup()
    for (const change of [{ access: {} }, { access: { networks: ['lan'] } }, { access: { signIn: true }, target: 'panel' }])
      expect((await patch(created, '/api/proxy/routes/app', change)).status, JSON.stringify(change)).toBe(400)
  })
})

describe('the page in front of a sleeping app', () => {
  it('wakes the server its route names, for the engine alone', async () => {
    const { created, engine } = await setup()
    created.proxy.update({ routes: [{ id: 'app', host: 'app.lan', target: 'server', workspace: 'default', server: 'a' }] })
    const wake = vi.fn(() => 'starting' as 'starting' | 'failed')
    Object.assign(created.panel, { wake })
    expect((await created.app.request('/_gate/wake', { headers: { ...engine, 'x-hh-gate': 'guess' } })).status).toBe(404)
    expect(wake).not.toHaveBeenCalled()
    const page = await created.app.request('/_gate/wake', { headers: { ...engine, accept: 'text/html' } })
    expect(wake).toHaveBeenCalledExactlyOnceWith('default', 'a')
    expect([page.status, page.headers.get('retry-after')]).toEqual([503, '2'])
    expect(await page.text()).toContain('Starting app.lan')
    wake.mockReturnValue('failed')
    const refused = await created.app.request('/_gate/wake', { headers: engine })
    expect([refused.status, refused.headers.get('retry-after')]).toEqual([503, '30'])
    expect(await refused.json()).toMatchObject({ code: 'SERVER_ASLEEP' })
  })
})
