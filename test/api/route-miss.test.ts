import { describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/** A miss on /api is a guess at a route name; the answer says where the list is instead of only saying no. */
describe('a route that does not exist', () => {
  it('names the route index for a guessed /api path', async () => {
    const created = await makeFixture()
    for (const path of ['/api', '/api/status', '/api/panel']) {
      const refused = await created.app.request(path)
      expect(refused.status, path).toBe(404)
      const body = await refused.json() as { code: string, message: string, detail?: { routes?: string } }
      expect(body.code, path).toBe('NOT_FOUND')
      expect(body.message, path).toContain('/openapi/index.json')
      expect(body.detail?.routes, path).toBe('/openapi/index.json')
    }
    await created.cleanup()
  })

  it('keeps a UI miss plain, because a person browsing is not guessing an API route', async () => {
    const created = await makeFixture()
    // No UI asset is uploaded in the fixture, so this is the miss path with no index to serve.
    const refused = await created.app.request('/no-such-page.json', { headers: { accept: 'application/json' } })
    expect(refused.status).toBe(404)
    const body = await refused.json() as { message: string, detail?: unknown }
    expect(body.message).not.toContain('/openapi/index.json')
    expect(body.detail).toBeUndefined()
    await created.cleanup()
  })
})
