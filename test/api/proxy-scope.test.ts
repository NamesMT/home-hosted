import type { Fixture } from './fixture'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ProxyService } from '#src/services/proxy'
import { makeFixture } from './fixture'

/**
 * `PATCH /api/proxy` from a workspace-limited account: it replaces only the rows it owns, in place,
 * and a row naming no workspace (`panel`/`external`) is not one of them.
 */

const fixtures: Fixture[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

const EXTERNAL = { id: 'nas', host: 'nas.example.com', target: 'external', url: 'http://10.0.0.5:5000', tls: 'off' }
const PRIVATE = { id: 'private-git', host: 'git.example.com', target: 'server', workspace: 'default', server: 'secret-svc', tls: 'off' }
const STAGING_A = { id: 'stg-a', host: 'a.stg.example.com', target: 'server', workspace: 'staging', server: 'stg', tls: 'off' }
const STAGING_B = { id: 'stg-b', host: 'b.stg.example.com', target: 'server', workspace: 'staging', server: 'stg', tls: 'off' }

async function setup(): Promise<{ created: Fixture, patch: (body: unknown) => Promise<Response> }> {
  const created = await makeFixture({ workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }], servers: [{ id: 'secret-svc', command: 'node' }] })
  fixtures.push(created)
  created.settings.updateProxy({ routes: [STAGING_A, EXTERNAL, PRIVATE, STAGING_B] } as never)
  const { secret } = created.globalSecrets.createAccount({ id: 'stg-admin', label: 'stg-admin', scopes: ['admin'], workspaces: ['staging'] })
  const headers = { 'authorization': `Bearer stg-admin:${secret}`, 'content-type': 'application/json' }
  return { created, patch: async body => created.app.request('/api/proxy', { method: 'PATCH', headers, body: JSON.stringify(body) }) }
}

const ids = (created: Fixture): string[] => created.settings.proxy.routes.map(route => route.id)

describe('a workspace-limited proxy patch', () => {
  it('keeps a row naming no workspace when the patch leaves it out', async () => {
    const { created, patch } = await setup()
    const response = await patch({ routes: [STAGING_A, STAGING_B] })
    expect(response.status).toBe(200)
    expect(ids(created)).toEqual(['stg-a', 'nas', 'private-git', 'stg-b'])
  })

  it('fills its own rows\' places in the order it sent, leaving the others where they were', async () => {
    const { created, patch } = await setup()
    expect((await patch({ routes: [STAGING_B, STAGING_A] })).status).toBe(200)
    expect(ids(created)).toEqual(['stg-b', 'nas', 'private-git', 'stg-a'])

    // One removed and one added: the new row takes the freed place, then the list grows at the end.
    const added = { ...STAGING_A, id: 'stg-c', host: 'c.stg.example.com' }
    expect((await patch({ routes: [STAGING_A, added, { ...STAGING_B, id: 'stg-d', host: 'd.stg.example.com' }] })).status).toBe(200)
    expect(ids(created)).toEqual(['stg-a', 'nas', 'private-git', 'stg-c', 'stg-d'])
  })

  it('accepts a row it cannot own sent back unchanged, as the narrowed view lists it', async () => {
    const { created, patch } = await setup()
    const view = await (await created.app.request('/api/proxy', { headers: { authorization: (await setupHeaders(created)) } })).json() as { config: { routes: unknown[] } }
    expect((await patch({ routes: view.config.routes })).status).toBe(200)
    expect(ids(created)).toEqual(['stg-a', 'nas', 'private-git', 'stg-b'])
  })

  it('refuses changing or adding a row that names no workspace', async () => {
    const { created, patch } = await setup()
    const changed = await patch({ routes: [STAGING_A, { ...EXTERNAL, url: 'http://evil.example.com' }, STAGING_B] })
    expect(changed.status).toBe(403)
    expect(await changed.json()).toMatchObject({ code: 'TOKEN_SCOPE' })

    const added = await patch({ routes: [STAGING_A, { id: 'panel', host: 'panel.example.com', target: 'panel', tls: 'off' }] })
    expect(added.status).toBe(403)
    expect(ids(created)).toEqual(['stg-a', 'nas', 'private-git', 'stg-b'])
    expect(created.settings.proxy.routes.find(route => route.id === 'nas')?.url).toBe(EXTERNAL.url)
  })
})

describe('a proxy patch the engine then fails to apply', () => {
  it('answers 200 with the saved view and the engine error, not a failure', async () => {
    const created = await makeFixture()
    fixtures.push(created)
    vi.spyOn(ProxyService.prototype, 'stop').mockRejectedValue(new Error('the engine would not stop'))

    const response = await created.app.request('/api/proxy', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ httpPort: 8080 }),
    })
    expect(response.status).toBe(200)
    const body = await response.json() as { config: { httpPort: number }, applyError?: string }
    expect(body.config.httpPort).toBe(8080)
    expect(body.applyError).toContain('the engine would not stop')
    expect(created.settings.proxy.httpPort).toBe(8080)
  })
})

async function setupHeaders(created: Fixture): Promise<string> {
  const { secret } = created.globalSecrets.createAccount({ id: 'stg-reader', label: 'stg-reader', scopes: ['read'], workspaces: ['staging'] })
  return `Bearer stg-reader:${secret}`
}
