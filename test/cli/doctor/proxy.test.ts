import type { DnsAnswer } from '#src/cli/doctor/proxy'
import type { ProxyRouteView, ProxyStatus } from '#src/shared/contracts'
import { describe, expect, it, vi } from 'vitest'
import { certificateFindings, dnsFindings, engineFindings, resolveHostname } from '#src/cli/doctor/proxy'

const DAY = 86_400_000

describe('the proxy engine check', () => {
  const status = (state: ProxyStatus['state'], lastError: string | null = null): ProxyStatus => ({ state, lastError, pid: null, urls: [], certExpiryDays: null, since: null })

  it('reports an engine that is missing or not running, with its error', () => {
    expect(engineFindings({ installed: false, panelRunning: true })[0]!.fix).toMatch(/ proxy install$/)
    // The install goes through the panel, so a stopped one is started first.
    expect(engineFindings({ installed: false, panelRunning: false })[0]!.fix).toMatch(/ up, then .* proxy install$/)
    expect(engineFindings({ installed: true, panelRunning: true, status: status('error', 'port 443 is taken') })).toMatchObject([{ status: 'problem', detail: 'port 443 is taken' }])
    expect(engineFindings({ installed: true, panelRunning: true, status: status('running') })).toMatchObject([{ status: 'ok' }])
    expect(engineFindings({ installed: true, panelRunning: true, status: status('running', 'unknown module') })).toMatchObject([{ status: 'problem', detail: 'unknown module' }])
  })

  it('reads the engine\'s own supervisor with no panel', () => {
    expect(engineFindings({ installed: true, panelRunning: false, nanny: 'live' })).toMatchObject([{ status: 'ok' }])
    expect(engineFindings({ installed: true, panelRunning: false, nanny: 'gone' })).toMatchObject([{ status: 'problem' }])
    expect(engineFindings({ installed: true, panelRunning: false, nanny: 'orphan' })).toMatchObject([{ status: 'unchecked' }])
  })
})

describe('the certificate check', () => {
  const certificate = (left: number) => ({ notAfter: 100 * DAY + left, lifetimeMs: 90 * DAY, source: 'engine' as const })

  it('reports an expired one, warns by the alert\'s own rule, and leaves a fresh one', () => {
    const found = certificateFindings(new Map([['old.test.org', certificate(-DAY)], ['soon.test.org', certificate(13 * DAY)], ['new.test.org', certificate(15 * DAY)], ['none.test.org', null]]), [], 100 * DAY)
    expect(found.map(entry => [entry.status, entry.title])).toEqual([['problem', 'the certificate of old.test.org has expired'], ['warning', 'the certificate of soon.test.org expires soon']])
  })

  it('reports a route the engine has no usable certificate for', () => {
    const view = (state: string, enabled = true) => ({ route: { host: `${state}.test.org`, enabled }, certificate: { state, message: 'refused' } }) as unknown as ProxyRouteView
    expect(certificateFindings(new Map(), [view('failed'), view('fallback'), view('issued'), view('failed', false)], 0).map(entry => entry.status)).toEqual(['problem', 'warning'])
  })
})

describe('the hostname check', () => {
  const answer = (...addresses: string[]): DnsAnswer => ({ kind: 'addresses', addresses })
  const judge = (found: DnsAnswer, publicAddresses: string[] = []): string => dnsFindings([{ host: 'a.test.org', answer: found }], ['192.168.1.5', 'fe80::1%eth0'], publicAddresses)[0]!.status

  it('passes an address of this machine or its known public one', () => {
    expect(judge(answer('192.168.1.5'))).toBe('ok')
    expect(judge(answer('FE80:0:0:0:0:0:0:1'))).toBe('ok')
    expect(judge(answer('203.0.113.7'), ['203.0.113.7'])).toBe('ok')
  })

  it('warns for another address, and cannot say without a public address to compare', () => {
    expect(judge(answer('198.51.100.1'), ['203.0.113.7'])).toBe('warning')
    expect(judge(answer('198.51.100.1'))).toBe('unchecked')
    expect(judge(answer('2001:db8::2'), ['203.0.113.7'])).toBe('unchecked')
  })

  it('fails a name with no record, never an unanswered lookup', () => {
    expect(judge({ kind: 'missing' })).toBe('problem')
    expect(judge({ kind: 'unanswered' })).toBe('unchecked')
  })

  const failing = (code: string) => async (): Promise<never> => {
    throw Object.assign(new Error(code), { code })
  }

  it('tells "no record" from "no answer"', async () => {
    const resolver = (four: string, six: string) => ({ resolve4: failing(four), resolve6: failing(six), cancel: () => {} })
    expect(await resolveHostname('x.test.org', 1000, resolver('ENOTFOUND', 'ENOTFOUND') as never)).toEqual({ kind: 'missing' })
    expect(await resolveHostname('x.test.org', 1000, resolver('ENODATA', 'ETIMEOUT') as never)).toEqual({ kind: 'unanswered' })
    const found = { resolve4: async () => ['203.0.113.7'], resolve6: failing('ENODATA'), cancel: () => {} }
    expect(await resolveHostname('x.test.org', 1000, found as never)).toEqual(answer('203.0.113.7'))
  })

  it('cancels a lookup that takes too long', async () => {
    let cancel = (): void => {}
    const stuck = new Promise<never>((_, reject) => {
      cancel = () => reject(Object.assign(new Error('cancelled'), { code: 'ECANCELLED' }))
    })
    const cancelled = vi.fn(() => cancel())
    expect(await resolveHostname('x.test.org', 20, { resolve4: () => stuck, resolve6: () => stuck, cancel: cancelled } as never)).toEqual({ kind: 'unanswered' })
    expect(cancelled).toHaveBeenCalledOnce()
  })
})
