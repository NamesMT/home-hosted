import type { Fixture } from './fixture'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { generateAccountSecret, SecretsStore } from '#src/config/secrets'
import { ERROR_CODES } from '#src/shared/error-codes'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []

async function fixture(options?: Parameters<typeof makeFixture>[0]): Promise<Fixture> {
  const created = await makeFixture(options)
  fixtures.push(created)
  return created
}

afterAll(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

function setApiToken(created: Fixture, token: string, id = 'script'): string {
  new SecretsStore(path.join(created.dir, '.hh', '.control-secrets.json'), undefined, 'global')
    .createAccount({ id, label: id, scopes: ['read', 'lifecycle', 'config', 'admin'], secret: token })
  return `${id}:${token}`
}

interface Meta {
  version: string
  apiVersion: number
  credential: { kind: string, name?: string }
  actor: string
  refused: string[]
  features: { proxy: boolean, ddns: boolean, temperature: boolean }
  errorCodes: string[]
  events: string[]
}

describe('panel metadata', () => {
  it('reports the release, an API version, and its credential', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request('/api/meta')
    expect(response.status).toBe(200)

    const body = await response.json() as Meta
    expect(body.version).toMatch(/^\d+\.\d+\.\d+/)
    expect(body.apiVersion).toBe(1)
    expect(body.credential).toEqual({ kind: 'local' })
    expect(body.actor).toBe('user')
  })

  it('names the account that answered, and never echoes its secret', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const secret = generateAccountSecret()
    const bearer = setApiToken(created, secret)

    const response = await created.app.request('/api/meta', { headers: { authorization: `Bearer ${bearer}` } })
    const body = await response.json() as Meta

    expect(body.credential.kind).toBe('token')
    expect(body.credential.name).toBe('script')
    expect(JSON.stringify(body), 'the secret itself must never be echoed').not.toContain(secret)
    expect(body.actor).toBe('agent')
  })

  it('names an account by its label, whatever the id is', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const secret = generateAccountSecret()
    created.globalSecrets.createAccount({ id: 'monitor', label: 'the monitor', scopes: ['read'], secret })

    const body = await (await created.app.request('/api/meta', { headers: { authorization: `Bearer monitor:${secret}` } })).json() as Meta
    expect(body.credential).toMatchObject({ kind: 'token', name: 'the monitor' })
    expect(JSON.stringify(body)).not.toContain(secret)
  })

  it('lists what a token may not do, and nothing for a session or this machine', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const local = await (await created.app.request('/api/meta')).json() as Meta
    expect(local.refused).toEqual([])

    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)
    const asToken = await (await created.app.request('/api/meta', { headers: { authorization: `Bearer ${bearer}` } })).json() as Meta

    expect([...asToken.refused].sort()).toEqual([
      'auth.disable',
      'password.clear',
      'password.first',
      'restore.credentials',
      'token.generate',
      'token.revoke',
      'ui.install',
    ])
  })

  it('reports an armed session as a session credential', async () => {
    const created = await fixture({ views: [makeView('web')], password: 'a-long-enough-password' })
    const login = await created.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'default', secret: 'a-long-enough-password' }),
    })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!

    const body = await (await created.app.request('/api/meta', { headers: { cookie } })).json() as Meta
    expect(body.credential).toEqual({ kind: 'session' })
    expect(body.refused, 'a session may do everything a token may not').toEqual([])
  })

  it('reports features from the settings that are switched on now', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const before = await (await created.app.request('/api/meta')).json() as Meta
    expect(before.features).toEqual({ proxy: false, ddns: false, temperature: false })

    created.settings.updateProxy({ enabled: true })
    created.settings.updateHost({ tempCommand: 'cat /tmp/temp' })

    const after = await (await created.app.request('/api/meta')).json() as Meta
    expect(after.features.proxy, 'the proxy is on in settings now').toBe(true)
    expect(after.features.temperature, 'a tempCommand is configured').toBe(true)
    expect(after.features.ddns, 'left off').toBe(false)
  })

  it('reports ddns on when any workspace has it enabled', async () => {
    const created = await fixture({
      views: [makeView('web')],
      workspaces: [{ id: 'staging', label: 'Staging', servers: [{ id: 'api', command: 'node' }] }],
      workspaceViews: { staging: [makeView('api')] },
    })
    const saved = await created.app.request('/api/ddns?workspace=staging', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ enabled: true }),
    })
    expect(saved.status).toBe(200)

    const body = await (await created.app.request('/api/meta')).json() as Meta
    expect(body.features.ddns).toBe(true)
  })

  it('reports every error code from the catalogue itself', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const body = await (await created.app.request('/api/meta')).json() as Meta

    expect(body.errorCodes.sort()).toEqual(Object.keys(ERROR_CODES).sort())
    expect(body.errorCodes).toContain('SESSION_REQUIRED')
    expect(body.errorCodes).toContain('CURSOR_OUT_OF_RANGE')
  })

  it('reports the SSE event names its streams send, derived from the frames', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const body = await (await created.app.request('/api/meta')).json() as Meta

    const { sseLogFrameSchema, ssePingFrameSchema, sseServerFrameSchema, sseStateFrameSchema } = await import('#src/shared/contracts')
    const names = [sseStateFrameSchema, sseServerFrameSchema, sseLogFrameSchema, ssePingFrameSchema].flatMap((schema) => {
      // A single literal renders as `const`, a union as `enum`.
      const { type } = (schema.toJsonSchema() as { properties: { type: { const?: string, enum?: string[] } } }).properties
      return type.enum ?? [type.const]
    })
    expect(body.events, 'the names must be the frames\' own').toEqual(names.sort())
  })

  it('refuses an undeclared query key, like every other panel-wide route', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await created.app.request('/api/meta?worspace=staging')
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('is documented in the OpenAPI spec with the shape it answers', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const spec = await (await created.app.request('/openapi/spec.json')).json() as {
      paths: Record<string, Record<string, { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> } | undefined>>
    }
    const operation = spec.paths['/api/meta']?.get
    expect(operation, 'GET /api/meta is documented').toBeDefined()
    const schema = operation!.responses!['200']!.content!['application/json']!.schema
    expect(schema, 'with a bound response schema').toBeDefined()
  })
})

describe('the session route’s credential field', () => {
  it('says which credential answered', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const local = await (await created.app.request('/api/auth/session')).json() as { credential?: { kind: string } }
    expect(local.credential).toEqual({ kind: 'local' })

    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)
    const viaToken = await (await created.app.request('/api/auth/session', { headers: { authorization: `Bearer ${bearer}` } })).json() as { credential?: { kind: string, name?: string } }
    expect(viaToken.credential?.kind).toBe('token')
    expect(JSON.stringify(viaToken)).not.toContain(token)
  })

  it('reports a cookie session, and never sends a defaultPassword', async () => {
    const created = await fixture({ views: [makeView('web')], password: 'a-long-enough-password' })
    const body = await (await created.app.request('/api/auth/session')).json() as Record<string, unknown>
    expect(body).not.toHaveProperty('defaultPassword')

    const login = await created.app.request('/api/auth/login', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'default', secret: 'a-long-enough-password' }),
    })
    const cookie = login.headers.get('set-cookie')!.split(';')[0]!
    const signedIn = await (await created.app.request('/api/auth/session', { headers: { cookie } })).json() as { credential?: { kind: string } }
    expect(signedIn.credential).toEqual({ kind: 'session' })
  })
})
