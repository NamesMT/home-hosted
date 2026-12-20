import { describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/**
 * The index and the spec share one cached document. Before that, a second generator ran with reduced
 * metadata, so whichever route a client asked for first decided the security schemes, tags and
 * servers every later client saw.
 */
describe('openapi generation order', () => {
  it('returns the same complete specification regardless of which route came first', async () => {
    const seen: unknown[] = []
    for (const first of ['index', 'spec']) {
      const fixture = await makeFixture({ password: 'local-fixture-pass' })
      try {
        await fixture.app.request(`/openapi/${first}.json`)
        const spec = await (await fixture.app.request('/openapi/spec.json')).json() as {
          security?: unknown
          paths?: Record<string, unknown>
          tags?: unknown[]
          components?: { securitySchemes?: Record<string, unknown> }
        }
        seen.push({
          security: spec.security,
          schemes: Object.keys(spec.components?.securitySchemes ?? {}).sort(),
          tags: spec.tags?.length,
          paths: Object.keys(spec.paths ?? {}).length,
        })
      }
      finally {
        await fixture.cleanup()
      }
    }

    expect(seen[0]).toEqual(seen[1])
    // Pinned by shape as well as by equality: two identically empty documents would also be equal.
    expect(seen[0]).toMatchObject({ schemes: ['bearerAuth', 'localToken', 'sessionCookie'], tags: 12 })
  })

  it('answers concurrent first requests with one complete document', async () => {
    const fixture = await makeFixture()
    try {
      const [index, spec] = await Promise.all([
        fixture.app.request('/openapi/index.json'),
        fixture.app.request('/openapi/spec.json'),
      ])
      expect(index.status).toBe(200)
      expect(spec.status).toBe(200)
      const document = await spec.json() as { components?: { securitySchemes?: Record<string, unknown> } }
      expect(Object.keys(document.components?.securitySchemes ?? {})).toHaveLength(3)
      const listed = await index.json() as Record<string, unknown>
      expect(Object.keys(listed).length).toBeGreaterThan(50)
    }
    finally {
      await fixture.cleanup()
    }
  })
})
