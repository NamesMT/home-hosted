import type { ApiTokenScope } from '#src/config/secrets'
import type { Fixture } from '../api/fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture, makeView } from '../api/fixture'

const fixtures: Fixture[] = []

async function fixture(options: { password?: string } = {}): Promise<Fixture> {
  const created = await makeFixture({ servers: [{ id: 'web', command: 'node' }], views: [], ...options })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

function mint(created: Fixture, scopes: ApiTokenScope[], workspaces?: string[]): { token: string, headers: Record<string, string> } {
  const id = `t-${scopes.join('-')}-${Math.random().toString(36).slice(2, 7)}`
  const { secret } = created.globalSecrets.createAccount({ id, label: id, scopes, ...(workspaces === undefined ? {} : { workspaces }) })
  return { token: secret, headers: { authorization: `Bearer ${id}:${secret}` } }
}

describe('an account with only read', () => {
  it('reads, and is refused every non-GET with TOKEN_SCOPE', async () => {
    const created = await fixture()
    const { headers } = mint(created, ['read'])

    expect((await created.app.request('/api/state', { headers })).status).toBe(200)
    expect((await created.app.request('/api/servers', { headers })).status).toBe(200)

    for (const [method, url] of [
      ['POST', '/api/servers/web/start'],
      ['POST', '/api/servers'],
      ['PATCH', '/api/servers/web'],
      ['DELETE', '/api/servers/web'],
      ['POST', '/api/backups'],
      ['PATCH', '/api/settings'],
    ] as const) {
      const response = await created.app.request(url, { method, headers })
      expect(response.status, `${method} ${url}`).toBe(403)
      expect(await response.json(), `${method} ${url}`).toMatchObject({ code: 'TOKEN_SCOPE' })
    }
  })

  it('may not download a backup archive, which carries the secrets store in the clear', async () => {
    const created = await makeFixture({ password: 'correct-horse-battery', servers: [{ id: 'web', command: 'node', secretEnv: ['API_KEY'] }] })
    fixtures.push(created)
    created.workspaces.get('default')!.secrets.setServerEnv('web', { API_KEY: 'super-secret-value-xyz' })

    const admin = mint(created, ['admin'])
    const created201 = await created.app.request('/api/backups', {
      method: 'POST',
      headers: { ...admin.headers, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(created201.status).toBe(201)
    const { file } = await created201.json() as { file: { name: string } }

    const reader = mint(created, ['read'])
    const refused = await created.app.request(`/api/backups/${file.name}/download`, { headers: reader.headers })
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'TOKEN_SCOPE', detail: { needed: 'config' } })

    const config = mint(created, ['read', 'config'])
    const allowed = await created.app.request(`/api/backups/${file.name}/download`, { headers: config.headers })
    expect(allowed.status).toBe(200)
    expect(allowed.headers.get('content-type')).toBe('application/zip')
  })
})

describe('an account with lifecycle', () => {
  it('may start and stop, and may not change config', async () => {
    const created = await fixture()
    const { headers } = mint(created, ['read', 'lifecycle'])

    // Lifecycle is allowed (the fixture's fake supervisor accepts both).
    expect((await created.app.request('/api/servers/web/start', { method: 'POST', headers })).status).toBe(200)
    expect((await created.app.request('/api/servers/web/stop', { method: 'POST', headers })).status).toBe(200)

    const patch = await created.app.request('/api/servers/web', {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'nope' }),
    })
    expect(patch.status).toBe(403)
    expect(await patch.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
  })
})

describe('an account with config', () => {
  it('may write config and take a backup, and may not mint another account', async () => {
    const created = await fixture()
    const { headers } = mint(created, ['read', 'config'])

    expect((await created.app.request('/api/servers/web', {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'renamed' }),
    })).status).toBe(200)

    const minted = await created.app.request('/api/auth/accounts', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'child' }),
    })
    expect(minted.status).toBe(403)
  })

  /** Pins the docs/SECURITY.md warning that config can schedule a command; never "fix" it by widening lifecycle. */
  it('can arrange for a command to run, though it may not run one directly', async () => {
    const created = await makeFixture({ servers: [{ id: 'web', command: 'node' }] })
    fixtures.push(created)
    const { headers } = mint(created, ['read', 'config'])

    const made = await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'arranged', command: 'true', schedule: '0 3 * * *' }),
    })
    expect(made.status).toBe(201)

    const ran = await created.app.request('/api/jobs/arranged/run', { method: 'POST', headers })
    expect(ran.status).toBe(403)
    expect(await ran.json()).toMatchObject({ code: 'TOKEN_SCOPE', detail: { needed: 'lifecycle' } })

    expect((await created.app.request('/api/servers/web', {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ autostart: true }),
    })).status).toBe(200)
    expect((await created.app.request('/api/servers/web/start', { method: 'POST', headers })).status).toBe(403)
  })
})

describe('an account with admin', () => {
  it('may do everything a token could do before', async () => {
    const created = await fixture()
    const { headers } = mint(created, ['admin'])
    expect((await created.app.request('/api/servers/web/start', { method: 'POST', headers })).status).toBe(200)
    expect((await created.app.request('/api/servers/web', {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'ok' }),
    })).status).toBe(200)
  })
})

describe('an account with proxy', () => {
  /**
   * The engine POST carries a body the route refuses before downloading anything.
   * A 400 still proves the scope passed, since a scope refusal answers 403 first.
   */
  it('manages the proxy, and a config account may not', async () => {
    const created = await fixture()
    const proxy = mint(created, ['read', 'proxy'])
    const config = mint(created, ['read', 'config'])

    for (const [method, path] of [
      ['PATCH', '/api/proxy'],
      ['POST', '/api/proxy/engine'],
      ['POST', '/api/proxy/apply'],
    ] as const) {
      const answer = await created.app.request(path, {
        method,
        headers: { ...proxy.headers, 'content-type': 'application/json' },
        body: JSON.stringify(method === 'POST' && path.endsWith('/engine') ? { version: 'not a version' } : {}),
      })
      expect(answer.status, `proxy account ${method} ${path}`).not.toBe(403)

      const refused = await created.app.request(path, {
        method,
        headers: { ...config.headers, 'content-type': 'application/json' },
        body: JSON.stringify({}),
      })
      expect(refused.status, `a config account must not ${method} ${path}`).toBe(403)
      expect(await refused.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
    }
  })

  it('is still granted by admin', async () => {
    const created = await fixture()
    const { headers } = mint(created, ['admin'])
    const answer = await created.app.request('/api/proxy', {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(answer.status).not.toBe(403)
  })
})

describe('the scope catalogue', () => {
  it('says which scopes a workspace limit cannot narrow', async () => {
    // Listing accounts needs a session, not just admin, so sign in instead of using a bearer token.
    const created = await fixture({ password: 'a-long-enough-password' })
    const login = await created.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'default', secret: 'a-long-enough-password' }),
    })
    expect(login.status, 'the fixture account must sign in').toBe(200)
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!
    const answer = await created.app.request('/api/auth/accounts', { headers: { cookie } })
    expect(answer.status).toBe(200)
    const body = await answer.json() as { scopes?: Array<{ scope: string, workspaceLimited: boolean }> }

    expect(body.scopes, 'the catalogue must ride with the accounts').toBeDefined()
    const byscope = Object.fromEntries((body.scopes ?? []).map(entry => [entry.scope, entry.workspaceLimited]))
    expect(byscope).toMatchObject({ proxy: false, admin: false, read: true, lifecycle: true, config: true })
  })
})

describe('an account limited to one workspace', () => {
  it('is refused a route naming another, and allowed its own', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging' }], servers: [{ id: 'web', command: 'node' }] })
    fixtures.push(created)
    const { headers } = mint(created, ['admin'], ['default'])

    expect((await created.app.request('/api/servers?workspace=default', { headers })).status).toBe(200)
    const other = await created.app.request('/api/servers?workspace=staging', { headers })
    expect(other.status).toBe(403)
    expect(await other.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
  })

  it('is refused a workspace-scoped route that names none, because that is the default workspace', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }], servers: [{ id: 'web', command: 'node' }] })
    fixtures.push(created)
    const { headers } = mint(created, ['admin'], ['staging'])

    for (const [method, url] of [
      ['GET', '/api/servers'],
      ['GET', '/api/servers/web'],
      ['GET', '/api/logs'],
      ['GET', '/api/jobs'],
      ['POST', '/api/servers/web/start'],
      ['POST', '/api/servers/web/stop'],
      ['PATCH', '/api/servers/web'],
      ['DELETE', '/api/servers/web'],
    ] as const) {
      const response = await created.app.request(url, { method, headers })
      expect(response.status, `${method} ${url} must not fall through to the default workspace`).toBe(403)
      expect(await response.json(), `${method} ${url}`).toMatchObject({ code: 'TOKEN_SCOPE' })
    }

    const empty = await created.app.request('/api/servers?workspace=', { headers })
    expect(empty.status).toBe(403)

    expect((await created.app.request('/api/servers?workspace=staging', { headers })).status).toBe(200)
    expect((await created.app.request('/api/jobs?workspace=staging', { headers })).status).toBe(200)
  })

  it('may not rename or remove a workspace it is not limited to', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }], servers: [{ id: 'web', command: 'node' }] })
    fixtures.push(created)
    const minted = mint(created, ['admin'], ['staging'])

    const patch = await created.app.request('/api/workspaces/default', {
      method: 'PATCH',
      headers: { ...minted.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'pwned' }),
    })
    expect(patch.status).toBe(403)
    expect(await patch.json()).toMatchObject({ code: 'TOKEN_SCOPE' })

    const remove = await created.app.request('/api/workspaces/default', { method: 'DELETE', headers: minted.headers })
    expect(remove.status).toBe(403)
    expect(await remove.json()).toMatchObject({ code: 'TOKEN_SCOPE' })

    expect(created.panel.workspaces().map(workspace => workspace.id)).toContain('default')
    expect(created.registry.get('default')?.label).toBe('Default')

    expect((await created.app.request('/api/workspaces/staging', {
      method: 'PATCH',
      headers: { ...minted.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Staging' }),
    })).status).toBe(200)
    expect((await created.app.request('/api/workspaces', { headers: minted.headers })).status).toBe(200)
  })

  it('still reaches the panel-wide routes, which name no workspace at all', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging' }] })
    fixtures.push(created)
    const { headers } = mint(created, ['read'], ['staging'])

    expect((await created.app.request('/api/state', { headers })).status).toBe(200)
    expect((await created.app.request('/api/workspaces', { headers })).status).toBe(200)
  })

  it('narrows the panel-wide snapshots to the workspaces a limited account names', async () => {
    const created = await makeFixture({
      workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }],
      servers: [{ id: 'secret-svc', command: 'node --api-key=SUPERSECRET', port: 7001 }],
      views: [makeView('secret-svc', {
        config: { id: 'secret-svc', command: 'node --api-key=SUPERSECRET', autostart: false, enabled: true, label: 'private', port: 7001, bind: 'local' } as never,
        status: 'running',
        pid: 4242,
      })],
      workspaceViews: { staging: [makeView('stg', { workspaceId: 'staging' })] },
    })
    fixtures.push(created)
    const { headers } = mint(created, ['read'], ['staging'])

    expect((await created.app.request('/api/servers?workspace=default', { headers })).status).toBe(403)

    for (const url of ['/api/state', '/api/workspaces']) {
      const response = await created.app.request(url, { headers })
      expect(response.status, url).toBe(200)
      const body = await response.json() as { workspaces: Array<{ id: string, servers: Array<{ id: string }> }> }
      const ids = body.workspaces.map(workspace => workspace.id)
      expect(ids, `${url} must not name a workspace the account does not hold`).toEqual(['staging'])
      expect(JSON.stringify(body), `${url} must not carry another workspace's server`).not.toContain('secret-svc')
    }

    const unlimited = mint(created, ['read'])
    const all = await (await created.app.request('/api/workspaces', { headers: unlimited.headers })).json() as { workspaces: Array<{ id: string }> }
    expect(all.workspaces.map(workspace => workspace.id)).toEqual(['default', 'staging'])
  })

  it('narrows the proxy DNS-account picker to the workspaces a limited account names', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging' }] })
    fixtures.push(created)
    created.workspaces.get('default')!.store.updateDdns({
      enabled: false,
      intervalMs: 300000,
      accounts: [{ id: 'cf-default', provider: 'cloudflare', label: 'default-zone-owner' }],
      domains: [{ id: 'd1', host: 'secret-home.example.com', zone: 'example.com', account: 'cf-default', proxies: [], records: [] }],
    } as never)
    created.workspaces.get('staging')!.store.updateDdns({
      enabled: false,
      intervalMs: 300000,
      accounts: [{ id: 'cf-stg', provider: 'cloudflare', label: 'staging-zone' }],
      domains: [],
    } as never)
    const { headers } = mint(created, ['read'], ['staging'])

    const response = await created.app.request('/api/proxy', { headers })
    expect(response.status).toBe(200)
    const body = await response.json() as { dnsAccounts: Array<{ workspace: string }> }
    expect(body.dnsAccounts.map(account => account.workspace)).toEqual(['staging'])

    const unlimited = mint(created, ['read'])
    const all = await (await created.app.request('/api/proxy', { headers: unlimited.headers })).json() as { dnsAccounts: Array<{ workspace: string }> }
    expect(all.dnsAccounts.map(account => account.workspace)).toEqual(['default', 'staging'])
  })

  it('narrows the proxy route table to the workspaces a limited account names', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }], servers: [{ id: 'secret-svc', command: 'node' }] })
    fixtures.push(created)
    created.settings.updateProxy({
      routes: [
        { id: 'private-git', host: 'git.example.com', target: 'server', workspace: 'default', server: 'secret-svc', tls: 'off' },
        { id: 'stg-site', host: 'stg.example.com', target: 'server', workspace: 'staging', server: 'stg', tls: 'off' },
      ],
    } as never)
    const { headers } = mint(created, ['read'], ['staging'])

    expect((await created.app.request('/api/servers?workspace=default', { headers })).status).toBe(403)

    const response = await created.app.request('/api/proxy', { headers })
    expect(response.status).toBe(200)
    const body = await response.json() as { routes: Array<{ route: { id: string } }>, config: { routes: Array<{ id: string }> } }
    expect(body.routes.map(view => view.route.id)).toEqual(['stg-site'])
    expect(body.config.routes.map(route => route.id)).toEqual(['stg-site'])
    expect(JSON.stringify(body), 'another workspace\'s route names its entry').not.toContain('secret-svc')

    const state = await created.app.request('/api/state', { headers })
    expect(state.status).toBe(200)
    expect(JSON.stringify(await state.json())).not.toContain('private-git')

    const unlimited = mint(created, ['read'])
    const all = await (await created.app.request('/api/proxy', { headers: unlimited.headers })).json() as { routes: Array<{ route: { id: string } }>, config: { routes: Array<{ id: string }> } }
    expect(all.routes.map(view => view.route.id)).toEqual(['private-git', 'stg-site'])
    expect(all.config.routes.map(route => route.id)).toEqual(['private-git', 'stg-site'])
  })

  it('may not write a route into a workspace it is not limited to, and does not delete the rest', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }], servers: [{ id: 'secret-svc', command: 'node' }] })
    fixtures.push(created)
    created.settings.updateProxy({
      routes: [
        { id: 'private-git', host: 'git.example.com', target: 'server', workspace: 'default', server: 'secret-svc', tls: 'off' },
        { id: 'stg-site', host: 'stg.example.com', target: 'server', workspace: 'staging', server: 'stg', tls: 'off' },
      ],
    } as never)
    const { headers } = mint(created, ['admin'], ['staging'])
    const patch = (body: unknown): RequestInit => ({ method: 'PATCH', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify(body) })

    const refused = await created.app.request('/api/proxy', patch({
      routes: [{ id: 'pwned', host: 'pwn.example.com', target: 'server', workspace: 'default', server: 'secret-svc', tls: 'off' }],
    }))
    expect(refused.status).toBe(403)
    expect(await refused.json()).toMatchObject({ code: 'TOKEN_SCOPE' })
    expect(created.settings.proxy.routes.map(route => route.id)).toEqual(['private-git', 'stg-site'])

    const saved = await created.app.request('/api/proxy', patch({
      routes: [{ id: 'stg-site', host: 'stg2.example.com', target: 'server', workspace: 'staging', server: 'stg', tls: 'off' }],
    }))
    expect(saved.status).toBe(200)
    expect(created.settings.proxy.routes.map(route => route.id)).toEqual(['private-git', 'stg-site'])
    expect(created.settings.proxy.routes.find(route => route.id === 'stg-site')?.host).toBe('stg2.example.com')

    const unlimited = mint(created, ['admin'])
    const whole = await created.app.request('/api/proxy', {
      method: 'PATCH',
      headers: { ...unlimited.headers, 'content-type': 'application/json' },
      body: JSON.stringify({ routes: [{ id: 'stg-site', host: 'stg3.example.com', target: 'server', workspace: 'staging', server: 'stg', tls: 'off' }] }),
    })
    expect(whole.status).toBe(200)
    expect(created.settings.proxy.routes.map(route => route.id)).toEqual(['stg-site'])
  })

  it('narrows the metrics scrape to the workspaces a limited account names', async () => {
    const created = await makeFixture({
      workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }],
      servers: [{ id: 'secret-svc', command: 'node' }],
      views: [makeView('secret-svc', { workspaceId: 'default' })],
      workspaceViews: { staging: [makeView('stg', { workspaceId: 'staging' })] },
    })
    fixtures.push(created)

    const limited = mint(created, ['read'], ['staging'])
    const scrape = await created.app.request('/api/metrics', { headers: limited.headers })
    expect(scrape.status).toBe(200)
    const text = await scrape.text()
    expect(text).toContain('workspace="staging"')
    expect(text, 'a staging-limited account must not see default\'s servers').not.toContain('workspace="default"')
    expect(text).not.toContain('secret-svc')
    expect(text).toContain('hh_servers 1')

    expect((await created.app.request('/api/servers?workspace=default', { headers: limited.headers })).status).toBe(403)

    const unlimited = mint(created, ['read'])
    const all = await (await created.app.request('/api/metrics', { headers: unlimited.headers })).text()
    expect(all).toContain('workspace="default"')
    expect(all).toContain('workspace="staging"')
    expect(all).toContain('hh_servers 2')
  })

  it('is refused the archive routes, which reach every workspace and cannot be narrowed', async () => {
    const created = await makeFixture({
      workspaces: [
        { id: 'staging', servers: [{ id: 'stg', command: 'node' }] },
        { id: 'default', servers: [{ id: 'web', command: 'node', secretEnv: ['API_KEY'] }] },
      ],
    })
    fixtures.push(created)
    created.workspaces.get('default')!.secrets.setServerEnv('web', { API_KEY: 'default-only-value' })

    const admin = mint(created, ['admin'])
    const made = await created.app.request('/api/backups', {
      method: 'POST',
      headers: { ...admin.headers, 'content-type': 'application/json' },
      body: JSON.stringify({}),
    })
    expect(made.status).toBe(201)
    const { file } = await made.json() as { file: { name: string } }

    const limited = mint(created, ['read', 'lifecycle', 'config'], ['staging'])
    for (const [method, url] of [
      ['GET', '/api/backups'],
      ['POST', '/api/backups'],
      ['GET', `/api/backups/${file.name}/download`],
      ['POST', '/api/backups/restore'],
      ['DELETE', `/api/backups/${file.name}`],
    ] as const) {
      const response = await created.app.request(url, { method, headers: limited.headers })
      expect(response.status, `${method} ${url}`).toBe(403)
      expect(await response.json(), `${method} ${url}`).toMatchObject({ code: 'TOKEN_SCOPE' })
    }

    expect(created.backups.list().map(entry => entry.name)).toContain(file.name)
    expect(created.workspaces.get('default')!.secrets.serverEnv('web')).toEqual({ API_KEY: 'default-only-value' })

    const unlimited = mint(created, ['read', 'config'])
    expect((await created.app.request('/api/backups', { headers: unlimited.headers })).status).toBe(200)
    expect((await created.app.request(`/api/backups/${file.name}/download`, { headers: unlimited.headers })).status).toBe(200)
  })
})

describe('the declaration', () => {
  it('covers every route in the published spec', async () => {
    const created = await fixture()
    const { tokenScopesFor } = await import('#src/middleware/token-scope')
    const spec = await (await created.app.request('/openapi/spec.json', {
      headers: { authorization: `Bearer ${created.auth.apiTokenHint ?? ''}` },
    })).json().catch(() => null) as { paths?: Record<string, Record<string, unknown>> } | null
    // The spec may refuse an unauthenticated read; ask with the real credential instead.
    const withToken = spec ?? await (await created.app.request('/openapi/spec.json')).json() as { paths?: Record<string, Record<string, unknown>> }

    const missing: string[] = []
    for (const [route, methods] of Object.entries(withToken.paths ?? {})) {
      if (!route.startsWith('/api'))
        continue
      for (const method of Object.keys(methods)) {
        // `GET /openapi/*` and `GET /healthz` are not `/api`; this walk is only over `/api`.
        if (tokenScopesFor(method.toUpperCase(), route.replace(/\{[^}]+\}/g, ':x')) === null)
          missing.push(`${method.toUpperCase()} ${route}`)
      }
    }
    expect(missing, 'every /api route must declare what a token needs').toEqual([])
    expect(tokenScopesFor('GET', '/api/state')).toBe('read')
    expect(tokenScopesFor('POST', '/api/servers/:id/start')).toBe('lifecycle')
    expect(tokenScopesFor('PATCH', '/api/settings')).toBe('config')
    expect(tokenScopesFor('POST', '/api/auth/accounts')).toBe('admin')
  })

  it('declares nothing for a route that does not exist', async () => {
    const created = await fixture()
    const { declaredTokenScopes } = await import('#src/middleware/token-scope')
    const spec = await (await created.app.request('/openapi/spec.json')).json() as { paths?: Record<string, Record<string, unknown>> }

    // Both sides normalise their parameters: the table spells them `:id`, the spec `{id}`.
    const normalise = (path: string): string => path.replace(/\{[^}]+\}/g, ':p').replace(/:[A-Z_]\w*/gi, ':p')
    const real = new Set<string>()
    for (const [route, methods] of Object.entries(spec.paths ?? {})) {
      for (const method of Object.keys(methods)) {
        if (method !== 'parameters')
          real.add(`${method.toUpperCase()} ${normalise(route)}`)
      }
    }

    const orphans = declaredTokenScopes()
      .map(entry => entry.route)
      .filter(route => !real.has(normalise(route)))
    expect(orphans, 'a declared route that no longer exists is a stale rule').toEqual([])
  })

  /** The scope guard runs before routing, so it must not answer an undeclared path with 403. */
  it('answers an undeclared path as 404 NOT_FOUND, not a scope refusal', async () => {
    const created = await fixture()
    const account = mint(created, ['admin'])

    for (const [method, path] of [['GET', '/api/totally-bogus'], ['POST', '/api/nope']] as const) {
      const answer = await created.app.request(path, { method, headers: account.headers })
      expect(answer.status, `${method} ${path}`).toBe(404)
      expect(await answer.json()).toEqual({
        code: 'NOT_FOUND',
        message: `no route for ${method} ${path} — /openapi/index.json lists every route`,
        detail: { routes: '/openapi/index.json' },
      })
    }
  })
})
