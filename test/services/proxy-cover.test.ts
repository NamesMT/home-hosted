import { describe, expect, it } from 'vitest'
import { coversHost } from '#src/services/proxy-certificates/certificates'

describe('coversHost', () => {
  it('matches an exact name, case-insensitively', () => {
    expect(coversHost(['example.com'], 'example.com')).toBe(true)
    expect(coversHost(['example.com'], 'EXAMPLE.COM')).toBe(true)
    expect(coversHost(['example.com'], 'www.example.com')).toBe(false)
  })

  it('matches a wildcard for exactly one label', () => {
    expect(coversHost(['*.example.com'], 'www.example.com')).toBe(true)
    expect(coversHost(['*.example.com'], 'example.com')).toBe(false)
    expect(coversHost(['*.example.com'], 'a.b.example.com')).toBe(false)
    expect(coversHost(['*.example.com'], '.example.com'), 'an empty label is not a label').toBe(false)
  })

  it('does not let a wildcard match a lookalike domain', () => {
    expect(coversHost(['*.example.com'], 'notexample.com')).toBe(false)
    expect(coversHost(['*.example.com'], 'xexample.com')).toBe(false)
    expect(coversHost(['*.example.com'], 'evilexample.com')).toBe(false)
  })

  it('treats a bare `*` and an empty list as covering nothing', () => {
    expect(coversHost(['*'], 'anything.com')).toBe(false)
    expect(coversHost([], 'x.com')).toBe(false)
  })

  it('answers true when any entry in the list covers the name', () => {
    expect(coversHost(['other.com', '*.example.com'], 'www.example.com')).toBe(true)
  })
})
