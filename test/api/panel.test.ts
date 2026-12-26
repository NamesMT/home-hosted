import type { AppState, RestorePlan } from '#src/shared/contracts'
import type { Fixture } from './fixture'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { generateAccountSecret, SecretsStore } from '#src/config/secrets'
import { missingServer } from '#src/helpers/action-result'
import { homeFingerprint } from '#src/helpers/paths'
import { backupLocalResponseSchema, healthResponseSchema, serverSchema } from '#src/shared/contracts'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []

async function fixture(options?: Parameters<typeof makeFixture>[0]): Promise<Fixture> {
  const created = await makeFixture(options)
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function form(app: Fixture['app'], url: string, method: string, body: unknown): Promise<Response> {
  return app.request(url, {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function setApiToken(created: Fixture, token: string, id = 'script'): string {
  new SecretsStore(path.join(created.dir, '.hh', '.control-secrets.json'), undefined, 'global')
    .createAccount({ id, label: id, scopes: ['read', 'lifecycle', 'config', 'admin'], secret: token })
  return `${id}:${token}`
}

async function signIn(created: Fixture, password: string): Promise<string> {
  const response = await form(created.app, '/api/auth/login', 'POST', { id: 'default', secret: password })
  expect(response.status).toBe(200)
  const setCookie = response.headers.get('set-cookie')
  expect(setCookie).toContain('hh_session=')
  return setCookie!.split(';')[0]!
}

describe('auth guard', () => {
  it('demands a session for /api once a password is set', async () => {
    const created = await fixture({ password: 'correct horse' })
    const response = await created.app.request('/api/state')

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTH_REQUIRED' })
  })

  it('keeps the session, login and the OpenAPI document readable before signing in', async () => {
    const created = await fixture({ password: 'correct horse' })

    expect((await created.app.request('/api/auth/session')).status).toBe(200)
    expect((await created.app.request('/openapi/spec.json')).status).toBe(200)
  })

  it('rejects a state-changing request whose Origin is another host', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/start-all', {
      method: 'POST',
      headers: { origin: 'http://evil.test' },
    })

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'CROSS_ORIGIN' })
  })

  it('accepts a same-origin state-changing request', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/start-all', {
      method: 'POST',
      headers: { origin: 'http://localhost', host: 'localhost' },
    })

    expect(response.status).toBe(200)
  })

  it('refuses a remote caller when auth is on but no password is set', async () => {
    const local = await fixture({ ip: '127.0.0.1' })
    expect((await local.app.request('/api/state')).status).toBe(200)

    const remote = await fixture({ ip: '10.0.0.5' })
    const response = await remote.app.request('/api/state')
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTH_UNARMED' })
  })

  it('with auth off, refuses anything that is not this machine — including a relayed loopback request', async () => {
    const local = await fixture()
    local.settings.updateControl({ auth: { enabled: false } })
    expect((await local.app.request('/api/state')).status).toBe(200)

    const relayed = await local.app.request('/api/state', { headers: { 'x-forwarded-for': '203.0.113.9' } })
    expect(relayed.status).toBe(401)
    expect(await relayed.json()).toMatchObject({ code: 'AUTH_DISABLED_REMOTE' })

    const remote = await fixture({ ip: '10.0.0.5' })
    remote.settings.updateControl({ auth: { enabled: false } })
    const response = await remote.app.request('/api/state')
    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'AUTH_DISABLED_REMOTE' })
  })

  it('with auth off, still lets a bearer credential through from anywhere', async () => {
    const remote = await fixture({ ip: '10.0.0.5' })
    remote.settings.updateControl({ auth: { enabled: false } })
    const token = generateAccountSecret()
    const bearer = setApiToken(remote, token)
    expect((await remote.app.request('/api/state', { headers: { authorization: `Bearer ${bearer}` } })).status).toBe(200)
  })
})

describe('auth routes', () => {
  it('rejects a wrong secret without a cookie', async () => {
    const created = await fixture({ password: 'correct horse' })
    const response = await form(created.app, '/api/auth/login', 'POST', { id: 'default', secret: 'wrong' })

    expect(response.status).toBe(401)
    expect(await response.json()).toMatchObject({ code: 'LOGIN_FAILED' })
    expect(response.headers.get('set-cookie')).toBeNull()
  })

  /** Confirming that an id exists would make login an account-enumeration oracle. */
  it('answers the same for an unknown id as for a wrong secret', async () => {
    const created = await fixture({ password: 'correct horse' })
    const unknownId = await form(created.app, '/api/auth/login', 'POST', { id: 'ghost', secret: 'correct horse' })
    const wrongSecret = await form(created.app, '/api/auth/login', 'POST', { id: 'default', secret: 'wrong' })

    expect(unknownId.status).toBe(wrongSecret.status)
    const [a, b] = [await unknownId.json(), await wrongSecret.json()] as [Record<string, unknown>, Record<string, unknown>]
    expect(a.message).toBe(b.message)
    expect(a.code).toBe(b.code)
  })

  it('exchanges the password for a session the guard accepts', async () => {
    const created = await fixture({ password: 'correct horse' })

    const cookie = await signIn(created, 'correct horse')
    const response = await created.app.request('/api/state', { headers: { cookie } })

    expect(response.status).toBe(200)
    const state = await response.json() as AppState
    expect(state.dataRoot).toBe(created.dir)
    expect(state.workspaces.map(workspace => workspace.configPath)).toEqual([created.store.path])
  })

  it('clears the cookie on logout even when the session already expired', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')
    created.auth.logoutAll()

    const response = await created.app.request('/api/auth/logout', { method: 'POST', headers: { cookie } })
    expect(response.status).toBe(200)
    expect(response.headers.get('set-cookie')?.toLowerCase()).toContain('max-age=0')
  })

  it('still refuses a cross-site logout', async () => {
    const created = await fixture({ password: 'correct horse' })
    const response = await created.app.request('http://127.0.0.1:3999/api/auth/logout', { method: 'POST', headers: { origin: 'https://evil.example' } })
    expect(response.status).toBe(403)
  })

  it('clears the cookie on logout', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')

    const response = await created.app.request('/api/auth/logout', { method: 'POST', headers: { cookie } })
    expect(response.status).toBe(200)

    const cleared = response.headers.get('set-cookie')!
    expect(cleared).toContain('hh_session=')
    expect(cleared.toLowerCase()).toContain('max-age=0')

    expect((await created.app.request('/api/state', { headers: { cookie } })).status).toBe(401)
  })

  it('refuses to turn authentication off while the panel is bound beyond loopback', async () => {
    const created = await fixture({ password: 'correct horse' })
    created.settings.updateControl({ host: 'lan', auth: { enabled: false } })
    const cookie = await signIn(created, 'correct horse')

    const response = await created.app.request('/api/auth/password', { method: 'DELETE', headers: { cookie } })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'EXPOSED_WITHOUT_PASSWORD' })
  })

  /** The proxy exposure guard runs only when a route is written, so clearing the password must check it too. */
  it('refuses to turn authentication off while a proxy route serves the panel', async () => {
    const created = await fixture({ password: 'correct horse' })
    created.settings.updateProxy({
      enabled: true,
      routes: [{ id: 'panel', host: 'panel.lan', target: 'panel', tls: 'auto' }],
    })
    const cookie = await signIn(created, 'correct horse')

    const response = await created.app.request('/api/auth/password', { method: 'DELETE', headers: { cookie } })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED' })
    expect(created.auth.passwordSet).toBe(true)
  })

  /** After a revert or a refused apply, the engine serves a name the table no longer has. */
  it('refuses to turn authentication off while the engine still serves the panel', async () => {
    const created = await fixture({ password: 'correct horse' })
    created.settings.updateProxy({ enabled: true, routes: [] })
    const cookie = await signIn(created, 'correct horse')
    vi.spyOn(created.proxy, 'servedPanelHosts').mockReturnValue(['old.example.com'])

    const removed = await created.app.request('/api/auth/password', { method: 'DELETE', headers: { cookie } })
    const patched = await created.app.request('/api/settings', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ control: { auth: { enabled: false } } }),
    })
    for (const response of [removed, patched]) {
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED', message: expect.stringContaining('old.example.com') })
    }
    expect(created.settings.control.auth.enabled).toBe(true)
  })

  it('demands the current secret to change your own', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')

    const missing = await created.app.request('/api/auth/accounts/me/secret', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ newSecret: 'next password' }),
    })
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ code: 'INVALID_INPUT' })

    const wrong = await created.app.request('/api/auth/accounts/me/secret', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ currentSecret: 'nope', newSecret: 'next password' }),
    })
    expect(wrong.status).toBe(401)
    expect(await wrong.json()).toMatchObject({ code: 'CURRENT_PASSWORD_WRONG' })
  })

  it('accepts a short custom secret while exposed', async () => {
    const created = await fixture({ password: 'correct horse' })
    created.settings.updateControl({ host: 'lan' })
    const cookie = await signIn(created, 'correct horse')

    const response = await created.app.request('/api/auth/accounts/me/secret', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ currentSecret: 'correct horse', newSecret: 'short' }),
    })
    expect(response.status).toBe(200)
    expect(created.auth.passwordTooShort).toBe(true)
  })

  it('accepts a short secret on a loopback-only panel, and flags it', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')

    const response = await created.app.request('/api/auth/accounts/me/secret', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ currentSecret: 'correct horse', newSecret: 'short' }),
    })
    expect(response.status).toBe(200)
    expect(created.auth.passwordTooShort).toBe(true)
    const moved = await created.app.request('/api/settings', {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ control: { host: 'lan' } }),
    })
    expect(moved.status).toBe(200)
  })
})

describe('healthz', () => {
  it('answers anonymously with the status line only', async () => {
    const created = await fixture()
    const response = await created.app.request('/healthz')

    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body.status).toBe('ok')
    expect(typeof body.uptimeMs).toBe('number')
    expect('servers' in body).toBe(false)
    expect('hostAlerts' in body).toBe(false)
  })

  /** A CLI with no `run.json` asks `/healthz` whose panel holds the port: two homes may share one. */
  it('names its home to a loopback caller, and to nobody else', async () => {
    const local = await fixture({ ip: '127.0.0.1' })
    expect((await (await local.app.request('/healthz')).json() as { home?: string }).home).toBe(homeFingerprint())

    const relayed = await local.app.request('/healthz', { headers: { 'x-forwarded-for': '203.0.113.9' } })
    expect('home' in (await relayed.json() as object)).toBe(false)

    const remote = await fixture({ ip: '10.0.0.5' })
    expect('home' in (await (await remote.app.request('/healthz')).json() as object)).toBe(false)
  })

  it('reports degraded with 503 when an autostart server has crashed', async () => {
    const created = await fixture({
      views: [makeView('web', { status: 'crashed', config: { id: 'web', command: 'node', autostart: true } as never })],
    })

    const response = await created.app.request('/healthz')
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ status: 'degraded' })
  })

  it('reports degraded when a manually-started server has crashed', async () => {
    const created = await fixture({
      views: [makeView('web', { status: 'crashed', config: { id: 'web', command: 'node', autostart: false } as never })],
    })

    const response = await created.app.request('/healthz')
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ status: 'degraded' })
  })

  it('stays ok for a server someone deliberately stopped', async () => {
    // `stopped` already marks a deliberate stop, so it must not hold the panel degraded.
    const created = await fixture({
      views: [makeView('web', { status: 'stopped', config: { id: 'web', command: 'node', autostart: true } as never })],
    })

    expect(await (await created.app.request('/healthz')).json()).toMatchObject({ status: 'ok' })
  })

  /** The panel also stops an entry whose health budget is spent; only `stoppedByPanel` tells that apart. */
  it('reports degraded when the panel itself gave up on a server', async () => {
    const created = await fixture({
      views: [makeView('web', { status: 'stopped', stoppedByPanel: true, config: { id: 'web', command: 'node', autostart: true } as never })],
    })

    const response = await created.app.request('/healthz')
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ status: 'degraded' })
  })

  it('reports degraded when a running server is unhealthy', async () => {
    const created = await fixture({
      views: [makeView('web', { status: 'running', health: 'unhealthy', config: { id: 'web', command: 'node', autostart: true } as never })],
    })

    const response = await created.app.request('/healthz')
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ status: 'degraded' })
  })

  it('stays ok for an unhealthy server that is not running', async () => {
    // `health` keeps its last value through a stop, so a deliberately stopped server must not stay degraded.
    const created = await fixture({
      views: [makeView('web', { status: 'stopped', health: 'unhealthy', config: { id: 'web', command: 'node', autostart: true } as never })],
    })

    const response = await created.app.request('/healthz')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'ok' })
  })

  it('reports degraded for an entry blocked on its port', async () => {
    const created = await fixture({
      views: [makeView('web', { status: 'conflict', config: { id: 'web', command: 'node', autostart: true } as never })],
    })

    const response = await created.app.request('/healthz')
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ status: 'degraded' })
  })

  it('answers a body its own documented schema accepts, on both statuses', async () => {
    // The route's own schema, not a copy that could drift from the published one.
    const schema = healthResponseSchema

    const healthy = await fixture()
    const ok = await (await healthy.app.request('/healthz')).json()
    expect(schema(ok) instanceof type.errors, `200 body: ${JSON.stringify(schema(ok))}`).toBe(false)

    const degraded = await fixture({
      views: [makeView('web', { status: 'crashed', config: { id: 'web', command: 'node', autostart: true } as never })],
    })
    const bad = await (await degraded.app.request('/healthz')).json()
    expect(schema(bad) instanceof type.errors, `503 body: ${JSON.stringify(schema(bad))}`).toBe(false)
  })

  it('declares the health document as the 503 body, not the error envelope', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      paths: Record<string, { get: { responses: Record<string, { content?: Record<string, { schema?: Record<string, unknown> }> }> } }>
    }
    const content = spec.paths['/healthz']!.get.responses['503']!.content
    expect(content, 'the 503 must declare a body').toBeDefined()
    const schema = JSON.stringify(content)
    expect(schema, 'it is the health document').toContain('uptimeMs')
    expect(schema, 'and not the error envelope').not.toContain('"code"')
  })

  it('includes the counts and host alerts for an authenticated caller', async () => {
    const created = await fixture({
      password: 'correct horse',
      views: [
        makeView('web', { status: 'running' }),
        makeView('api', { status: 'crashed', health: 'unhealthy' }),
      ],
    })
    const cookie = await signIn(created, 'correct horse')

    const body = await (await created.app.request('/healthz', { headers: { cookie } })).json() as {
      servers: { total: number, running: number, crashed: number, unhealthy: number }
      hostAlerts: string[]
    }

    expect(body).not.toHaveProperty('authRequired')
    expect(body.servers).toEqual({ total: 2, running: 1, crashed: 1, unhealthy: 1 })
    expect(Array.isArray(body.hostAlerts)).toBe(true)
  })
})

describe('metrics', () => {
  it('scrapes as prometheus text and omits a sample it has no reading for', async () => {
    const created = await fixture({
      views: [
        makeView('web', { status: 'running', restarts: 2, responseMs: 12, resources: { rssBytes: 1024, cpuPercent: 3.5, processes: 1, sampledAt: 0 } as never }),
        makeView('idle'),
      ],
    })

    const response = await created.app.request('/api/metrics')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/plain')

    const text = await response.text()
    expect(text).toContain('hh_control_up 1')
    expect(text).toContain('hh_servers 2')
    expect(text).toContain('hh_server_up{server="web",workspace="default"} 1')
    expect(text).toContain('hh_server_up{server="idle",workspace="default"} 0')
    expect(text).toContain('hh_server_restarts{server="web",workspace="default"} 2')
    expect(text).toContain('hh_server_response_ms{server="web",workspace="default"} 12')
    expect(text).toContain('hh_server_rss_bytes{server="web",workspace="default"} 1024')
    expect(text).toContain('hh_server_cpu_percent{server="web",workspace="default"} 3.5')

    expect(text).not.toContain('hh_server_response_ms{server="idle"')
    expect(text).not.toContain('hh_server_rss_bytes{server="idle"')
    expect(text).not.toContain('hh_server_uptime_ratio_24h')
  })

  /** The panel publishes snapshots, not counters: no series may end in `_total` or be typed `counter`. */
  it('publishes no series whose name promises a monotonic counter', async () => {
    const created = await fixture({
      views: [makeView('web', {
        status: 'running',
        restarts: 2,
        responseMs: 12,
        resources: { rssBytes: 1024, cpuPercent: 3.5, processes: 1, sampledAt: 0 } as never,
      })],
    })
    const view = created.panel.getState().host
    vi.spyOn(created.panel, 'getState').mockReturnValue({
      ...created.panel.getState(),
      host: { ...view, sampledAt: 1, cpus: 8, cpuUsedPercent: 5, memoryUsedPercent: 40, swapUsedPercent: 1, loadAvg: [1, 1, 1], disks: [{ path: '/', totalBytes: 100, freeBytes: 50, usedPercent: 50 }] },
    })

    const text = await (await created.app.request('/api/metrics')).text()
    const names = [...text.matchAll(/^# (?:HELP|TYPE) (\w+)/gm)].map(match => match[1]!)
    expect(names.length, `scrape carried no series: ${text}`).toBeGreaterThan(10)

    for (const name of names) {
      expect(name, `${name} ends in _total, which promises a counter Prometheus can rate()`).not.toMatch(/_total$/)
      expect(text, `${name} is declared a counter, but every value here is a snapshot`).not.toMatch(new RegExp(`^# TYPE ${name} counter$`, 'm'))
    }
    expect(text).toContain('# TYPE hh_server_restarts gauge')
  })

  it('says in the HELP that a start someone asked for resets the restarts series', async () => {
    const created = await fixture({ views: [makeView('web', { restarts: 2 })] })
    const text = await (await created.app.request('/api/metrics')).text()

    const help = text.split('\n').find(line => line.startsWith('# HELP hh_server_restarts '))
    expect(help, 'the renamed series must be published with HELP text').toBeDefined()
    expect(help).toContain('resets')
    expect(help).toContain('0')
    expect(text).not.toContain('hh_server_restarts_total')
  })

  it('publishes the restarts value as it is when a start someone asked for ends the sequence', async () => {
    const created = await fixture({ views: [makeView('web', { restarts: 2 })] })
    const before = await (await created.app.request('/api/metrics')).text()
    expect(before).toContain('hh_server_restarts{server="web",workspace="default"} 2')

    const views = created.supervisor.views()
    views.splice(0, views.length, makeView('web', { restarts: 0 }))

    const after = await (await created.app.request('/api/metrics')).text()
    expect(after).toContain('hh_server_restarts{server="web",workspace="default"} 0')
  })

  /** `emptyHostView()` reports zeros with `sampledAt: null`; published, they would read as a healthy idle host. */
  it('publishes no host gauge before the host has been sampled', async () => {
    const created = await fixture()
    const empty = created.panel.getState().host
    expect(empty.sampledAt, 'the fixture starts unsampled, like a booting panel').toBeNull()

    const text = await (await created.app.request('/api/metrics')).text()
    for (const name of ['hh_host_cpu_used_percent', 'hh_host_memory_used_percent', 'hh_host_swap_used_percent', 'hh_host_load1_per_cpu', 'hh_host_disk_used_percent'])
      expect(text, name).not.toContain(name)
  })

  it('publishes the host CPU share, and omits it on a sample with no window yet', async () => {
    const created = await fixture()
    const view = created.panel.getState().host
    const sampled = { ...view, sampledAt: 1, cpus: 8, cpuUsedPercent: 12.5, memoryUsedPercent: 60, swapUsedPercent: 5, loadAvg: [4, 3, 2] }
    vi.spyOn(created.panel, 'getState').mockReturnValue({ ...created.panel.getState(), host: sampled })

    const text = await (await created.app.request('/api/metrics')).text()
    expect(text).toContain('hh_host_cpu_used_percent 12.50')
    expect(text).toContain('hh_host_load1_per_cpu 0.500')

    const first = { ...sampled, cpuUsedPercent: null }
    vi.spyOn(created.panel, 'getState').mockReturnValue({ ...created.panel.getState(), host: first })
    const fresh = await (await created.app.request('/api/metrics')).text()
    expect(fresh).not.toContain('hh_host_cpu_used_percent')
    expect(fresh).toContain('hh_host_memory_used_percent 60.00')
  })

  /** `diskPaths` is user config, and a Windows path's `\U` is not a valid exposition-format escape. */
  it('escapes a disk path that carries a backslash', async () => {
    const created = await fixture()
    const view = created.panel.getState().host
    const patched = { ...view, sampledAt: 1, disks: [{ path: 'C:\\Users\\me', totalBytes: 100, freeBytes: 50, usedPercent: 50 }] }
    vi.spyOn(created.panel, 'getState').mockReturnValue({ ...created.panel.getState(), host: patched })

    const text = await (await created.app.request('/api/metrics')).text()
    const line = text.split('\n').find(entry => entry.startsWith('hh_host_disk_used_percent'))
    expect(line).toBeDefined()
    expect(line).toContain('mount="C:\\\\Users\\\\me"')
    expect(line).not.toContain('C:\\Users\\me')
  })
})

function restorePlan(overrides: Partial<RestorePlan> = {}): RestorePlan {
  return {
    dryRun: true,
    encrypted: false,
    needsPassword: false,
    items: [],
    applied: [],
    skipped: [],
    restartRequired: false,
    reloaded: false,
    ...overrides,
  }
}

describe('the state frame carries no backup selection model', () => {
  it('omits `entries` and `files`, and still carries the policy', async () => {
    const created = await fixture()
    const state = await (await created.app.request('/api/state')).json() as {
      backups: Record<string, unknown>
    }

    expect(state.backups).not.toHaveProperty('entries')
    expect(state.backups).not.toHaveProperty('files')
    expect(state.backups).toMatchObject({ enabled: expect.any(Boolean), keep: expect.any(Number) })
    expect(state.backups).toHaveProperty('includePaths')
  })

  it('serves both halves from the dedicated route', async () => {
    const created = await fixture()
    const selection = await (await created.app.request('/api/backups')).json() as {
      dir: string
      entries: unknown[]
      files: unknown[]
    }

    expect(selection.entries.length).toBeGreaterThan(0)
    expect(Array.isArray(selection.files)).toBe(true)
    expect(typeof selection.dir).toBe('string')
    expect(selection).not.toHaveProperty('enabled')
  })
})

describe('/_hh/servers', () => {
  const token = { 'x-home-hosted-token': 'runtime-token' }
  const json = { ...token, 'content-type': 'application/json' }

  it('adds an entry with the /api validation, and lists it', async () => {
    const created = await fixture()
    const added = await created.app.request('/_hh/servers', { method: 'POST', headers: json, body: JSON.stringify({ id: 'web', command: 'node', args: ['server.js'], port: 6820 }) })
    expect(added.status).toBe(201)
    expect(await added.json()).toMatchObject({ server: { id: 'web', command: 'node', port: 6820 } })

    const duplicate = await created.app.request('/_hh/servers', { method: 'POST', headers: json, body: JSON.stringify({ id: 'web', command: 'node' }) })
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toMatchObject({ code: 'SERVER_EXISTS' })

    const typo = await created.app.request('/_hh/servers', { method: 'POST', headers: json, body: JSON.stringify({ id: 'api', command: 'node', prot: 1 }) })
    expect(typo.status).toBe(400)

    const listed = await created.app.request('/_hh/servers', { headers: token })
    expect(listed.status).toBe(200)
    expect(await listed.json()).toMatchObject({ workspaceId: 'default', servers: expect.any(Array) })
  })

  it('refuses a missing token, and a caller off this machine', async () => {
    expect((await (await fixture()).app.request('/_hh/servers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: 'web', command: 'node' }) })).status).toBe(403)
    const remote = await fixture({ ip: '10.0.0.5' })
    expect((await remote.app.request('/_hh/servers', { headers: token })).status).toBe(403)
  })

  /** A body parsed before the token check is pre-auth work proportional to the request. */
  it('refuses an unauthenticated caller before parsing the body', async () => {
    const created = await fixture()
    const oversized = JSON.stringify({ id: 'web', command: 'node', padding: 'A'.repeat(2_000_000) })
    const refused = await created.app.request('/_hh/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: oversized,
    })
    expect(refused.status, 'a missing token is 403, not a validation failure').toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'INVALID_TOKEN' })

    const secrets = await created.app.request('/_hh/servers/secrets/web', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { NOPE: 'value' } }),
    })
    expect(secrets.status).toBe(403)
    expect(await secrets.json()).toMatchObject({ code: 'INVALID_TOKEN' })

    const remote = await fixture({ ip: '10.0.0.5' })
    const offMachine = await remote.app.request('/_hh/servers', {
      method: 'POST',
      headers: { ...json },
      body: JSON.stringify({ id: 'web', command: 'node' }),
    })
    expect(offMachine.status).toBe(403)
    expect(await offMachine.json()).toMatchObject({ code: 'NOT_LOOPBACK' })
  })

  it('checks local credentials before validating control queries', async () => {
    const created = await fixture()
    const path = '/_hh/servers?unknown=1'
    const denied = await created.app.request(path)
    expect(denied.status).toBe(403)
    expect(await denied.json()).toMatchObject({ code: 'INVALID_TOKEN' })
    const relayed = await created.app.request(path, { headers: { ...token, 'x-forwarded-for': '203.0.113.1' } })
    expect(relayed.status).toBe(403)
    expect(await relayed.json()).toMatchObject({ code: 'NOT_LOOPBACK' })
    expect((await created.app.request(path, { headers: token })).status).toBe(400)
  })
})

describe('/_hh/backups', () => {
  const token = { 'x-home-hosted-token': 'runtime-token' }

  it('refuses a missing token, like every other local route', async () => {
    const created = await fixture()
    expect((await created.app.request('/_hh/backups')).status).toBe(403)
  })

  it('refuses a caller that is not on this machine', async () => {
    const created = await fixture({ ip: '10.0.0.5' })
    const response = await created.app.request('/_hh/backups', { headers: token })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'NOT_LOOPBACK' })
  })

  it('validates both answers of POST /_hh/backups: the default plan, and the confirmed archive', async () => {
    const created = await fixture()
    const plan = await created.app.request('/_hh/backups', { method: 'POST', headers: token })
    expect(plan.status).toBe(200)
    const planBody = await plan.json()
    expect(planBody).toMatchObject({ apply: false, entries: expect.any(Array), includePaths: expect.any(Array) })
    expect(backupLocalResponseSchema(planBody) instanceof type.errors).toBe(false)

    const made = await created.app.request('/_hh/backups?confirm=true', { method: 'POST', headers: token })
    expect(made.status).toBe(200)
    const madeBody = await made.json()
    expect(madeBody).toMatchObject({ file: expect.any(Object), files: expect.any(Array) })
    expect(backupLocalResponseSchema(madeBody) instanceof type.errors).toBe(false)
  })

  it('takes the archive password from a header, so it never rides in a URL', async () => {
    const created = await fixture()
    const headers = { ...token, 'x-home-hosted-backup-password': 'a-long-archive-password' }
    const made = await created.app.request('/_hh/backups?confirm=true', { method: 'POST', headers })
    expect(made.status).toBe(200)
    const name = ((await made.json()) as { file: { name: string } }).file.name

    const locked = await created.app.request(`/_hh/backups/restore?name=${encodeURIComponent(name)}`, { method: 'POST', headers: token })
    expect(await locked.json(), 'the header encrypted it').toMatchObject({ needsPassword: true })
    const opened = await created.app.request(`/_hh/backups/restore?name=${encodeURIComponent(name)}`, { method: 'POST', headers })
    expect(await opened.json()).toMatchObject({ needsPassword: false })
  })

  it('lists the archives for a local caller', async () => {
    const created = await fixture()
    const response = await created.app.request('/_hh/backups', { headers: token })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ files: expect.any(Array) })
  })

  it('refuses a restore whose name is not a plain archive in the backup directory', async () => {
    const created = await fixture()
    const response = await created.app.request('/_hh/backups/restore?name=../../etc/passwd', { method: 'POST', headers: token })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'BACKUP_NOT_FOUND' })
  })

  /** The CLI sends an absolute path; a relative one would resolve against the panel's cwd, a different file. */
  it('refuses a relative from, naming why', async () => {
    const created = await fixture()
    const response = await created.app.request('/_hh/backups/restore?from=some/archive.zip', { method: 'POST', headers: token })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'FROM_NOT_ABSOLUTE' })
  })

  it('refuses name and from together instead of choosing one', async () => {
    const created = await fixture()
    const response = await created.app.request(`/_hh/backups/restore?name=x.zip&from=${encodeURIComponent('/tmp/x.zip')}`, { method: 'POST', headers: token })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'NAME_AND_FROM' })
  })

  it('plans a restore from a path, through the same service a name goes through', async () => {
    const created = await fixture()
    const seen: string[] = []
    created.backups.restore = async (archive) => {
      seen.push(archive)
      return restorePlan({ dryRun: true })
    }

    const archive = path.join(created.dir, 'elsewhere', 'carried.zip')
    const response = await created.app.request(`/_hh/backups/restore?from=${encodeURIComponent(archive)}`, { method: 'POST', headers: token })
    expect(response.status).toBe(200)
    expect(seen).toEqual([archive])
  })
})

async function archiveName(created: Fixture): Promise<string> {
  const result = await created.backups.create({})
  if (!result.ok || result.file === undefined)
    throw new Error(`the fixture could not write an archive: ${result.error ?? 'no file'}`)
  return result.file.name
}

describe('/api/backups restore and the credential store', () => {
  it('refuses a token-only restore that would write global:secrets', async () => {
    const created = await fixture({ password: 'correct horse' })
    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)
    const reached: unknown[] = []
    created.backups.restore = async (_archive, options) => {
      reached.push(options)
      return restorePlan({ dryRun: false, applied: ['global:secrets'] })
    }
    const name = await archiveName(created)

    expect((await created.app.request('/api/state', { headers: { authorization: `Bearer ${bearer}` } })).status).toBe(200)

    const response = await created.app.request('/api/backups/restore?confirm=true', {
      method: 'POST',
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name, include: ['global:secrets'] }),
    })
    expect(response.status).toBe(403)
    const body = await response.json() as { code: string, message: string }
    expect(body.code).toBe('SESSION_REQUIRED')
    expect(body.message).toContain('session')
    // `invocation()` may prefix `--home`, so match the subcommand.
    expect(body.message).toContain('backup restore')
    expect(reached).toEqual([])
  })

  it('allows the same restore when the credentials are excluded, which is the documented move', async () => {
    const created = await fixture({ password: 'correct horse' })
    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)
    created.backups.restore = async () => restorePlan({ dryRun: false, applied: ['workspace:default'] })
    const name = await archiveName(created)

    const response = await created.app.request('/api/backups/restore?confirm=true', {
      method: 'POST',
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name, exclude: ['global:secrets'] }),
    })
    expect(response.status).toBe(200)
  })

  it('lets a signed-in browser restore the credentials', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')
    created.backups.restore = async () => restorePlan({ dryRun: false, applied: ['global:secrets'] })
    const name = await archiveName(created)

    const response = await created.app.request('/api/backups/restore?confirm=true', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ name, include: ['global:secrets'] }),
    })
    expect(response.status).toBe(200)
  })

  /** Every spelling of the credential item (id, alias `secrets`, its leaves) must reach the same refusal. */
  it('refuses a token-only restore naming the credential item by any of its spellings', async () => {
    const created = await fixture({ password: 'correct horse' })
    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)
    const reached: unknown[] = []
    created.backups.restore = async (_archive, options) => {
      reached.push(options)
      return restorePlan({ dryRun: false, applied: ['global:secrets'] })
    }
    const name = await archiveName(created)

    for (const include of [['global:secrets'], ['secrets'], ['global:secrets:password']]) {
      const response = await created.app.request('/api/backups/restore?confirm=true', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name, include }),
      })
      expect(response.status, include.join()).toBe(403)
      expect(await response.json(), include.join()).toMatchObject({ code: 'SESSION_REQUIRED' })
    }
    expect(reached).toEqual([])
  })

  it('still lets a token restore everything except the credentials, by either spelling', async () => {
    const created = await fixture({ password: 'correct horse' })
    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)
    created.backups.restore = async () => restorePlan({ dryRun: false, applied: ['global:settings'] })
    const name = await archiveName(created)

    for (const body of [{ include: ['config'] }, { exclude: ['global:secrets'] }, { exclude: ['secrets'] }]) {
      const response = await created.app.request('/api/backups/restore?confirm=true', {
        method: 'POST',
        headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
        body: JSON.stringify({ name, ...body }),
      })
      expect(response.status, JSON.stringify(body)).toBe(200)
    }
  })
})

describe('/_hh/shutdown', () => {
  it('refuses a missing or wrong token', async () => {
    const created = await fixture()

    expect((await created.app.request('/_hh/shutdown', { method: 'POST' })).status).toBe(403)
    const wrong = await created.app.request('/_hh/shutdown', {
      method: 'POST',
      headers: { 'x-home-hosted-token': 'guessed' },
    })
    expect(wrong.status).toBe(403)
    expect(await wrong.json()).toMatchObject({ code: 'INVALID_TOKEN' })
  })

  it('refuses a caller that is not on this machine, even with the right token', async () => {
    const created = await fixture({ ip: '10.0.0.5' })
    const response = await created.app.request('/_hh/shutdown', {
      method: 'POST',
      headers: { 'x-home-hosted-token': 'runtime-token' },
    })

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'NOT_LOOPBACK' })
    expect(created.shutdownCalls()).toBe(0)
  })

  it('answers before it stops, then shuts down once the response is out', async () => {
    const created = await fixture()

    const response = await created.app.request('/_hh/shutdown', {
      method: 'POST',
      headers: { 'x-home-hosted-token': 'runtime-token' },
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    // Deferred on purpose: the answer has to reach `down` before the process goes.
    expect(created.shutdownCalls()).toBe(0)

    await new Promise(resolve => setImmediate(() => setImmediate(resolve)))
    expect(created.shutdownCalls()).toBe(1)
  })

  /** An absent query keeps the old behaviour, because every panel that predates the flag calls the bare route. */
  it('carries withPersistent from the query, and defaults it off', async () => {
    const created = await fixture()

    await created.app.request('/_hh/shutdown', {
      method: 'POST',
      headers: { 'x-home-hosted-token': 'runtime-token' },
    })
    await new Promise(resolve => setImmediate(() => setImmediate(resolve)))

    await created.app.request('/_hh/shutdown?withPersistent=true', {
      method: 'POST',
      headers: { 'x-home-hosted-token': 'runtime-token' },
    })
    await new Promise(resolve => setImmediate(() => setImmediate(resolve)))

    expect(created.shutdownOptions()).toEqual([{ withPersistent: false }, { withPersistent: true }])
  })
})

describe('/_hh/servers/:id/free-port', () => {
  const local = { 'x-home-hosted-token': 'runtime-token' }

  it('frees the port over the local channel, no session needed', async () => {
    const created = await fixture({ views: [makeView('web')] })
    created.supervisor.freePort = async () => ({
      ok: true,
      port: 4010,
      terminated: [4242],
      forced: [],
      skipped: [],
      free: true,
    })

    const response = await created.app.request('/_hh/servers/web/free-port', { method: 'POST', headers: local })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, port: 4010, terminated: [4242], free: true })
  })

  it('answers the refusal with its sentence and a status that says which kind it was', async () => {
    const created = await fixture({ views: [makeView('web')] })
    created.supervisor.freePort = async () => ({
      ok: false,
      port: 4010,
      terminated: [],
      forced: [],
      skipped: [99],
      free: false,
      error: 'port 4010 is held by pid 99, which this panel supervises — stop that server instead',
    })

    const response = await created.app.request('/_hh/servers/web/free-port', { method: 'POST', headers: local })
    expect(response.status).toBe(409)
    expect(await response.json()).toMatchObject({ ok: false, skipped: [99] })
  })

  it('refuses without the local token, like every other local route', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request('/_hh/servers/web/free-port', { method: 'POST' })
    expect(response.status).toBe(403)
  })
})

describe('/_hh/servers/:id/start|stop|restart', () => {
  const local = { 'x-home-hosted-token': 'runtime-token' }

  it('drives one server with the run.json token, no session needed', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const calls: string[] = []
    created.supervisor.start = async (id) => {
      calls.push(`start ${id}`)
      return { ok: true }
    }
    created.supervisor.stop = async (id) => {
      calls.push(`stop ${id}`)
      return { ok: true }
    }
    created.supervisor.restart = async (id) => {
      calls.push(`restart ${id}`)
      return { ok: true }
    }

    for (const action of ['start', 'stop', 'restart'] as const) {
      const response = await created.app.request(`/_hh/servers/web/${action}`, { method: 'POST', headers: local })
      expect(response.status, action).toBe(200)
      expect(await response.json(), action).toEqual({ ok: true })
    }
    expect(calls).toEqual(['start web', 'stop web', 'restart web'])
  })

  it('routes a per-server restart, and refuses it without a local token', async () => {
    const created = await fixture({ views: [makeView('web')] })
    created.supervisor.restart = async id => ({ ok: true, id })

    const allowed = await created.app.request('/_hh/servers/web/restart?workspace=default', { method: 'POST', headers: local })
    expect(allowed.status).toBe(200)

    const refused = await created.app.request('/_hh/servers/web/restart', { method: 'POST' })
    expect(refused.status).toBe(403)
  })

  it('refuses a missing token, and a caller that is not on this machine', async () => {
    const noToken = await fixture()
    expect((await noToken.app.request('/_hh/servers/web/start', { method: 'POST' })).status).toBe(403)

    const remote = await fixture({ ip: '10.0.0.5' })
    const response = await remote.app.request('/_hh/servers/web/start', { method: 'POST', headers: local })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'NOT_LOOPBACK' })
  })

  it('answers a refusal with the supervisor’s reason, 409 for that and 404 for an unknown id', async () => {
    const created = await fixture()
    created.supervisor.start = async () => ({ ok: false, error: 'server "web" is disabled' })
    created.supervisor.stop = async id => missingServer(id)

    const refused = await created.app.request('/_hh/servers/web/start', { method: 'POST', headers: local })
    expect(refused.status).toBe(409)
    expect(await refused.json()).toEqual({ ok: false, error: 'server "web" is disabled', message: 'server "web" is disabled', code: 'ACTION_FAILED' })

    const missing = await created.app.request('/_hh/servers/nope/stop', { method: 'POST', headers: local })
    expect(missing.status).toBe(404)
    expect(await missing.json()).toEqual({ ok: false, error: 'unknown server "nope"', message: 'unknown server "nope"', code: 'UNKNOWN_SERVER' })
  })

  it('declares the public lifecycle routes’ 409 responses', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      paths: Record<string, Record<string, { responses: Record<string, { content?: unknown }> }>>
    }
    for (const route of ['/api/servers/{id}/start', '/api/servers/{id}/stop', '/api/servers/{id}/restart']) {
      const responses = spec.paths[route]?.post?.responses
      expect(responses, `${route} must be in the spec`).toBeDefined()
      expect(Object.keys(responses!), `${route} must declare its 409`).toContain('409')
      expect(responses!['409']!.content, `${route}'s 409 must carry the error envelope`).toBeDefined()
    }
  })
})

describe('static UI', () => {
  it('answers every unmatched API-side request with the JSON envelope', async () => {
    const created = await fixture()
    const misses: Array<[string, string]> = [
      ['POST', '/api/nope'],
      ['DELETE', '/api/servers'],
      ['GET', '/_hh/nope'],
      ['GET', '/openapi/nope'],
      ['PUT', '/somewhere'],
    ]
    for (const [method, url] of misses) {
      const response = await created.app.request(url, { method })
      expect(response.status, `${method} ${url}`).toBe(404)
      expect(await response.json(), `${method} ${url}`).toMatchObject({ code: 'NOT_FOUND', message: expect.any(String) })
    }
  })

  it('names a malformed JSON body as INVALID_INPUT', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('serves index.html for / and for a client-side route', async () => {
    const created = await fixture()

    for (const url of ['/', '/servers/web']) {
      const response = await created.app.request(url)
      expect(response.status, url).toBe(200)
      expect(response.headers.get('content-type'), url).toContain('text/html')
      expect(await response.text(), url).toContain('<title>stock</title>')
    }
  })

  it('caches a hashed asset for a year and revalidates the entry document', async () => {
    const created = await fixture()
    const assets = path.join(created.ui.resolveDir(), 'assets')
    fs.mkdirSync(assets, { recursive: true })
    // A build-shaped name (`[name]-<8 base64url chars>`); other `assets/` files get `no-cache`, see static.test.ts.
    fs.writeFileSync(path.join(assets, 'app-1a2b3C4d.js'), 'console.log(1)')

    const asset = await created.app.request('/assets/app-1a2b3C4d.js')
    expect(asset.status).toBe(200)
    expect(asset.headers.get('cache-control')).toContain('immutable')

    const index = await created.app.request('/')
    expect(index.headers.get('cache-control')).toBe('no-cache')
  })

  it('falls back to an octet-stream for an extension it does not know', async () => {
    const created = await fixture()
    fs.writeFileSync(path.join(created.ui.resolveDir(), 'thing.bin'), 'binary')

    const response = await created.app.request('/thing.bin')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('application/octet-stream')
  })

  it('never serves a file outside the UI root, however the path is encoded', async () => {
    const created = await fixture()
    fs.writeFileSync(path.join(created.dir, 'secret.txt'), 'do-not-serve-me')

    // The control: a legitimate asset is served, so a route that 404s everything cannot pass.
    const index = await created.app.request('/')
    expect(index.status).toBe(200)
    expect(await index.text()).not.toBe('')

    for (const url of ['/%2e%2e/secret.txt', '/assets/%2e%2e%2f%2e%2e/secret.txt', '/..%2fsecret.txt']) {
      const response = await created.app.request(url)
      const body = await response.text()
      expect(body, url).not.toContain('do-not-serve-me')
      // A 200 here is the SPA fallback, not the secret; the length assertion pins that.
      if (response.status === 200)
        expect(body, url).toBe(await (await created.app.request('/')).text())
    }
  })

  it('rejects a path it cannot decode instead of guessing', async () => {
    const created = await fixture()
    const response = await created.app.request('/%zz')

    expect(response.status).toBe(400)
    expect(await response.text()).toBe('bad path')
  })

  it('explains itself when no UI is installed at all', async () => {
    const created = await fixture()
    fs.rmSync(path.join(created.ui.resolveDir(), 'index.html'), { force: true })

    const response = await created.app.request('/')
    expect(response.status).toBe(503)
    expect(await response.text()).toContain('no UI is installed')
  })
})

describe('openapi document', () => {
  it('names the credential each route really takes, and a body on every error', async () => {
    const created = await fixture()
    interface Operation { security?: unknown[], responses: Record<string, { content?: unknown }> }
    const spec = await (await created.app.request('/openapi/spec.json')).json() as { paths: Record<string, Record<string, Operation>> }

    expect(spec.paths['/healthz']!.get!.security).toEqual([])
    expect(spec.paths['/api/auth/login']!.post!.security).toEqual([])
    expect(spec.paths['/api/auth/logout']!.post!.security).toEqual([])
    expect(Object.keys(spec.paths).some(route => route.startsWith('/_hh'))).toBe(false)
    expect(Object.keys(spec.paths).some(route => route.startsWith('/_acme')), 'internal plumbing is not API').toBe(false)

    const start = spec.paths['/api/servers/{id}/start']!.post!
    expect(start.responses['409']!.content).toBeDefined()
    expect(start.responses['401']).toBeDefined()
    for (const [route, methods] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        for (const [status, response] of Object.entries(operation.responses)) {
          if (Number(status) >= 400)
            expect(response.content, `${method} ${route} ${status}`).toBeDefined()
        }
      }
    }
  })

  it('never publishes `additionalProperties: false` in a response', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as { paths: Record<string, Record<string, { responses?: unknown }>> }
    const strict: string[] = []
    const walk = (node: unknown, where: string): void => {
      if (node === null || typeof node !== 'object')
        return
      if ((node as { additionalProperties?: unknown }).additionalProperties === false)
        strict.push(where)
      for (const [key, value] of Object.entries(node)) walk(value, `${where}/${key}`)
    }
    for (const [route, methods] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(methods)) walk(operation.responses, `${method.toUpperCase()} ${route}`)
    }
    expect(strict).toEqual([])
  })

  it('is generated from the live route table', async () => {
    const created = await fixture()
    const response = await created.app.request('/openapi/spec.json')

    expect(response.status).toBe(200)
    const spec = await response.json() as { openapi: string, paths: Record<string, unknown> }
    expect(spec.openapi).toMatch(/^3\./)
    expect(Object.keys(spec.paths)).toEqual(expect.arrayContaining([
      '/api/state',
      '/api/servers',
      '/api/servers/{id}',
      '/api/settings',
      '/api/ddns',
      '/api/logs',
      '/api/backups',
      '/healthz',
    ]))
  })

  /** The fallback markup must be in the HTML the server sends: whether a CDN is reachable is not testable here. */
  it('serves an API reference that works with no CDN', async () => {
    const created = await fixture()
    const response = await created.app.request('/openapi/ui')

    expect(response.status).toBe(200)
    const html = await response.text()
    expect(html).toContain('/openapi/spec.json')
    expect(html).toContain('id="app"')
    expect(html).toContain('Loading the route index')
    expect(html).toMatch(/try\s*\{[\s\S]*cdn\.jsdelivr\.net[\s\S]*catch/)
    // Must name a version: a floating `@scalar/api-reference` lets an upstream release break the page.
    expect(html).toMatch(/@scalar\/api-reference@\d+\.\d+\.\d+/)
  })

  it('declares the auth scheme a generated client needs', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      components?: { securitySchemes?: Record<string, { type?: string, scheme?: string }> }
      security?: Array<Record<string, unknown>>
    }

    const scheme = spec.components?.securitySchemes?.bearerAuth
    expect(scheme, 'a client generator needs a securitySchemes entry').toBeDefined()
    expect(scheme).toMatchObject({ type: 'http', scheme: 'bearer' })
    expect(spec.components?.securitySchemes?.sessionCookie).toMatchObject({ type: 'apiKey', in: 'cookie', name: 'hh_session' })
    expect(spec.security).toEqual([{ bearerAuth: [] }, { sessionCookie: [] }])
  })

  /** Walked over every operation: hono-openapi injects its own 400 default per operation that names none. */
  it('declares this API’s own error envelope for every 400, not the library default', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      components?: { schemas?: Record<string, { properties?: Record<string, unknown> }> }
      paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: EnvelopeSchema }> }> } | undefined>>
    }

    /** The 400 body may be a `$ref` to `ErrorEnvelope`, so the check follows the reference. */
    interface EnvelopeSchema { $ref?: string, properties?: Record<string, unknown> }
    const propertiesOf = (schema: EnvelopeSchema | undefined): Record<string, unknown> => {
      if (schema === undefined)
        return {}
      if (schema.$ref !== undefined) {
        const name = schema.$ref.replace('#/components/schemas/', '')
        return spec.components?.schemas?.[name]?.properties ?? {}
      }
      return schema.properties ?? {}
    }

    const wrong: string[] = []
    let checked = 0
    for (const [path, methods] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(methods)) {
        const schema = operation?.responses?.['400']?.content?.['application/json']?.schema
        if (schema === undefined)
          continue
        checked += 1
        const keys = Object.keys(propertiesOf(schema))
        if (!keys.includes('message') || !keys.includes('code') || keys.includes('success'))
          wrong.push(`${method.toUpperCase()} ${path}: ${keys.join(',')}`)
      }
    }

    expect(checked, 'the document must declare 400s for this to guard anything').toBeGreaterThan(10)
    expect(wrong, 'these operations document an envelope the server never sends').toEqual([])
  })

  it('declares every tag its operations use', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      tags?: Array<{ name: string }>
      paths: Record<string, Record<string, { tags?: string[] } | undefined>>
    }

    const declared = new Set((spec.tags ?? []).map(tag => tag.name))
    expect(declared.size).toBeGreaterThan(5)

    const used = new Set<string>()
    for (const operations of Object.values(spec.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        if (method === 'parameters' || operation === undefined)
          continue
        for (const tag of operation.tags ?? []) used.add(tag)
      }
    }
    expect([...used].filter(tag => !declared.has(tag))).toEqual([])
  })

  it('gives every documented 2xx a schema', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> } | undefined>>
    }

    /** Listed rather than skipped by content-type, so adding an untyped JSON route fails the guard. */
    const NOT_JSON = new Set([
      'GET /api/events', // SSE stream
      'GET /api/servers/{id}/stream', // SSE stream
      'GET /api/metrics', // Prometheus text
      'GET /api/logs/{id}/download', // a log file
      'GET /api/backups/{name}/download', // a zip
      'POST /_acme/{action}', // the engine's challenge channel
      'GET /_gate/check', // no body: the engine lets the visitor through
      'GET /_gate/sign-out', // a page
      'POST /api/settings/tls', // moves the listener; answers the new TLS status with no body contract
    ])

    const untyped: string[] = []
    for (const [path, operations] of Object.entries(spec.paths)) {
      for (const [method, operation] of Object.entries(operations)) {
        if (method === 'parameters' || operation?.responses === undefined)
          continue
        for (const [status, response] of Object.entries(operation.responses)) {
          if (!status.startsWith('2'))
            continue
          if (NOT_JSON.has(`${method.toUpperCase()} ${path}`))
            continue
          const schema = response.content?.['application/json']?.schema
          if (schema === undefined)
            untyped.push(`${method.toUpperCase()} ${path} → ${status}`)
        }
      }
    }
    expect(untyped).toEqual([])
  })

  it('declares a requestBody for every route that reads one', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      paths: Record<string, Record<string, { requestBody?: unknown } | undefined>>
    }

    // `parseOrThrow(<schema>, await c.req.json())` bypasses `validate`, so it is named rather than discovered.
    const READS_JSON: Array<[method: string, path: string]> = [
      ['post', '/api/backups/restore'],
    ]
    const declared = READS_JSON.filter(([method, path]) => spec.paths[path]?.[method]?.requestBody === undefined)
    expect(declared, 'a route that parses a JSON body must declare it').toEqual([])
  })

  it('declares the fields its handlers actually send', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> }> } | undefined>>
    }

    const declaredKeys = (path: string, method: string, status = '200'): string[] => {
      const schema = spec.paths[path]?.[method]?.responses?.[status]?.content?.['application/json']?.schema
      return Object.keys(schema?.properties ?? {}).sort()
    }

    const backup = await form(created.app, '/api/backups', 'POST', {})
    expect(backup.status).toBe(201)
    const backupBody = await backup.json() as Record<string, unknown>
    expect(declaredKeys('/api/backups', 'post', '201')).toEqual([...new Set([...Object.keys(backupBody), 'warnings'])].sort())

    const tls = await created.app.request('/api/settings/tls', { method: 'DELETE' })
    expect(tls.status).toBe(200)
    const tlsBody = await tls.json() as Record<string, unknown>
    expect(declaredKeys('/api/settings/tls', 'delete')).toEqual(Object.keys(tlsBody).sort())
  })

  /** Only required properties are checked: an optional field may be absent, and newer panels add keys. */
  it('declares the fields its handlers send, not only on the two routes above', async () => {
    const created = await fixture()

    const declaredKeys = async (path: string, method: string, status = '200'): Promise<string[]> => {
      const spec = await (await created.app.request('/openapi/spec.json')).json() as {
        paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: { properties?: Record<string, unknown> } }> }> } | undefined>>
      }
      const schema = spec.paths[path]?.[method]?.responses?.[status]?.content?.['application/json']?.schema
      return Object.keys(schema?.properties ?? {}).sort()
    }

    // The entry is declared and the status asserted, so the log assertions cannot be skipped by a 404.
    const withServer = await fixture({
      servers: [{ id: 'web', command: 'node' }],
      views: [makeView('web', { config: { id: 'web', command: 'node' } as never })],
    })
    const logs = await withServer.app.request('/api/logs/web')
    expect(logs.status, 'the fixture must reach the route, or this guard checks nothing').toBe(200)
    const logsBody = await logs.json() as Record<string, unknown>
    expect(await declaredKeys('/api/logs/{id}', 'get'), 'GET /api/logs/{id}').toEqual(Object.keys(logsBody).sort())

    const buffered = await withServer.app.request('/api/servers/web/logs')
    expect(buffered.status, 'the fixture must reach the route, or this guard checks nothing').toBe(200)
    const bufferedBody = await buffered.json() as Record<string, unknown>
    expect(await declaredKeys('/api/servers/{id}/logs', 'get'), 'GET /api/servers/{id}/logs')
      .toEqual(Object.keys(bufferedBody).sort())

    const ui = await created.app.request('/api/settings/ui', { method: 'DELETE' })
    expect(ui.status, 'the fixture must reach the route, or this guard checks nothing').toBe(200)
    const uiBody = await ui.json() as Record<string, unknown>
    const declared = await declaredKeys('/api/settings/ui', 'delete')
    for (const key of Object.keys(uiBody))
      expect(declared, `DELETE /api/settings/ui sends ${key} but does not declare it`).toContain(key)
  })

  it('declares the flat stored entry for a write, and the view for a read', async () => {
    const created = await fixture()
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      paths: Record<string, { post?: { responses: Record<string, { content?: Record<string, { schema?: { properties?: Record<string, { properties?: Record<string, unknown>, required?: string[] }> } }> }> } }>
    }

    const schema = spec.paths['/api/servers']!.post!.responses['201']!.content!['application/json']!.schema!
    const declared = schema.properties!.server!
    const declaredKeys = Object.keys(declared.properties ?? {})

    const response = await form(created.app, '/api/servers', 'POST', { id: 'web', command: 'node', args: ['x.js'] })
    expect(response.status).toBe(201)
    const { server } = await response.json() as { server: Record<string, unknown> }

    expect(declaredKeys.includes('config')).toBe(server.config !== undefined)
    expect(server).not.toHaveProperty('config')
    expect(server).toHaveProperty('command', 'node')
    expect(serverSchema(server) instanceof type.errors, JSON.stringify(serverSchema(server))).toBe(false)
  })
})

async function readFrames(reader: ReadableStreamDefaultReader<Uint8Array>, decoder: InstanceType<typeof TextDecoder>, text: string, done: (all: string) => boolean, timeoutMs = 1500): Promise<string> {
  let all = text
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline && !done(all)) {
    const chunk = await Promise.race([
      reader.read(),
      new Promise<null>(resolve => setTimeout(resolve, Math.max(1, deadline - Date.now()), null)),
    ])
    if (chunk === null || chunk.done)
      break
    all += decoder.decode(chunk.value, { stream: true })
  }
  return all
}

describe('panel event stream', () => {
  it.each([
    ['?workspace=nope', 'UNKNOWN_WORKSPACE'],
    ['?serverId=ghost', 'UNKNOWN_SERVER'],
  ])('answers %s with a 404, never an empty stream', async (query, code) => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request(`/api/events${query}`)

    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code })
  })

  it('accepts a server that exists', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request('/api/events?serverId=web')
    expect(response.status).toBe(200)
    await response.body!.cancel().catch(() => {})
  })

  it('opens with the full state snapshot', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request('/api/events')

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    const first = await readFrames(reader, decoder, '', text => text.includes('event: hello'), 2000)
    await reader.cancel().catch(() => {})

    expect(first).toContain('event: hello')
    expect(first).toContain('"web"')
  })

  it('drops log frames for a client that asked for state only', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request('/api/events?logs=0')
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()

    // The hello frame proves the subscription is live before anything is published.
    const hello = await readFrames(reader, decoder, '', text => text.includes('event: hello'), 2000)
    expect(hello).toContain('event: hello')

    created.hub.publish({ type: 'log', ts: Date.now(), serverId: 'web', lines: [{ ts: 1, stream: 'stdout', text: 'too chatty' }] })
    created.hub.publish({ type: 'server', ts: Date.now(), serverId: 'web', server: makeView('web') })

    const rest = await readFrames(reader, decoder, hello, text => text.includes('event: server'))
    await reader.cancel().catch(() => {})

    expect(rest).toContain('event: server')
    expect(rest).not.toContain('event: log')
    expect(rest).not.toContain('too chatty')
  })

  it.each([
    ['0', false],
    ['false', false],
    ['1', true],
    ['true', true],
  ])('reads ?logs=%s as %s', async (spelling, wanted) => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request(`/api/events?logs=${spelling}`)
    expect(response.status, spelling).toBe(200)
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    const hello = await readFrames(reader, decoder, '', text => text.includes('event: hello'), 2000)

    expect(created.hub.hasStateListeners).toBe(true)
    expect(created.hub.hasLogListeners('default', 'web')).toBe(wanted)
    created.hub.publish({ type: 'log', ts: Date.now(), serverId: 'web', lines: [{ ts: 1, stream: 'stdout', text: `flagged-${spelling}` }] })
    created.hub.publish({ type: 'server', ts: Date.now(), serverId: 'web', server: makeView('web') })
    const rest = await readFrames(reader, decoder, hello, text => text.includes('event: server'))
    await reader.cancel().catch(() => {})

    expect(rest).toContain('event: server')
    expect(rest.includes(`flagged-${spelling}`), `logs=${spelling}`).toBe(wanted)
  })

  it('refuses a ?logs= spelling outside the four', async () => {
    const created = await fixture({ views: [makeView('web')] })
    for (const spelling of ['no', 'yes', 'on', 'TRUE', '']) {
      const response = await created.app.request(`/api/events?logs=${spelling}`)
      expect(response.status, `logs=${spelling}`).toBe(400)
      expect(await response.json(), `logs=${spelling}`).toMatchObject({ code: 'INVALID_INPUT' })
    }
  })

  it('narrows server and log frames to the workspace a client named', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request(`/api/events?workspace=${created.defaultId}`)
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()

    const hello = await readFrames(reader, decoder, '', text => text.includes('event: hello'), 2000)
    created.hub.publish({ type: 'log', ts: Date.now(), workspaceId: 'elsewhere', serverId: 'web', lines: [{ ts: 1, stream: 'stdout', text: 'not mine' }] })
    created.hub.publish({ type: 'log', ts: Date.now(), workspaceId: created.defaultId, serverId: 'web', lines: [{ ts: 1, stream: 'stdout', text: 'mine' }] })

    const rest = await readFrames(reader, decoder, hello, text => text.includes('"mine"'))
    await reader.cancel().catch(() => {})
    expect(rest).toContain('"mine"')
    expect(rest).not.toContain('not mine')
  })

  async function streamEnds(reader: ReadableStreamDefaultReader<Uint8Array>, timeoutMs = 1500): Promise<boolean> {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>(resolve => setTimeout(resolve, Math.max(1, deadline - Date.now()), null)),
      ])
      if (chunk === null)
        return false
      if (chunk.done)
        return true
    }
    return false
  }

  it.each(['/api/events', '/api/servers/web/stream'])('ends %s when its session signs out', async (url) => {
    const created = await fixture({ password: 'correct horse', servers: [{ id: 'web', command: 'node' }], views: [makeView('web')] })
    const cookie = await signIn(created, 'correct horse')
    const response = await created.app.request(url, { headers: { cookie } })
    expect(response.status).toBe(200)
    const reader = response.body!.getReader()
    await readFrames(reader, new TextDecoder(), '', text => text.includes('event: '), 2000)

    const logout = await created.app.request('/api/auth/logout', { method: 'POST', headers: { cookie } })
    expect(logout.status).toBe(200)
    expect(await streamEnds(reader)).toBe(true)
  })

  it('ends a stream when the account secret changes, but not the one that changed it', async () => {
    const created = await fixture({ password: 'correct horse' })
    const other = await signIn(created, 'correct horse')
    const mine = await signIn(created, 'correct horse')
    const otherStream = (await created.app.request('/api/events', { headers: { cookie: other } })).body!.getReader()
    const myStream = (await created.app.request('/api/events', { headers: { cookie: mine } })).body!.getReader()
    await readFrames(otherStream, new TextDecoder(), '', text => text.includes('event: hello'), 2000)
    await readFrames(myStream, new TextDecoder(), '', text => text.includes('event: hello'), 2000)

    const changed = await created.app.request('/api/auth/accounts/me/secret', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cookie': mine },
      body: JSON.stringify({ currentSecret: 'correct horse', newSecret: 'battery staple' }),
    })
    expect(changed.status).toBe(200)
    expect(await streamEnds(otherStream)).toBe(true)
    expect(await streamEnds(myStream, 300)).toBe(false)
    await myStream.cancel().catch(() => {})
  })

  it('ends a stream on the next ping once its credential stopped being valid', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    let reader: ReadableStreamDefaultReader<Uint8Array>
    try {
      reader = (await created.app.request('/api/events', { headers: { cookie } })).body!.getReader()
      const first = await reader.read()
      expect(new TextDecoder().decode(first.value)).toContain('event: hello')

      // Stands in for `set-password` in another process: same file, no notification to this one.
      vi.advanceTimersByTime(5)
      new SecretsStore(path.join(created.dir, '.hh', '.control-secrets.json'), undefined, 'global').setAccountSecret('default', 'rotated elsewhere')
      await vi.advanceTimersByTimeAsync(15_000)
    }
    finally {
      vi.useRealTimers()
    }
    expect(await streamEnds(reader)).toBe(true)
  })

  it('does not keep an idle session alive by re-checking it', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')
    const token = cookie.split('=')[1]!
    const before = created.auth.validate(token, { slide: false })!.expiresAt
    const reader = (await created.app.request('/api/events', { headers: { cookie } })).body!.getReader()
    await readFrames(reader, new TextDecoder(), '', text => text.includes('event: hello'), 2000)
    const opened = created.auth.validate(token, { slide: false })!.expiresAt

    created.auth.notifyCredentialsChanged()
    expect(created.auth.validate(token, { slide: false })!.expiresAt).toBe(opened)
    expect(opened).toBeGreaterThanOrEqual(before)
    await reader.cancel().catch(() => {})
  })

  it('scopes ?serverId= without ?workspace= to the default workspace', async () => {
    const created = await fixture({ workspaces: [{ id: 'staging' }], views: [makeView('web')] })
    const reader = (await created.app.request('/api/events?serverId=web')).body!.getReader()
    const decoder = new TextDecoder()
    const hello = await readFrames(reader, decoder, '', text => text.includes('event: hello'), 2000)

    created.hub.publish({ type: 'log', ts: Date.now(), workspaceId: 'staging', serverId: 'web', lines: [{ ts: 1, stream: 'stdout', text: 'staging line' }] })
    created.hub.publish({ type: 'log', ts: Date.now(), workspaceId: created.defaultId, serverId: 'web', lines: [{ ts: 1, stream: 'stdout', text: 'default line' }] })
    const rest = await readFrames(reader, decoder, hello, text => text.includes('default line'))
    await reader.cancel().catch(() => {})
    expect(rest).toContain('default line')
    expect(rest).not.toContain('staging line')

    expect((await created.app.request('/api/events?serverId=web&workspace=nope')).status).toBe(404)
  })

  it('forwards log frames by default', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request('/api/events')
    const reader = response.body!.getReader()
    const decoder = new TextDecoder()

    const hello = await readFrames(reader, decoder, '', text => text.includes('event: hello'), 2000)
    created.hub.publish({ type: 'log', ts: Date.now(), serverId: 'web', lines: [{ ts: 1, stream: 'stdout', text: 'live line' }] })

    const rest = await readFrames(reader, decoder, hello, text => text.includes('event: log'))
    await reader.cancel().catch(() => {})

    expect(rest).toContain('event: log')
    expect(rest).toContain('live line')
  })
})

describe('auth: cookies and first-time setup', () => {
  it('honours an explicit cookie policy instead of the request protocol', async () => {
    const created = await fixture({ password: 'correct horse' })

    created.settings.updateControl({ auth: { cookieSecure: 'always' } })
    const always = await form(created.app, '/api/auth/login', 'POST', { id: 'default', secret: 'correct horse' })
    expect(always.headers.get('set-cookie')).toMatch(/;\s*Secure/i)

    created.settings.updateControl({ auth: { cookieSecure: 'never' } })
    const never = await form(created.app, '/api/auth/login', 'POST', { id: 'default', secret: 'correct horse' })
    expect(never.headers.get('set-cookie')).not.toMatch(/;\s*Secure/i)
  })

  /**
   * The session is an idle timeout, so the cookie's `Max-Age` must follow the sliding deadline;
   * it is re-issued only when that moves by over a minute, not on every request.
   */
  it('re-issues the session cookie as the sliding deadline moves, so a busy panel stays signed in', async () => {
    vi.useFakeTimers()
    try {
      const created = await fixture({ password: 'correct horse' })
      created.settings.updateControl({ auth: { sessionTtlMs: 120_000 } })

      const cookie = await signIn(created, 'correct horse')

      vi.advanceTimersByTime(40_000)
      const refreshed = await created.app.request('/api/state', { headers: { cookie } })
      expect(refreshed.status).toBe(200)
      const setCookie = refreshed.headers.get('set-cookie')
      expect(setCookie, 'a used session must tell the browser its new deadline').not.toBeNull()
      expect(setCookie!).toContain('hh_session=')
      expect(setCookie!).toMatch(/Max-Age=11\d|Max-Age=120/)

      vi.advanceTimersByTime(5_000)
      const quiet = await created.app.request('/api/state', { headers: { cookie } })
      expect(quiet.status).toBe(200)
      expect(quiet.headers.get('set-cookie')).toBeNull()
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('does not re-issue the cookie on the logout that clears it', async () => {
    vi.useFakeTimers()
    try {
      const created = await fixture({ password: 'correct horse' })
      created.settings.updateControl({ auth: { sessionTtlMs: 120_000 } })
      const cookie = await signIn(created, 'correct horse')

      // Far enough that the guard would refresh on any other route.
      vi.advanceTimersByTime(60_000)
      const response = await created.app.request('/api/auth/logout', { method: 'POST', headers: { cookie } })

      expect(response.status).toBe(200)
      const setCookie = response.headers.get('set-cookie')
      expect(setCookie).toContain('hh_session=')
      expect(setCookie!.toLowerCase()).toContain('max-age=0')
      expect(setCookie).not.toMatch(/Max-Age=[1-9]/)

      expect((await created.app.request('/api/state', { headers: { cookie } })).status).toBe(401)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('turns the guard off on loopback, and keeps the accounts', async () => {
    const created = await fixture({ password: 'correct horse' })
    const cookie = await signIn(created, 'correct horse')

    const response = await created.app.request('/api/auth/password', { method: 'DELETE', headers: { cookie } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(created.settings.control.auth.enabled, 'the switch is off').toBe(false)
    expect(created.globalSecrets.listAccounts(), 'but the account is still there').toHaveLength(1)
    expect((await created.app.request('/api/state')).status).toBe(200)
  })

  it('refuses a credential-only DELETE, and names the ways a person can still do it', async () => {
    const created = await fixture({ password: 'correct horse' })
    const bearer = setApiToken(created, generateAccountSecret())

    // The credential does authenticate, so the refusal is not for the wrong reason.
    expect((await created.app.request('/api/state', { headers: { authorization: `Bearer ${bearer}` } })).status).toBe(200)

    const response = await created.app.request('/api/auth/password', { method: 'DELETE', headers: { authorization: `Bearer ${bearer}` } })
    expect(response.status).toBe(403)
    const body = await response.json() as { code: string, message: string }
    expect(body.code).toBe('SESSION_REQUIRED')
    expect(body.message).toContain('session')
    expect(body.message).toContain('account')
    expect(created.settings.control.auth.enabled).toBe(true)
    expect(created.globalSecrets.listAccounts()).toHaveLength(2)
  })

  it('still lets a signed-in browser turn it off, even with a credential also set', async () => {
    const created = await fixture({ password: 'correct horse' })
    setApiToken(created, generateAccountSecret())
    const cookie = await signIn(created, 'correct horse')

    const response = await created.app.request('/api/auth/password', { method: 'DELETE', headers: { cookie } })
    expect(response.status).toBe(200)
    expect(created.settings.control.auth.enabled).toBe(false)
  })

  it('refuses to create an account without a session, even on loopback', async () => {
    const created = await fixture()
    const response = await form(created.app, '/api/auth/accounts', 'POST', { id: 'sneaky', scopes: ['admin'] })
    expect([401, 403]).toContain(response.status)
    expect(created.globalSecrets.listAccounts()).toHaveLength(0)
  })

  it('refuses a bearer credential creating an account, whatever its scopes', async () => {
    const created = await fixture({ ip: '10.0.0.5' })
    const bearer = setApiToken(created, generateAccountSecret())

    const response = await created.app.request('/api/auth/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'authorization': `Bearer ${bearer}` },
      body: JSON.stringify({ id: 'attacker', scopes: ['admin'] }),
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'SESSION_REQUIRED' })
    expect(created.globalSecrets.listAccounts().map(entry => entry.id), 'nothing was created').toEqual(['script'])
  })

  it('refuses a session whose account lacks admin, because minting one would escalate', async () => {
    const created = await fixture({ password: 'correct horse' })
    created.globalSecrets.createAccount({ id: 'viewer', label: 'viewer', scopes: ['read'], secret: 'viewer-secret' })
    const viewer = await created.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'viewer', secret: 'viewer-secret' }),
    })
    const cookie = viewer.headers.get('set-cookie')!.split(';')[0]!

    const response = await created.app.request('/api/auth/accounts', {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie },
      body: JSON.stringify({ id: 'escalated', scopes: ['admin'] }),
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
  })

  it('keeps both exposure guards on the session path too', async () => {
    const exposed = await fixture({ password: 'correct horse' })
    exposed.settings.updateControl({ host: 'lan', auth: { enabled: false } })
    const cookie = await signIn(exposed, 'correct horse')
    const bound = await exposed.app.request('/api/auth/password', { method: 'DELETE', headers: { cookie } })
    expect(bound.status).toBe(400)
    expect(await bound.json()).toMatchObject({ code: 'EXPOSED_WITHOUT_PASSWORD' })

    const proxied = await fixture({ password: 'correct horse' })
    proxied.settings.updateProxy({ enabled: true, routes: [{ id: 'panel', host: 'panel.lan', target: 'panel', tls: 'auto' }] })
    const proxiedCookie = await signIn(proxied, 'correct horse')
    const routed = await proxied.app.request('/api/auth/password', { method: 'DELETE', headers: { cookie: proxiedCookie } })
    expect(routed.status).toBe(400)
    expect(await routed.json()).toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED' })
  })
})

describe('workspace scoping', () => {
  it('resolves ?workspace= to that workspace, and 404s one that does not exist', async () => {
    const created = await fixture({
      views: [makeView('web')],
      workspaces: [{ id: 'staging' }],
      workspaceViews: { staging: [makeView('api')] },
    })

    const state = await (await created.app.request('/api/state')).json() as AppState
    expect(state.workspaces.map(workspace => workspace.id)).toEqual(['default', 'staging'])

    const staging = await (await created.app.request('/api/servers?workspace=staging')).json() as { servers: Array<{ id: string }> }
    expect(staging.servers.map(server => server.id)).toEqual(['api'])
    const fallback = await (await created.app.request('/api/servers')).json() as { servers: Array<{ id: string }> }
    expect(fallback.servers.map(server => server.id)).toEqual(['web'])

    const unknown = await created.app.request('/api/servers?workspace=ghost')
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ code: 'UNKNOWN_WORKSPACE' })
    expect((await created.app.request('/api/servers/ghost/start?workspace=ghost', { method: 'POST' })).status).toBe(404)
  })
})

describe('/_hh/backups plan mode', () => {
  const token = { 'x-home-hosted-token': 'runtime-token' }

  it('answers a plan, not an archive, when confirm is absent', async () => {
    const created = await fixture()
    const response = await created.app.request('/_hh/backups', { method: 'POST', headers: token })
    expect(response.status).toBe(200)
    const body = await response.json() as { apply?: boolean, entries?: unknown[], file?: unknown }
    expect(body.apply, 'no confirm means plan only').toBe(false)
    expect(Array.isArray(body.entries), 'the plan lists what would be captured').toBe(true)
    expect(body.file, 'nothing was written').toBeUndefined()
  })

  it('narrows the plan to the requested ids', async () => {
    const created = await fixture()
    const response = await created.app.request('/_hh/backups?include=global:settings', { method: 'POST', headers: token })
    expect(response.status).toBe(200)
    const body = await response.json() as { entries?: Array<{ id: string }> }
    expect(body.entries?.map(entry => entry.id)).toEqual(['global:settings'])
  })
})

/** Tested at the route: the CLI's own test stubs the panel's answer and cannot see this builder. */
describe('/_hh/usage', () => {
  const token = { 'x-home-hosted-token': 'runtime-token' }

  it('includes the nanny and application alongside combined usage without fabricating CPU', async () => {
    const nanny = { rssBytes: 10, processes: 1, cpuPercent: null }
    const application = { rssBytes: 30, processes: 2, cpuPercent: null }
    const resources = { nanny, application, rssBytes: 40, processes: 3, cpuPercent: null, sampledAt: 123 }
    const created = await fixture({ views: [makeView('web', { status: 'running', resources })] })
    const response = await created.app.request('/_hh/usage', { headers: token })
    const body = await response.json() as { servers: Array<Record<string, unknown>> }
    expect(body.servers[0]).toMatchObject({ nanny, application, rssBytes: 40, processes: 3, sampledAt: 123 })
    expect(body.servers[0]).not.toHaveProperty('cpuPercent')
  })

  it('carries the history window beside the live readings', async () => {
    const created = await fixture({
      views: [makeView('web', {
        status: 'crashed',
        history: { windowMs: 3_600_000, uptimeRatio: 0.25, restarts: 4, crashes: 9, forcedRestarts: 0, lastCrashAt: null, lastExitAt: 1_700_000_000_000, lastRuntimeMs: null, events: [] },
      })],
    })

    const response = await created.app.request('/_hh/usage', { headers: token })
    expect(response.status).toBe(200)
    const body = await response.json() as { servers: Array<Record<string, unknown>> }

    expect(body.servers[0]).toMatchObject({ id: 'web', crashes: 9, restarts: 4, uptimeRatio: 0.25 })
    expect(body.servers[0]).not.toHaveProperty('cpuPercent')
  })
})

describe('/healthz detail for the local channel', () => {
  const local = { 'x-home-hosted-token': 'runtime-token' }

  it('answers the counts to the local token', async () => {
    const created = await fixture({ views: [makeView('web', { status: 'running' }), makeView('api')] })
    const body = await (await created.app.request('/healthz', { headers: local })).json() as { servers?: { total: number, running: number } }
    expect(body).toHaveProperty('authRequired', false)
    expect(body).toHaveProperty('defaultWorkspaceId', 'default')
    expect(body.servers).toEqual({ total: 2, running: 1, crashed: 0, unhealthy: 0 } as never)
  })

  it('refuses the counts to a wrong token, and to no token', async () => {
    const created = await fixture({ views: [makeView('web')] })

    const wrong = await (await created.app.request('/healthz', { headers: { 'x-home-hosted-token': 'nope' } })).json()
    expect(wrong).not.toHaveProperty('authRequired')
    expect(wrong).not.toHaveProperty('defaultWorkspaceId')
    expect(wrong, 'a wrong token must not unlock the detail').not.toHaveProperty('servers')

    const anonymous = await (await created.app.request('/healthz')).json()
    expect(anonymous, 'the status line stays public').toHaveProperty('status')
    expect(anonymous).not.toHaveProperty('servers')
  })

  it('ignores the local token from another machine, or relayed by a proxy', async () => {
    const remote = await fixture({ ip: '10.0.0.5', views: [makeView('web')] })
    expect(await (await remote.app.request('/healthz', { headers: local })).json()).not.toHaveProperty('servers')

    const relayed = await fixture({ views: [makeView('web')] })
    const body = await (await relayed.app.request('/healthz', { headers: { ...local, 'x-forwarded-for': '203.0.113.9' } })).json()
    expect(body).not.toHaveProperty('servers')
  })
})
