import { describe, expect, it } from 'vitest'
import { secretEqual } from '#src/helpers/secret-compare'

/** Constant timing is not measurable here; it rests on `timingSafeEqual`. This pins the surrounding contract. */
describe('secretEqual', () => {
  it('accepts only exact matches', () => {
    expect(secretEqual('hh_abc123', 'hh_abc123')).toBe(true)
    expect(secretEqual('hh_abc124', 'hh_abc123')).toBe(false)
    expect(secretEqual('hh_abc12', 'hh_abc123'), 'prefix is not a match').toBe(false)
    expect(secretEqual('hh_abc1234', 'hh_abc123')).toBe(false)
    expect(secretEqual('', 'hh_abc123')).toBe(false)
    expect(secretEqual('hh_abc123', '')).toBe(false)
  })

  it('refuses a mismatch wherever it differs', () => {
    const secret = 'hh_0123456789abcdefghij'
    const early = `X${secret.slice(1)}`
    const late = `${secret.slice(0, -1)}X`
    expect(secretEqual(early, secret)).toBe(false)
    expect(secretEqual(late, secret)).toBe(false)
    expect(early.length, 'same length, so length alone is not what differs').toBe(secret.length)
    expect(late.length).toBe(secret.length)
  })

  it('never matches an empty secret', () => {
    // Also catches a naive `a === b` replacement, which would accept two empty strings.
    expect(secretEqual('', '')).toBe(false)
    expect(secretEqual('', 'any-secret')).toBe(false)
  })

  it('does not throw on a length mismatch, which timingSafeEqual alone would', () => {
    expect(() => secretEqual('short', 'a-much-longer-expected-secret')).not.toThrow()
  })

  it('handles multi-byte input without splitting a character', () => {
    expect(secretEqual('héllo', 'héllo')).toBe(true)
    expect(secretEqual('héllo', 'hello')).toBe(false)
  })
})
