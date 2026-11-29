import type { Fixture } from './fixture'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture } from './fixture'

/**
 * Nothing here starts an engine: the panel writes the challenge through the account a route names,
 * and only the local engine may ask it to.
 */

const fixtures: Fixture[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function makeApp(ip?: string | null): Promise<Fixture> {
  const created = await makeFixture(ip === undefined ? {} : { ip })
  fixtures.push(created)
  return created
}

function stubCloudflare(existing = false): { calls: string[], bodies: unknown[] } {
  const calls: string[] = []
  const bodies: unknown[] = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const url = String(input)
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    if (init?.body !== undefined)
      bodies.push(JSON.parse(String(init.body)))
    const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
    if (url.includes('/zones?name='))
      return url.includes('name=example.com') ? json({ success: true, result: [{ id: 'zone1', name: 'example.com' }] }) : json({ success: true, result: [] })
    if (url.includes('type=TXT'))
      return json({ success: true, result: existing ? [{ id: 'txt1', content: 'v' }] : [] })
    if (init?.method === 'DELETE')
      return json({ success: true, result: {} })
    return json({ success: true, result: { id: 'txt2' } })
  })
  return { calls, bodies }
}

function configure(fixture: Fixture, dns01 = true): void {
  const runtime = fixture.workspaces.get(fixture.defaultId)!
  runtime.runtime.store.updateDdns({ accounts: [{ id: 'cf', provider: 'cloudflare', label: '' }] })
  runtime.secrets.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'tok' })
  // Written straight to the store so a config the save guard would refuse is still exercised.
  fixture.settings.updateProxy({
    enabled: true,
    dns01: { enabled: dns01 },
    routes: [{ id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000', dnsAccount: 'cf' }],
  })
}

/** Credentials are written lazily: the first (refused) request is what generates the file. */
async function engineAuth(fixture: Fixture): Promise<string> {
  const file = path.join(fixture.dir, '.hh', '.proxy', 'state', 'challenge.json')
  if (!fs.existsSync(file))
    await fixture.app.request('/_acme/present', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
  const auth = JSON.parse(fs.readFileSync(file, 'utf8')) as { username: string, password: string }
  return `Basic ${Buffer.from(`${auth.username}:${auth.password}`).toString('base64')}`
}

async function challenge(fixture: Fixture, body: unknown, authorization?: string): Promise<Response> {
  return await fixture.app.request('/_acme/present', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      ...(authorization === undefined ? {} : { authorization }),
    },
    body: JSON.stringify(body),
  })
}

describe('the engine DNS-01 channel', () => {
  it('writes the challenge record through the account the route names', async () => {
    const fixture = await makeApp()
    configure(fixture)
    const cloudflare = stubCloudflare()

    const response = await challenge(
      fixture,
      { fqdn: '_acme-challenge.git.example.com.', value: 'token-1' },
      await engineAuth(fixture),
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ fqdn: '_acme-challenge.git.example.com.', value: 'token-1' })
    expect(cloudflare.bodies).toContainEqual({ type: 'TXT', name: '_acme-challenge.git.example.com', content: 'token-1', ttl: 1 })
  })

  it('refuses a caller that is not this machine', async () => {
    const fixture = await makeApp('192.0.2.10')
    configure(fixture)
    stubCloudflare()
    const file = path.join(fixture.dir, '.hh', '.proxy', 'state', 'challenge.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, JSON.stringify({ username: 'hh', password: 'generated' }))
    const auth = `Basic ${Buffer.from('hh:generated').toString('base64')}`

    const response = await challenge(fixture, { fqdn: '_acme-challenge.git.example.com.', value: 'token-1' }, auth)
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ message: expect.any(String), code: 'NOT_LOOPBACK' })
  })

  it('writes nothing at all while DNS-01 is off, even for a name a route claims', async () => {
    const fixture = await makeApp()
    configure(fixture, false)
    const cloudflare = stubCloudflare()

    const response = await challenge(fixture, { fqdn: '_acme-challenge.git.example.com.', value: 'token-1' })

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ message: expect.any(String), code: 'DNS01_DISABLED' })
    expect(cloudflare.calls).toEqual([])
  })

  it('refuses the local engine without the generated credentials', async () => {
    const fixture = await makeApp()
    configure(fixture)
    stubCloudflare()

    const response = await challenge(fixture, { fqdn: '_acme-challenge.git.example.com.', value: 'token-1' })
    expect(response.status).toBe(401)
  })

  /** Username-right/password-wrong is the case a short-circuiting `&&` would accept. */
  it('refuses a caller that gets either half of the credentials wrong', async () => {
    const fixture = await makeApp()
    configure(fixture)
    stubCloudflare()
    const good = await engineAuth(fixture)
    const decoded = Buffer.from(good.slice(6), 'base64').toString('utf8')
    const [username = '', password = ''] = decoded.split(':')
    const encode = (u: string, p: string): string => `Basic ${Buffer.from(`${u}:${p}`).toString('base64')}`

    const wrongPassword = await challenge(fixture, { fqdn: '_acme-challenge.git.example.com.', value: 't' }, encode(username, `${password}x`))
    expect(wrongPassword.status, 'a wrong password must be refused').toBe(401)

    const wrongUser = await challenge(fixture, { fqdn: '_acme-challenge.git.example.com.', value: 't' }, encode(`${username}x`, password))
    expect(wrongUser.status, 'a wrong username must be refused').toBe(401)

    const good1 = await challenge(fixture, { fqdn: '_acme-challenge.git.example.com.', value: 't' }, good)
    expect(good1.status).toBe(200)
  })

  it('says so when no route claims the name', async () => {
    const fixture = await makeApp()
    configure(fixture)
    stubCloudflare()

    const response = await challenge(
      fixture,
      { fqdn: '_acme-challenge.other.example.net.', value: 'token-1' },
      await engineAuth(fixture),
    )
    expect(response.status).toBe(404)
  })
})
