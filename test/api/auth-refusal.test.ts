import { describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

/**
 * A refused read teaches where to look next. The bench showed an agent asking /api/state of an
 * owner panel with no token, reading 'authentication required' and guessing at routes afterwards.
 */
describe('the authentication refusal', () => {
  it('points a caller on this machine at the owner routes that need no account', async () => {
    const created = await makeFixture({ password: 'correct horse' })
    const refused = await created.app.request('/api/state')
    expect(refused.status).toBe(401)
    const body = await refused.json() as { code: string, message: string }
    expect(body.code).toBe('AUTH_REQUIRED')
    expect(body.message).toContain('owner CLI')
    expect(body.message).toContain('/_hh')
    await created.cleanup()
  })
})
