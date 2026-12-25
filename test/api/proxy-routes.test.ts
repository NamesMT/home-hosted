import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/** One route at a time: `POST`, `PATCH` and `DELETE /api/proxy/routes`, which leave the others alone. */

const fixtures: Fixture[] = []

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

const NAS = { id: 'nas', host: 'nas.example.com', target: 'external', url: 'https://10.0.0.5:5000', tls: 'off', upstreamSkipVerify: true }
const GIT = { id: 'git', host: 'git.example.com', target: 'server', workspace: 'default', server: 'web', tls: 'off' }
const STG = { id: 'stg', host: 'stg.example.com', target: 'server', workspace: 'staging', server: 'stg', tls: 'off' }

async function setup(workspaces?: string[]) {
  const created = await makeFixture({ servers: [{ id: 'web', command: 'node' }], workspaces: [{ id: 'staging', servers: [{ id: 'stg', command: 'node' }] }] })
  fixtures.push(created)
  created.settings.updateProxy({ routes: [NAS, GIT, STG] } as never)
  const { secret } = created.globalSecrets.createAccount({ id: 'bot', label: 'bot', scopes: ['admin'], ...(workspaces === undefined ? {} : { workspaces }) })
  const headers = { 'authorization': `Bearer bot:${secret}`, 'content-type': 'application/json' }
  const call = async (method: string, path = '', body?: unknown): Promise<{ status: number, body: any }> => {
    const answer = await created.app.request(`/api/proxy/routes${path}`, { method, headers, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    return { status: answer.status, body: await answer.json() }
  }
  const stored = (id?: string): any => id === undefined ? created.settings.proxy.routes.map(route => route.id) : created.settings.proxy.routes.find(route => route.id === id)
  return { call, stored }
}

describe('one proxy route', () => {
  it('is added beside the others, in the default workspace unless it names one', async () => {
    const { call, stored } = await setup()
    const added = await call('POST', '', { id: 'wiki', host: 'wiki.example.com', server: 'web', tls: 'off' })
    expect(added.status).toBe(201)
    expect(added.body.routes.map((row: any) => row.route.id)).toEqual(['nas', 'git', 'stg', 'wiki'])
    expect(stored('wiki')).toMatchObject({ target: 'server', workspace: 'default', server: 'web' })
    expect((await call('POST', '', { id: 'wiki', host: 'other.example.com', server: 'web' })).body.code).toBe('PROXY_ROUTE_EXISTS')
    expect((await call('POST', '', { id: 'bad', host: 'bad.example.com', target: 'external' })).body.code).toBe('INVALID_PROXY')
    expect(stored()).toEqual(['nas', 'git', 'stg', 'wiki'])
  })

  it('changes only what is sent, and clears the old target with a new one', async () => {
    const { call, stored } = await setup()
    expect((await call('PATCH', '/nas', { path: '/files' })).status).toBe(200)
    expect(stored('nas')).toMatchObject({ ...NAS, path: '/files' })
    expect((await call('PATCH', '/nas', { target: 'server', server: 'web' })).status).toBe(200)
    expect(stored('nas')).toMatchObject({ target: 'server', workspace: 'default', server: 'web', url: '', path: '/files' })
    expect(stored('nas'), 'not verifying was a decision about the old target').not.toHaveProperty('upstreamSkipVerify')
    expect(stored('git')).toMatchObject(GIT)
    expect((await call('PATCH', '/nope', { path: '/' })).body.code).toBe('PROXY_ROUTE_UNKNOWN')
    expect((await call('PATCH', '/nas', { id: 'renamed' })).status).toBe(400)
  })

  it('is removed alone', async () => {
    const { call, stored } = await setup()
    expect((await call('DELETE', '/git')).status).toBe(200)
    expect(stored()).toEqual(['nas', 'stg'])
    expect((await call('DELETE', '/git')).status).toBe(404)
  })

  it('stays inside the workspaces of a limited account', async () => {
    const { call, stored } = await setup(['staging'])
    expect((await call('DELETE', '/git')).status, 'another workspace\'s route is not visible').toBe(404)
    for (const [method, path, body] of [['DELETE', '/nas'], ['PATCH', '/nas', { host: 'x.example.com' }], ['PATCH', '/stg', { workspace: 'default', server: 'web' }], ['POST', '', { id: 'mine', host: 'm.example.com', server: 'web' }], ['POST', '', { id: 'ext', host: 'e.example.com', target: 'external', url: 'http://10.0.0.1' }]] as const)
      expect(await call(method, path, body), `${method} ${path}`).toMatchObject({ status: 403, body: { code: 'TOKEN_SCOPE' } })
    expect(stored()).toEqual(['nas', 'git', 'stg'])
    expect(stored('nas')).toMatchObject(NAS)

    expect((await call('POST', '', { id: 'stg-b', host: 'b.example.com', workspace: 'staging', server: 'stg', tls: 'off' })).status).toBe(201)
    expect((await call('PATCH', '/stg', { path: '/v2' })).status).toBe(200)
    expect((await call('DELETE', '/stg-b')).status).toBe(200)
    expect(stored()).toEqual(['nas', 'git', 'stg'])
    expect(stored('stg').path).toBe('/v2')
  })
})
