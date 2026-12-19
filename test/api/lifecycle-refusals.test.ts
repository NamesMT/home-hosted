import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture, makeView } from './fixture'

const fixtures: Array<Awaited<ReturnType<typeof makeFixture>>> = []

async function fixture() {
  const created = await makeFixture({ servers: [{ id: 'web', command: 'node' }], views: [makeView('web')] })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

/** The refusal shapes docs/API.md promises, exercised through the real route rather than a stub. */
describe('a lifecycle action on an id the workspace does not declare', () => {
  it.each(['start', 'stop', 'restart'] as const)('%s answers 404 with the legacy envelope', async (action) => {
    const created = await fixture()
    const response = await created.app.request(`/api/servers/ghost/${action}`, { method: 'POST' })
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({
      ok: false,
      error: 'unknown server "ghost"',
      message: 'unknown server "ghost"',
      code: 'UNKNOWN_SERVER',
    })
  })
})
