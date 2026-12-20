import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/** The snapshot is panel-wide, and its refusal of a narrowing query says so. */

const fixtures: Fixture[] = []

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

describe('gET /api/state', () => {
  it('refuses ?workspace= with a hint, because the snapshot already covers every workspace', async () => {
    const created = await makeFixture()
    fixtures.push(created)
    const response = await created.app.request('/api/state?workspace=default')
    expect(response.status).toBe(400)
    const body = await response.json() as { code: string, detail: { path: string, message: string }[] }
    expect(body.code).toBe('INVALID_INPUT')
    expect(body.detail[0]?.path).toBe('workspace')
    expect(body.detail[0]?.message).toContain('panel-wide')
  })

  it('answers the whole panel to a request that names no workspace', async () => {
    const created = await makeFixture()
    fixtures.push(created)
    expect((await created.app.request('/api/state')).status).toBe(200)
  })
})
