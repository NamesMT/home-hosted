import { describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/** The document lives at /openapi; /api/openapi is a set of public shims that redirect to it. */
describe('the document routes', () => {
  it('answers at /openapi, and sends an agent that looks under /api there with a permanent redirect', async () => {
    const created = await makeFixture()
    for (const name of ['spec.json', 'index.json', 'ui']) {
      expect((await created.app.request(`/openapi/${name}`)).status, name).toBe(200)
      const shim = await created.app.request(`/api/openapi/${name}`, { redirect: 'manual' })
      expect(shim.status, name).toBe(308)
      expect(shim.headers.get('location'), name).toBe(`/openapi/${name}`)
    }
    // A query string survives the shim: the document is the same document.
    const query = await created.app.request('/api/openapi/spec.json?pretty=1', { redirect: 'manual' })
    expect(query.headers.get('location')).toBe('/openapi/spec.json?pretty=1')
    await created.cleanup()
  })

  /** A miss is JSON under both prefixes; under `/api` it is whatever the guard says to an anonymous caller. */
  it('answers a miss under either prefix as JSON, never as the UI page', async () => {
    const open = await makeFixture()
    for (const path of ['/openapi/nope.json', '/api/openapi/nope.json']) {
      const miss = await open.app.request(path, { headers: { accept: 'text/html' } })
      expect(miss.status, path).toBe(404)
      expect((await miss.json() as { code?: string }).code, path).toBe('NOT_FOUND')
    }
    // Only the three exact shim paths are public, so a near miss is refused before routing can 404:
    // `docs/API.md` says so, and this is where that sentence would go stale if the guard changed.
    const armed = await makeFixture({ password: 'correct horse' })
    for (const path of ['/api/openapi/nope.json', '/api/openapi', '/api/openapi/', '/api/openapi/spec.json/']) {
      const miss = await armed.app.request(path, { headers: { accept: 'text/html' } })
      expect(miss.status, path).toBe(401)
      expect((await miss.json() as { code?: string }).code, path).toBe('AUTH_REQUIRED')
    }
    await open.cleanup()
    await armed.cleanup()
  })

  /** Outside /api the document was always public; the shim under /api is public for the same reason. */
  it('reads the document and its shim without a session, on a password-armed panel', async () => {
    const created = await makeFixture({ password: 'correct horse' })
    for (const name of ['spec.json', 'index.json', 'ui'])
      expect((await created.app.request(`/openapi/${name}`)).status, name).toBe(200)
    for (const name of ['spec.json', 'index.json', 'ui'])
      expect((await created.app.request(`/api/openapi/${name}`, { redirect: 'manual' })).status, name).toBe(308)
    // Everything else under /api still needs a session.
    expect((await created.app.request('/api/state')).status).toBe(401)
    await created.cleanup()
  })
})
