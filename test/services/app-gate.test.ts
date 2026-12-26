import type { GateAccount } from '#src/services/app-gate'
import { describe, expect, it } from 'vitest'
import { gateAccount, gateCookie, mayOpenApp } from '#src/services/app-gate'
import { guardHandlers, isGateUpstream, signInRoutes } from '#src/services/proxy-gate'
import { documentUpstreams } from '#src/services/proxy-routes'
import { isNetwork } from '#src/shared/proxy-validate'

const KEY = 'k'.repeat(43)
const DAY = 86_400_000
const account = (more: Partial<GateAccount> = {}): GateAccount => ({ id: 'guest', enabled: true, updatedAt: 5, scopes: ['apps'], ...more })

describe('the cookie of a guarded app', () => {
  const { value } = gateCookie(KEY, account(), 'app.test', 0)
  const read = (cookie: string | undefined, host = 'app.test', now = 1, known: GateAccount | null = account(), key = KEY) => gateAccount(key, cookie, host, () => known, now)

  it('names its account on its own hostname until it ends', () => {
    expect(read(value)?.id).toBe('guest')
    expect(read(value, 'other.test')).toBeNull()
    expect(read(value, 'app.test', 7 * DAY)).toBeNull()
  })

  it('ends with any change to the account', () => {
    expect(read(value, 'app.test', 1, account({ updatedAt: 6 }))).toBeNull()
    expect(read(value, 'app.test', 1, account({ enabled: false }))).toBeNull()
    expect(read(value, 'app.test', 1, null)).toBeNull()
  })

  it('is refused when anything about it was made up', () => {
    const [body, mac] = value.split('.')
    for (const forged of [undefined, '', '.', body, `${body}.`, `.${mac}`, `${body}x.${mac}`, `${value}.x`])
      expect(read(forged), String(forged)).toBeNull()
    expect(read(value, 'app.test', 1, account(), 'z'.repeat(43))).toBeNull()
  })
})

describe('who may open an app', () => {
  const web = { target: 'server', workspace: 'default', server: 'web' } as const
  const nas = { target: 'external', workspace: '', server: '' } as const

  it('needs the `apps` scope, which no other scope but `admin` includes', () => {
    expect(mayOpenApp(account(), web)).toBe(true)
    expect(mayOpenApp(account({ scopes: ['admin'] }), nas)).toBe(true)
    expect(mayOpenApp(account({ scopes: ['read', 'logs', 'lifecycle', 'config', 'proxy'] }), web)).toBe(false)
    expect(mayOpenApp(account({ enabled: false }), web)).toBe(false)
    expect(mayOpenApp(account({ scopes: ['read'], temporary: { scopes: ['apps'], until: Date.now() + DAY } }), web)).toBe(true)
  })

  it('stays inside the account\'s limits', () => {
    expect(mayOpenApp(account({ servers: ['web'] }), web)).toBe(true)
    expect(mayOpenApp(account({ servers: ['db'] }), web)).toBe(false)
    expect(mayOpenApp(account({ workspaces: ['media'] }), web)).toBe(false)
    expect(mayOpenApp(account({ servers: ['web'] }), nas), 'an address no limit can name').toBe(false)
  })
})

describe('what the engine runs before an app', () => {
  const gate = { dial: '127.0.0.1:3999', tls: false, secret: 's' }

  it('closes a route it cannot ask about, or whose rule lets nobody in', () => {
    const refusal = (handlers: any[]) => handlers[0].routes[0]
    expect(refusal(guardHandlers({ id: 'a', access: { signIn: true } }, undefined)).handle[0].status_code).toBe(403)
    expect(refusal(guardHandlers({ id: 'a', access: {} }, gate))).toMatchObject({ handle: [{ status_code: 403 }] })
    expect(refusal(guardHandlers({ id: 'a', access: {} }, gate)), 'for every address').not.toHaveProperty('match')
    expect(guardHandlers({ id: 'a' }, gate)).toEqual([])
  })

  it('leads to fixed panel routes, which are not the panel being served', () => {
    const routes = signInRoutes([{ id: 'a', host: 'A.test', path: '/x', access: { signIn: true } }, { id: 'b', host: 'a.test', path: '', access: { signIn: true } }] as never, gate)
    expect(routes.map((route: any) => route.match[0])).toEqual([{ host: ['a.test'], path: ['/.home-hosted/sign-in'] }, { host: ['a.test'], path: ['/.home-hosted/sign-out'] }])
    expect(documentUpstreams([...routes, ...guardHandlers({ id: 'a', access: { signIn: true } }, gate)])).toEqual([])
    expect(documentUpstreams([{ upstreams: [{ dial: gate.dial }] }])).toHaveLength(1)
    for (const uri of ['/_gate/../api/state', '/api/state', '/_gate/check?x', '{http.request.uri}'])
      expect(isGateUpstream({ rewrite: { uri } }), uri).toBe(false)
  })
})

it('tells an address or a range from anything else', () => {
  for (const network of ['10.0.0.1', '192.168.1.0/24', '0.0.0.0/0', '::1', 'fd00::/8', '2001:db8::1'])
    expect(isNetwork(network), network).toBe(true)
  for (const network of ['', 'lan', '10.0.0', '10.0.0.0/33', '10.0.0.256', '192.168.01.0/24', '10.0.0.0/08', 'fe80::1/064', '10.0.0.0/8/8', '10.0.0.0.', 'fd00::/129', 'fe80::1%eth0', '1.2.3.4/', ':::'])
    expect(isNetwork(network), network).toBe(false)
})

it('refuses only visitors from outside the listed networks', () => {
  const [guard] = guardHandlers({ id: 'app', access: { networks: ['10.0.0.0/8'] } }, undefined) as any[]
  expect(guard.routes).toMatchObject([{ match: [{ not: [{ remote_ip: { ranges: ['10.0.0.0/8'] } }] }], handle: [{ status_code: 403 }] }])
})
