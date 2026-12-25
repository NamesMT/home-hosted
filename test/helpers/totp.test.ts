import { describe, expect, it } from 'vitest'
import { newRecoveryCodes, newTotpSecret, recoveryHash, totpStep, totpUri } from '#src/helpers/totp'
import { totpCode } from '../support/totp'

/** RFC 6238's SHA-1 key, "12345678901234567890", in base32. */
const RFC_SECRET = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ'

describe('authenticator codes', () => {
  it.each([[59, '287082'], [1111111109, '081804'], [1111111111, '050471'], [1234567890, '005924'], [2000000000, '279037'], [20000000000, '353130']])('matches RFC 6238 at %i s', (seconds, code) => {
    expect(totpStep(RFC_SECRET, code, seconds * 1000)).toBe(Math.floor(seconds / 30))
  })

  it('accepts a clock one step off, and no more', () => {
    const at = 1111111111 * 1000
    for (const drift of [-30_000, 0, 30_000]) expect(totpStep(RFC_SECRET, '050471', at + drift)).toBe(37037037)
    for (const drift of [-60_000, 60_000]) expect(totpStep(RFC_SECRET, '050471', at + drift)).toBeNull()
  })

  it('refuses what is no code, and everything without a readable secret', () => {
    for (const code of ['', '05047', '0504711', '05047a', '٠٥٠٤٧١']) expect(totpStep(RFC_SECRET, code, 1111111111000)).toBeNull()
    for (const secret of ['', 'not base32!']) expect(totpStep(secret, totpCode(RFC_SECRET))).toBeNull()
  })

  it('makes a 160-bit secret and an address an app can read', () => {
    const secret = newTotpSecret()
    expect(secret).toMatch(/^[A-Z2-7]{32}$/)
    expect(totpStep(secret, totpCode(secret))).not.toBeNull()
    const uri = new URL(totpUri(secret, 'owner', 'My panel: 1'))
    expect(uri.href).toContain('totp/My%20panel%3A%201:owner?')
    expect(uri.href).toContain('issuer=My%20panel')
    expect(uri.searchParams.get('secret')).toBe(secret)
  })

  it('knows a recovery code however it is typed', () => {
    const codes = newRecoveryCodes()
    expect(new Set(codes).size).toBe(10)
    expect(codes[0]).toMatch(/^[a-z2-7]{4}(?:-[a-z2-7]{4}){3}$/)
    expect(recoveryHash(` ${codes[0]!.toUpperCase().replaceAll('-', ' ')} `)).toBe(recoveryHash(codes[0]!))
    expect(recoveryHash('123456')).toBeNull()
  })
})
