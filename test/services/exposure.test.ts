import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkExposure, checkProxyExposure, dialsPanel, primeUpstreamResolutions, proxyTrustWarning, setUpstreamResolver } from '#src/services/exposure'
import { authSchema, controlSchema, proxyConfigSchema } from '#src/shared/contracts'

function control(host: string, auth: Record<string, unknown> = {}) {
  const parsed = controlSchema({ host, auth })
  if (parsed instanceof type.errors)
    throw parsed
  return parsed
}

function proxy(input: Record<string, unknown>) {
  const parsed = proxyConfigSchema(input)
  if (parsed instanceof type.errors)
    throw parsed
  return parsed
}

describe('control panel exposure', () => {
  it('treats loopback as safe, whatever the auth state', () => {
    for (const passwordSet of [true, false]) {
      const state = checkExposure(control('local'), passwordSet)
      expect(state.exposed).toBe(false)
      expect(state.blockedReason).toBeNull()
    }
  })

  it('blocks every non-loopback bind that lacks a password', () => {
    for (const host of ['lan', '0.0.0.0', '192.168.1.10']) {
      for (const auth of [{}, { enabled: true }, { enabled: false }]) {
        const state = checkExposure(control(host, auth), false)
        expect(state.exposed, host).toBe(true)
        expect(state.blockedReason, `${host} ${JSON.stringify(auth)}`).not.toBeNull()
      }
    }
  })

  it('blocks a non-loopback bind with a password when auth is switched off', () => {
    const state = checkExposure(control('lan', { enabled: false }), true)
    expect(state.exposed).toBe(true)
    expect(state.blockedReason).toContain('disabled')
  })

  it('allows a non-loopback bind when auth is on and armed', () => {
    const state = checkExposure(control('lan', { enabled: true }), true)
    expect(state).toEqual({ exposed: true, blockedReason: null })
  })

  it('refuses an exposed bind while the password is still the default', () => {
    const state = checkExposure(control('lan', { enabled: true }), true, true)
    expect(state.exposed).toBe(true)
    // Checked against null first: toContain on a null reason gives an argument error, not the failure.
    expect(state.blockedReason, 'an armed panel on the boot password is still a way in').not.toBeNull()
    expect(state.blockedReason!).toContain('first-run secret')

    expect(checkExposure(control('local'), true, true).blockedReason).toBeNull()
    const noPassword = checkExposure(control('lan', { enabled: true }), false, true).blockedReason
    expect(noPassword).not.toBeNull()
    expect(noPassword!).toContain('before an account exists')
  })

  it('names the missing piece in the reason', () => {
    expect(checkExposure(control('lan', { enabled: true }), false).blockedReason).toContain('before an account exists')
    expect(checkExposure(control('lan', { enabled: false }), false).blockedReason).toContain('authentication is disabled')
  })

  it('tells the person a command that exists', () => {
    const reason = checkExposure(control('lan', { enabled: true }), false).blockedReason!
    expect(reason).toMatch(/`home-hosted( --home \S+)? account create admin`/)
    expect(reason, 'a repository script is not a command a user has').not.toContain('pnpm run')
    expect(reason, 'set-password was removed with the password model').not.toContain('set-password')
  })

  it('defaults to a local bind with authentication on', () => {
    const parsed = controlSchema({})
    expect(parsed instanceof type.errors).toBe(false)
    if (parsed instanceof type.errors)
      return
    expect(parsed.host).toBe('local')
    expect(parsed.auth.enabled).toBe(true)
    expect(parsed.auth.sessionTtlMs).toBe(604800000)
    expect(parsed.tls.enabled).toBe(false)
  })

  it('blocks exposure while the default password is still in use', () => {
    const state = checkExposure(control('lan', { enabled: true }), true, true)
    expect(state.exposed).toBe(true)
    expect(state.blockedReason).toContain('first-run secret')
  })

  it('refuses an exposed bind behind a password shorter than 12 characters', () => {
    const state = checkExposure(control('lan', { enabled: true }), true, false, true)
    expect(state.exposed).toBe(true)
    expect(state.blockedReason).not.toBeNull()
    expect(state.blockedReason!).toContain('shorter than 12 characters')
    expect(state.blockedReason!).toContain('account secret')
    expect(checkExposure(control('local'), true, false, true).blockedReason).toBeNull()
  })

  it('names the fix for the first-run secret in one sentence', () => {
    const reason = checkExposure(control('lan', { enabled: true }), true, true).blockedReason!
    expect(reason).toMatch(/^can't listen on lan while the panel still has its first-run secret — run `.+ account secret <id>` or change it in Global settings → Accounts$/)
  })

  it('rejects unknown auth keys', () => {
    expect(authSchema({ enabled: true, typo: 1 } as unknown) instanceof type.errors).toBe(true)
  })
})

describe('trusting a proxy on an exposed bind', () => {
  it('warns only for the exposed combination', () => {
    const trusted = (host: string): string | null =>
      proxyTrustWarning(control(host, { enabled: true, trustProxy: true }))

    expect(trusted('lan'), 'the exposed case').toContain('x-forwarded-for')
    expect(trusted('0.0.0.0')).not.toBeNull()
    expect(trusted('local'), 'loopback is the remedy').toBeNull()
    expect(proxyTrustWarning(control('lan', { enabled: true, trustProxy: false }))).toBeNull()

    expect(proxyTrustWarning(control('lan', { enabled: true, trustProxy: 'loopback' }))).toBeNull()
    expect(proxyTrustWarning(control('0.0.0.0', { enabled: true, trustProxy: 'loopback' }))).toBeNull()
  })
})

describe('reverse proxy exposure', () => {
  const panelRoute = { id: 'panel', host: 'panel.example.com', target: 'panel' as const }

  it('says nothing about a proxy that is off, or that serves no panel route', () => {
    expect(checkProxyExposure(proxy({ enabled: false, routes: [panelRoute] }), false, false)).toBeNull()
    expect(checkProxyExposure(proxy({ enabled: true, routes: [{ id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' }] }), false, false)).toBeNull()
  })

  it('holds a panel route to the same bar as a non-loopback bind', () => {
    const on = proxy({ enabled: true, routes: [panelRoute] })
    expect(checkProxyExposure(on, true, true, false)).toBeNull()
    expect(checkProxyExposure(on, false, false)).toContain('authentication is disabled and no account can sign in')
    expect(checkProxyExposure(on, false, true)).toContain('authentication is disabled')
    expect(checkProxyExposure(on, true, false)).toContain('before an account exists')
    expect(checkProxyExposure(on, true, true, true)).toContain('first-run secret')
    expect(checkProxyExposure(on, true, true, false, [], true)).toContain('shorter than 12 characters')
    expect(checkProxyExposure(on, true, false)).toContain('panel.example.com')
  })

  it('ignores a disabled route, but not one that merely serves plain HTTP', () => {
    const disabled = proxy({ enabled: true, routes: [{ ...panelRoute, enabled: false }] })
    expect(checkProxyExposure(disabled, false, false)).toBeNull()

    const plain = proxy({ enabled: true, routes: [{ ...panelRoute, tls: 'off' }] })
    expect(checkProxyExposure(plain, false, false)).toContain('authentication is disabled and no account can sign in')
    expect(checkProxyExposure(plain, true, true, false)).toBeNull()
    expect(checkProxyExposure(plain, true, false)).toContain('before an account exists')
  })

  it('counts an external route dialing the panel listener as a panel route', () => {
    for (const url of ['http://127.0.0.1:6123', '127.0.0.1:6123', 'http://localhost:6123', 'http://[::1]:6123', 'http://0.0.0.0:6123', 'http://127.1:6123', 'https://localhost.:6123', 'http://[::ffff:127.0.0.1]:6123']) {
      const on = proxy({ enabled: true, routes: [{ id: 'sneaky', host: 'panel.lan', target: 'external', url }] })
      expect(checkProxyExposure(on, true, false, false, [6123]), url).toContain('before an account exists')
      expect(checkProxyExposure(on, true, true, false, [6123]), url).toBeNull()
    }
    expect(dialsPanel('http://127.0.0.1:6124', [6123])).toBe(false)
    expect(dialsPanel('http://10.0.0.5:6123', [6123])).toBe(false)
    expect(dialsPanel('http://localhost', [80])).toBe(true)
    expect(dialsPanel('ftp://localhost:6123', [6123])).toBe(false)
  })
})

describe('an upstream named by a hostname, not spelled by an address', () => {
  afterEach(() => {
    setUpstreamResolver()
    vi.restoreAllMocks()
  })

  /** Installed through the module's seam: spying on node:dns does not intercept its named import. */
  function stubLookup(answers: Record<string, string[] | null>): ReturnType<typeof vi.fn> {
    const resolver = vi.fn(async (host: string) => answers[host] ?? null)
    setUpstreamResolver(resolver)
    return resolver
  }

  it('still catches the literal loopback spellings, which need no resolver', () => {
    for (const url of ['http://127.0.0.1:6123', 'http://localhost:6123', 'http://[::1]:6123', 'http://127.1:6123', 'http://0.0.0.0:6123']) {
      expect(dialsPanel(url, [6123]), url).toBe(true)
    }
    expect(dialsPanel('http://10.0.0.5:6123', [6123])).toBe(false)
  })

  it('catches a name that resolves to loopback — the bypass', async () => {
    stubLookup({
      'panel.attacker.example': ['127.0.0.1'],
      '127.0.0.1.nip.io': ['127.0.0.1'],
      'v6.example': ['::1'],
      'mapped.example': ['::ffff:127.0.0.1'],
      'mixed.example': ['10.0.0.5', '127.0.0.1'],
    })
    const on = proxy({
      enabled: true,
      routes: [
        { id: 'sneaky', host: 'panel.attacker.example', target: 'external', url: 'http://panel.attacker.example:6123' },
        { id: 'nip', host: 'nip.example.com', target: 'external', url: 'http://127.0.0.1.nip.io:6123' },
        { id: 'v6', host: 'v6.example.com', target: 'external', url: 'http://v6.example:6123' },
        { id: 'mapped', host: 'mapped.example.com', target: 'external', url: 'http://mapped.example:6123' },
        { id: 'mixed', host: 'mixed.example.com', target: 'external', url: 'http://mixed.example:6123' },
      ],
    })
    await primeUpstreamResolutions(on)

    expect(checkProxyExposure(on, true, false, false, [6123])).toContain('before an account exists')
    expect(checkProxyExposure(on, true, true, false, [6123])).toBeNull()
    for (const url of ['http://panel.attacker.example:6123', 'http://127.0.0.1.nip.io:6123', 'http://v6.example:6123', 'http://mixed.example:6123'])
      expect(dialsPanel(url, [6123]), url).toBe(true)
  })

  it('leaves a name that resolves off-machine as an ordinary upstream', async () => {
    stubLookup({ 'app.example.com': ['10.0.0.5'] })
    const on = proxy({ enabled: true, routes: [{ id: 'app', host: 'app.example.com', target: 'external', url: 'http://app.example.com:6123' }] })
    await primeUpstreamResolutions(on)

    expect(dialsPanel('http://app.example.com:6123', [6123])).toBe(false)
    expect(checkProxyExposure(on, false, false, false, [6123])).toBeNull()
  })

  it('fails closed for a name that does not resolve', async () => {
    stubLookup({}) // every name is ENOTFOUND
    const on = proxy({ enabled: true, routes: [{ id: 'ghost', host: 'ghost.example.com', target: 'external', url: 'http://ghost.example.com:6123' }] })
    await primeUpstreamResolutions(on)

    expect(dialsPanel('http://ghost.example.com:6123', [6123]), 'an unknown destination is treated as the panel').toBe(true)
    expect(checkProxyExposure(on, true, false, false, [6123])).toContain('before an account exists')
  })

  it('answers from a cache, and treats a name it has not resolved yet as the panel', async () => {
    const resolver = stubLookup({ 'app.example.com': ['10.0.0.5'] })
    expect(dialsPanel('http://unprimed.example:6123', [6123])).toBe(true)
    expect(resolver, 'the predicate itself never blocks on a resolver').not.toHaveBeenCalledWith('app.example.com')

    await primeUpstreamResolutions(proxy({ enabled: true, routes: [{ id: 'a', host: 'app.example.com', target: 'external', url: 'http://app.example.com:6123' }] }))
    expect(dialsPanel('http://app.example.com:6123', [6123])).toBe(false)
    const before = resolver.mock.calls.length
    expect(dialsPanel('http://app.example.com:6123', [6123])).toBe(false)
    expect(resolver.mock.calls.length).toBe(before)
  })

  it('caches a failure briefly and a success for longer, on its own clock', async () => {
    const now = vi.spyOn(Date, 'now')
    try {
      let clock = 1_000_000
      now.mockImplementation(() => clock)

      let answers: string[] = []
      const resolver = vi.fn(async () => (answers.length === 0 ? null : answers))
      setUpstreamResolver(resolver)

      const config = proxy({ enabled: true, routes: [{ id: 'a', host: 'flaky.example', target: 'external', url: 'http://flaky.example:6123' }] })
      await primeUpstreamResolutions(config)
      expect(dialsPanel('http://flaky.example:6123', [6123]), 'a failure fails closed').toBe(true)

      answers = ['10.0.0.5']
      clock += 10_000
      await primeUpstreamResolutions(config)
      expect(dialsPanel('http://flaky.example:6123', [6123]), 'still inside the failure window').toBe(true)

      clock += 30_000
      await primeUpstreamResolutions(config)
      expect(dialsPanel('http://flaky.example:6123', [6123]), 'the failure window closed').toBe(false)

      const settled = resolver.mock.calls.length
      clock += 60_000
      await primeUpstreamResolutions(config)
      expect(resolver.mock.calls.length, 'a success is cached, not re-resolved each prime').toBe(settled)
      expect(dialsPanel('http://flaky.example:6123', [6123])).toBe(false)
    }
    finally {
      now.mockRestore()
    }
  })
})
