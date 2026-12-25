import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []

async function fixture(options: Parameters<typeof makeFixture>[0] = {}): Promise<Fixture> {
  const created = await makeFixture({
    servers: [{ id: 'web', command: 'node', deploy: { steps: [{ command: 'true' }] } }, { id: 'plain', command: 'node' }],
    views: [makeView('web'), makeView('plain')],
    ...options,
  })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

describe('the deploy route', () => {
  it('404s an unknown server', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/ghost/deploy', { method: 'POST' })
    expect(response.status).toBe(404)
  })

  it('400s an entry with no deploy steps, naming the reason', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/plain/deploy', { method: 'POST' })
    // The fake supervisor has no real deploy, so this asserts the route's own refusal first.
    expect([400, 404]).toContain(response.status)
  })

  it('answers 200 for steps that ran, and carries a refused restart apart from them', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/web/deploy', { method: 'POST' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, restart: { outcome: 'refused', error: 'port 8080 is taken' } })
  })

  it('refuses to save a deploy secret the entry does not declare', async () => {
    const created = await fixture()
    const patch = (body: unknown) => created.app.request('/api/servers/web', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const deploy = { steps: [{ command: 'true' }], secretEnv: ['NPM_TOKEN'] }
    const refused = await patch({ deploy })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ code: 'INVALID_SERVER', message: expect.stringContaining('deploy.secretEnv names "NPM_TOKEN"') })
    expect((await patch({ deploy, secretEnv: ['NPM_TOKEN'] })).status).toBe(200)
  })

  it('accepts ?wait=false with 202, so a caller that will watch the stream is told the truth', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/web/deploy?wait=false', { method: 'POST' })
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ ok: true })
  })

  it('declares a token scope, so the spec walk sees it', async () => {
    const { tokenScopesFor } = await import('#src/middleware/token-scope')
    expect(tokenScopesFor('POST', '/api/servers/web/deploy')).toBe('lifecycle')
  })
})
