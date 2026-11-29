import { describe, expect, it } from 'vitest'
import { actionAnswer, actionCode, missingServer, statusForAction, unknownServerError } from '#src/helpers/action-result'

/** 404 means "fix the id", 409 means "retry or change the entry"; decided by a code, not message text. */
describe('statusForAction', () => {
  it('is 200 for a success', () => {
    expect(statusForAction({ ok: true })).toBe(200)
  })

  it('is 404 for an id that names nothing', () => {
    expect(statusForAction(missingServer('web'))).toBe(404)
    expect(missingServer('web').error).toBe('unknown server "web"')
  })

  it('is 409 for an entry that exists but cannot act', () => {
    for (const error of [
      'server "web" is disabled',
      'server "web" is stopping',
      'server "web" has no port configured',
      'server "web" is busy — try again in a moment',
      'nothing is listening on port 4010 any more',
    ])
      expect(statusForAction({ ok: false, error }), error).toBe(409)
  })

  it('does not read a different failure as a missing server', () => {
    for (const error of [
      'unknown serverless runtime requested',
      'unknown server state: "draining"',
    ])
      expect(statusForAction({ ok: false, error }), error).toBe(409)
  })

  it('is 409 for a failure with no message at all', () => {
    expect(statusForAction({ ok: false })).toBe(409)
  })
})

describe('unknownServerError', () => {
  it('matches the message the action path uses, and answers 404', () => {
    const error = unknownServerError('web')
    expect(error.message).toBe(missingServer('web').error)
    expect(error.message).toBe('unknown server "web"')
    expect((error as unknown as { statusCode?: number }).statusCode).toBe(404)
    expect((error as unknown as { code?: string }).code).toBe('UNKNOWN_SERVER')
  })
})

describe('actionCode', () => {
  it.each([
    ['disabled', 'SERVER_DISABLED'],
    ['busy', 'SERVER_BUSY'],
    ['port-in-use', 'PORT_IN_USE'],
    ['dependency-failed', 'DEPENDENCY_FAILED'],
  ] as const)('turns the %s reason into %s', (reason, code) => {
    expect(actionCode({ ok: false, error: 'x', reason })).toBe(code)
  })

  it('falls back to ACTION_FAILED, and a missing id still wins', () => {
    expect(actionCode({ ok: false, error: 'unclassified' })).toBe('ACTION_FAILED')
    expect(actionCode({ ...missingServer('web'), reason: 'disabled' })).toBe('UNKNOWN_SERVER')
  })

  it('keeps ok/error on the body, drops the internal reason, and adds message/code', () => {
    expect(actionAnswer({ ok: false, error: 'server "web" is disabled', reason: 'disabled' }))
      .toEqual({ ok: false, error: 'server "web" is disabled', message: 'server "web" is disabled', code: 'SERVER_DISABLED' })
    expect(actionAnswer({ ok: true })).toEqual({ ok: true })
  })
})
