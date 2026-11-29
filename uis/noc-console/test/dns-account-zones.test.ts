import type { ProxyDnsAccountView } from '@shared/contracts'
import { describe, expect, it } from 'vitest'
import { dnsAccountOptions } from '../src/lib/proxy'

/** An account with no zones covers nothing automatic, so the picker says so where the choice is made. */
function account(overrides: Partial<ProxyDnsAccountView> = {}): ProxyDnsAccountView {
  return {
    workspace: 'default',
    account: 'cf',
    provider: 'cloudflare',
    label: 'Home zone',
    writesTxt: true,
    hasCredentials: true,
    ...overrides,
  }
}

describe('the DNS account picker', () => {
  it('names the zones an account holds', () => {
    const [, listed] = dnsAccountOptions([account({ zones: ['example.com'] })])
    expect(listed!.label).toContain('example.com')
  })

  it('says so when an account holds none, which makes Automatic skip it', () => {
    const [, listed] = dnsAccountOptions([account({ zones: [] })])
    expect(listed!.label).toContain('no zones')
  })

  /** An older panel sends no `zones` at all; that is not the same as "holds none". */
  it('says nothing when the panel is too old to report zones', () => {
    const [, listed] = dnsAccountOptions([account()])
    expect(listed!.label).not.toContain('no zones')
  })

  it('keeps the picker readable rather than listing a long zone set', () => {
    const many = dnsAccountOptions([account({ zones: ['a.test', 'b.test', 'c.test', 'd.test'] })])
    expect(many[1]!.label).not.toContain('a.test')
  })
})
