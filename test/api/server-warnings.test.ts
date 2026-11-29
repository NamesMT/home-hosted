import type { Fixture } from './fixture'
import { afterAll, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/** A warning, not a refusal: the entry may be valid on another machine, and nothing is executed to check. */

const fixtures: Fixture[] = []

async function fixture(): Promise<Fixture> {
  const created = await makeFixture()
  fixtures.push(created)
  return created
}

afterAll(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

interface CreateResponse {
  server: { id: string, command: string, args: string[] }
  warnings?: string[]
}

describe('a create warns about an entry that cannot start', () => {
  it('warns when `command` holds a whole command line', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'web', command: 'node server.js' }),
    })

    expect(response.status, 'a warning is not a refusal').toBe(201)
    const body = await response.json() as CreateResponse
    expect(body.warnings, 'the create must say what is wrong with it').toBeDefined()
    expect(body.warnings!.length).toBe(1)
    expect(body.warnings![0]).toContain('`command`')
    expect(body.warnings![0]).toContain('`args`')
  })

  it('says nothing for an ordinary entry', async () => {
    const created = await fixture()
    const body = await (await created.app.request('/api/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'web', command: 'node', args: ['server.js'] }),
    })).json() as CreateResponse

    expect(body).not.toHaveProperty('warnings')
  })

  it('warns on a PUT too, since that is the config-management path', async () => {
    const created = await fixture()
    const body = await (await created.app.request('/api/servers/web', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'web', command: 'python app.py' }),
    })).json() as CreateResponse

    expect(body.warnings?.[0]).toContain('`args`')
  })

  it('is the one helper both transports use', async () => {
    const { serverWarnings } = await import('#src/helpers/server-create')
    expect(serverWarnings({ command: 'node server.js', args: [] })).toHaveLength(1)
    expect(serverWarnings({ command: 'node', args: ['server.js'] })).toEqual([])
    expect(serverWarnings({ command: 'C:\\Program Files\\app\\app.exe', args: [] }), 'a path with a space is a program').toEqual([])
  })
})
