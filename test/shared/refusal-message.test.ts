import { describe, expect, it } from 'vitest'
import { refusalMessage } from '#src/shared/api-client'

describe('refusalMessage', () => {
  it.each([
    ['SERVER_DISABLED', 'switch this server on first'],
    ['SERVER_BUSY', 'a change is already in progress'],
    ['PORT_IN_USE', 'free the port, or choose another'],
    ['DEPENDENCY_FAILED', 'start the entry it depends on first'],
  ])('turns %s into what to do about it', (code, expected) => {
    expect(refusalMessage({ ok: false, code, error: 'whatever the panel said' })).toContain(expected)
  })

  it('keeps the panel sentence when the code has nothing better to say', () => {
    expect(refusalMessage({ ok: false, code: 'ACTION_FAILED', error: 'server "web" has no port configured' }))
      .toBe('server "web" has no port configured')
    expect(refusalMessage({ ok: false, error: 'no code at all' })).toBe('no code at all')
  })

  it('names the panel sentence beside the advice, so the two never disagree', () => {
    const message = refusalMessage({ ok: false, code: 'PORT_IN_USE', error: 'port 3000 is already in use (pid 42)' })
    expect(message).toContain('port 3000 is already in use')
    expect(message).toContain('free the port')
  })

  it('answers an empty string for a success, which is not a refusal', () => {
    expect(refusalMessage({ ok: true })).toBe('')
  })
})
