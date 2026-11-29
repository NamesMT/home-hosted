import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []

async function fixture(): Promise<Fixture> {
  return makeFixture({
    password: 'admin-secret-123',
    views: [makeView('default-web')],
    workspaces: [{ id: 'staging', label: 'Staging' }],
    servers: [{ id: 'default-web', command: 'node', args: ['-e', '0'] }],
  })
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function signIn(created: Fixture, id: string, secret: string): Promise<string> {
  const response = await created.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id, secret }),
  })
  expect(response.status, `login as ${id}`).toBe(200)
  const cookie = response.headers.get('set-cookie')
  expect(cookie, `login as ${id} set no cookie`).toContain('hh_session=')
  return cookie!.split(';')[0]!
}

describe('a workspace-limited credential cannot reach another workspace', () => {
  it('refuses every write into a workspace it may not touch', async () => {
    const created = await fixture()
    fixtures.push(created)

    // Every scope, so the only thing refusing these is the workspace limit.
    const secret = 'limited-secret-123'
    created.globalSecrets.createAccount({ id: 'limited', label: 'limited', scopes: ['read', 'lifecycle', 'config', 'proxy', 'admin'], secret, workspaces: ['staging'] })
    const cookie = await signIn(created, 'limited', secret)

    const writes: Array<[string, string, unknown]> = [
      ['POST', '/api/servers?workspace=default', { id: 'evil', command: 'node', args: ['-e', '0'] }],
      ['POST', '/api/servers/default-web/start?workspace=default', undefined],
      ['POST', '/api/servers/default-web/stop?workspace=default', undefined],
      ['PATCH', '/api/servers/default-web?workspace=default', { label: 'pwned' }],
      ['DELETE', '/api/servers/default-web?workspace=default', undefined],
      ['PATCH', '/api/settings?workspace=default', { notifications: { destinations: [] } }],
      /** A proxy patch replaces the route list, so a limited account could delete other workspaces' rows. */
      ['PATCH', '/api/proxy', { routes: [{ id: 'pwn', host: 'pwn.example.test', target: 'server', workspace: 'default', server: 'default-web', tls: 'off' }] }],
      ['DELETE', '/api/workspaces/default', undefined],
    ]

    const allowed: string[] = []
    for (const [method, path, body] of writes) {
      const response = await created.app.request(path, {
        method,
        headers: { cookie, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      })
      if (response.status < 400)
        allowed.push(`${method} ${path} → ${response.status}`)
    }
    expect(allowed, 'a workspace-limited credential wrote into another workspace').toEqual([])
  })

  it('answers no workspace-scoped read for a workspace it may not touch', async () => {
    const created = await fixture()
    fixtures.push(created)

    const secret = 'limited-secret-123'
    created.globalSecrets.createAccount({ id: 'limited', label: 'limited', scopes: ['read'], secret, workspaces: ['staging'] })
    const cookie = await signIn(created, 'limited', secret)

    const reads = [
      '/api/servers?workspace=default',
      '/api/jobs?workspace=default',
      '/api/logs?id=default-web&workspace=default',
      '/api/backups?workspace=default',
      '/api/ddns?workspace=default',
    ]

    const served: string[] = []
    for (const path of reads) {
      const response = await created.app.request(path, { headers: { cookie } })
      if (response.status < 400)
        served.push(`${path} → ${response.status}`)
    }
    expect(served, 'a workspace-limited credential read another workspace').toEqual([])
  })

  it('carries only the workspaces it may read in the snapshots', async () => {
    const created = await fixture()
    fixtures.push(created)

    const secret = 'limited-secret-123'
    created.globalSecrets.createAccount({ id: 'limited', label: 'limited', scopes: ['read'], secret, workspaces: ['staging'] })
    const cookie = await signIn(created, 'limited', secret)

    const state = await created.app.request('/api/state', { headers: { cookie } })
    expect(state.status).toBe(200)
    const body = await state.json() as { workspaces: Array<{ id: string }> }
    expect(body.workspaces.map(workspace => workspace.id), 'the frame named a workspace the credential may not read').toEqual(['staging'])

    const proxy = await created.app.request('/api/proxy', { headers: { cookie } })
    expect(proxy.status).toBe(200)
    const view = await proxy.json() as { routes?: Array<{ route: { workspace: string } }> }
    for (const entry of view.routes ?? []) {
      expect(
        entry.route.workspace === '' || entry.route.workspace === 'staging',
        `the proxy view named another workspace's route: ${entry.route.workspace}`,
      ).toBe(true)
    }
  })
})
