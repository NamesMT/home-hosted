import { envToText, linesToArray, textToEnv } from '@shared/fields'
import { describe, expect, it } from 'vitest'

describe('the shared textarea conversions', () => {
  it('trims both sides of a KEY=value pair and drops blank lines', () => {
    expect(textToEnv(' A = 1 \n\nB=2\n')).toEqual({ A: '1', B: '2' })
  })

  it('drops a line that names no key, rather than storing it under an empty one', () => {
    // A line with no `=` or starting with one names nothing; an empty key is not stored.
    expect(textToEnv('=x\nno-separator\nK=v')).toEqual({ K: 'v' })
  })

  it('trims each list entry and drops the blank ones', () => {
    expect(linesToArray(' a \n\n b ')).toEqual(['a', 'b'])
    expect(linesToArray('')).toEqual([])
  })

  it('round-trips an env map through the textarea', () => {
    const env = { DATA_DIR: '{home}/.app', PORT: '3000' }
    expect(textToEnv(envToText(env))).toEqual(env)
  })

  it('keeps the value’s own `=` signs and inner spaces', () => {
    // Only the first `=` separates: a base64 or a query string must survive verbatim.
    expect(textToEnv('TOKEN=a=b=c')).toEqual({ TOKEN: 'a=b=c' })
  })
})
