import type { SessionView } from '#src/shared/contracts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AuthRequiredError, backupWarnings, LocalOnlyError, request } from '#src/shared/api-client'
import { streamDecision, streamRecovery } from '#src/shared/stream-access'

/**
 * With no password a remote caller gets `AUTH_DISABLED_REMOTE` while the session says
 * `authRequired: false`, so deciding from the session alone reconnects forever.
 */
function session(overrides: Partial<SessionView> = {}): SessionView {
  return { authenticated: false, authRequired: false, passwordSet: false, usingDefaultPassword: false, sessionTtlMs: 1, ...overrides }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('streamRecovery', () => {
  it('sends a signed-out session to the login view', async () => {
    expect(await streamRecovery(async () => session({ authRequired: true }), async () => {})).toEqual({ action: 'login' })
  })

  it('stops retrying on a refusal signing in cannot fix, with the panel\'s message', async () => {
    const refused = new LocalOnlyError('set a password on the machine', 'AUTH_DISABLED_REMOTE')
    expect(await streamRecovery(async () => session(), async () => {
      throw refused
    })).toEqual({ action: 'refused', message: 'set a password on the machine' })
  })

  it('goes to login when the probe finds the session gone', async () => {
    expect(await streamRecovery(async () => session(), async () => {
      throw new AuthRequiredError()
    })).toEqual({ action: 'login' })
  })

  it('reconnects while the panel is unreachable or answers', async () => {
    expect(await streamRecovery(async () => {
      throw new Error('offline')
    }, async () => {})).toEqual({ action: 'retry' })
    expect(await streamRecovery(async () => session(), async () => {})).toEqual({ action: 'retry' })
  })
})

describe('request', () => {
  it.each(['AUTH_DISABLED_REMOTE', 'AUTH_UNARMED'])('throws LocalOnlyError for a %s 401, with the panel\'s message', async (code) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ message: 'only this machine', code }), { status: 401 }))
    const error = await request('/api/state').catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(LocalOnlyError)
    expect((error as LocalOnlyError).message).toBe('only this machine')
    expect((error as LocalOnlyError).code).toBe(code)
  })
})

describe('backupWarnings', () => {
  it('reads the optional warnings a created backup carries', () => {
    expect(backupWarnings({ file: {}, files: [], warnings: ['data/ held no files'] })).toEqual(['data/ held no files'])
    expect(backupWarnings({ file: {}, files: [] })).toEqual([])
    expect(backupWarnings(null)).toEqual([])
  })
})

describe('streamDecision', () => {
  it('waits for a session that is still loading', () => {
    expect(streamDecision(null)).toBe('wait')
  })

  it('connects on a panel that does not require authentication', () => {
    expect(streamDecision(session({ passwordSet: true }))).toBe('connect')
    expect(streamDecision(session())).toBe('connect')
  })

  it('connects for a signed-in session', () => {
    expect(streamDecision(session({ authRequired: true, authenticated: true }))).toBe('connect')
  })

  it('sends an unauthenticated visitor of a protected panel to the login view', () => {
    expect(streamDecision(session({ authRequired: true, authenticated: false }))).toBe('login')
  })

  it('is a decision, so the shell can watch it: the value changes when the session arrives', () => {
    expect(streamDecision(null)).not.toBe(streamDecision(session({ passwordSet: true })))
  })
})
