import { Hono } from 'hono'
import { describe, expect, it, vi } from 'vitest'
import { setupOpenAPI } from '#src/openapi'
import { makeFixture } from './fixture'

/** One listing of every route, so an agent with only an http call can learn the API from one answer. */
describe('the published route index', () => {
  it('skips private route metadata before resolving schemas, including late registrations', async () => {
    const app = new Hono()
    app.route('/', setupOpenAPI(app))
    const read = vi.fn(() => () => new Response())
    for (const path of ['/_hh', '/_hh/api/*', '/_acme/challenge']) {
      app.get(path, c => c.text('private'))
      Object.defineProperty(app.routes.at(-1)!, 'handler', { get: read })
    }
    expect((await app.request('/openapi/spec.json')).status).toBe(200)
    expect(read).not.toHaveBeenCalled()
  })

  it('lists every path, and fits in one answer', async () => {
    const created = await makeFixture()
    const spec = await created.app.request('/openapi/spec.json')
    expect(spec.status).toBe(200)
    const document = await spec.json() as { paths: Record<string, Record<string, unknown>> }
    const index = await created.app.request('/openapi/index.json')
    expect(index.status).toBe(200)
    const body = await index.text()
    // The benchmark's http tool hands the model the first 6000 characters of a response.
    expect(body.length).toBeLessThan(6000)
    const routes = Object.entries(JSON.parse(body) as Record<string, string[]>).flatMap(([path, methods]) => methods.map(method => `${method} ${path}`)).sort()
    const expected = Object.entries(document.paths).flatMap(([path, methods]) => Object.keys(methods).map(method => `${method.toUpperCase()} ${path}`)).sort()
    expect(routes).toEqual(expected)
    expect(body).not.toContain('/_hh')
    expect(body).not.toContain('/_acme')
    await created.cleanup()
  })
})
