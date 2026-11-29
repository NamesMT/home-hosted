import type { Fixture } from '../api/fixture'
import { Hono } from 'hono'
import { afterEach, describe, expect, it } from 'vitest'
import { errorHandler } from '#src/helpers/error'
import { createBodyCeiling, MAX_JSON_BODY_BYTES } from '#src/middleware/body-limit'
import { makeFixture, makeView } from '../api/fixture'

/** The ceiling is 1 MB; a real server entry is ~400 bytes, so the margin is two orders of magnitude. */
const fixtures: Fixture[] = []

async function fixture(): Promise<Fixture> {
  const created = await makeFixture({ password: 'admin-secret-123', views: [makeView('web')] })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function signIn(created: Fixture): Promise<string> {
  const response = await created.app.request('/api/auth/login', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ id: 'default', secret: 'admin-secret-123' }),
  })
  expect(response.status).toBe(200)
  return response.headers.get('set-cookie')!.split(';')[0]!
}

/** Carries the panel's error handler: a bare Hono() turns a thrown DetailedError into a 500. */
function uploadApp() {
  const app = new Hono()
  app.onError(errorHandler)
  app.post('/up', createBodyCeiling(1024), async c => c.json({ len: (await c.req.text()).length }))
  return app
}

describe('the request body ceiling', () => {
  it('refuses a body over the limit before it reaches a config file', async () => {
    const created = await fixture()
    const cookie = await signIn(created)

    const huge = JSON.stringify({ id: 'x', command: 'A'.repeat(MAX_JSON_BODY_BYTES * 4) })
    /** Set by hand: app.request() declares no content-length, and the guard reads only the declared length. */
    const response = await created.app.request('/api/servers?workspace=default', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'content-length': String(huge.length) },
      body: huge,
    })

    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ code: 'PAYLOAD_TOO_LARGE' })
    const config = created.store.servers
    expect(config.map(entry => entry.id), 'an oversized body reached the config file').not.toContain('x')
  })

  /** This fixture's Request has an absolute URL, so a stream-rewrapping guard passes here yet 500s under srvx. */
  it('lets a bodiless POST through, which is every lifecycle action', async () => {
    const created = await fixture()
    const cookie = await signIn(created)

    const response = await created.app.request('/api/servers/web/start?workspace=default', {
      method: 'POST',
      headers: { cookie },
    })
    expect(response.status, 'a bodiless POST was refused or threw').not.toBe(500)
    expect(response.status).not.toBe(413)
  })

  /** transfer-encoding is the discriminator: srvx gives every request a body stream, bodiless or chunked. */
  it('refuses a chunked body, whose length no header declares', async () => {
    const created = await fixture()
    const cookie = await signIn(created)

    const response = await created.app.request('/api/servers?workspace=default', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json', 'transfer-encoding': 'chunked' },
      body: JSON.stringify({ id: 'chunky', command: 'C'.repeat(4096) }),
    })

    expect(response.status).toBe(411)
    expect(await response.json()).toMatchObject({ code: 'LENGTH_REQUIRED' })
    expect(created.store.servers.map(entry => entry.id), 'a chunked body reached the config file').not.toContain('chunky')
  })

  it('accepts a body of a realistic size', async () => {
    const created = await fixture()
    const cookie = await signIn(created)

    const response = await created.app.request('/api/servers?workspace=default', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'real', command: process.execPath, args: ['-e', '0'] }),
    })
    expect(response.status).toBe(201)
    expect(created.store.servers.map(entry => entry.id)).toContain('real')
  })

  it('lets the backup restore upload through, whose body is an archive and not JSON', async () => {
    const created = await fixture()
    const cookie = await signIn(created)

    // Anything but 413 passes; the route's own validator rejects the content.
    const response = await created.app.request('/api/backups/restore', {
      method: 'POST',
      headers: { cookie, 'content-type': 'multipart/form-data; boundary=x' },
      body: `--x\r\nContent-Disposition: form-data; name="file"; filename="a.zip"\r\n\r\n${'P'.repeat(MAX_JSON_BODY_BYTES * 2)}\r\n--x--\r\n`,
    })
    expect(response.status, 'the upload was refused by the JSON ceiling instead of reaching its route').not.toBe(413)
  })

  /** Not hono/body-limit: its request re-wrap throws under srvx (relative URL) and answers 500. */
  describe('the upload ceiling', () => {
    it('refuses a declared length over the cap', async () => {
      const app = uploadApp()

      const response = await app.request('/up', {
        method: 'POST',
        headers: { 'content-length': '5000' },
        body: 'x'.repeat(2048),
      })
      expect(response.status).toBe(413)
      expect(await response.json()).toMatchObject({ code: 'UPLOAD_TOO_LARGE' })
    })

    it('lets a body under the cap through, and refuses one over it as it arrives', async () => {
      const app = uploadApp()

      // No `content-length` on either: the counting path is what is under test.
      const small = await app.request('/up', { method: 'POST', body: 'a'.repeat(100) })
      expect(small.status, 'a request under the cap was refused').toBe(200)
      expect(await small.json()).toEqual({ len: 100 })

      const big = await app.request('/up', { method: 'POST', body: 'a'.repeat(5000) })
      expect(big.status, 'a chunked body over the cap was not refused').toBe(413)
    })
  })
})
