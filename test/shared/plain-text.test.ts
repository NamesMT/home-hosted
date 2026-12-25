import { describe, expect, it } from 'vitest'
import { plainText } from '#src/shared/plain-text'

describe('plainText', () => {
  it.each([
    ['CSI, both spellings', '\u001B[1;31mred\u001B[0m \u009B2Jcleared', 'red cleared'],
    ['OSC ended by BEL, ST or C1 ST', '\u001B]0;title\u0007a\u001B]8;;http://x\u001B\\link\u001B]8;;\u001B\\ \u009D0;t\u009Cb', 'alink b'],
    ['DCS and APC strings', '\u001BPq#0\u001B\\a\u001B_x\u001B\\b', 'ab'],
    ['short escapes', '\u001B(Ba\u001Bcb\u001B7', 'ab'],
    ['lone controls', 'a\u0000\u0007\b\r\u007F\u0085b\u001B', 'ab'],
    ['text that is hidden or reordered', 'a\u202Eb\u200Bc\u2066d\uFEFF', 'abcd'],
    ['tag characters, which spell text nobody sees', 'ok\u{E0001}\u{E0068}\u{E0069}\xAD\u061C 👍', 'ok 👍'],
  ])('removes %s', (_what, input, expected) => {
    expect(plainText(input)).toBe(expected)
  })

  it('keeps tabs, newlines and ordinary text', () => {
    expect(plainText('a\tb\n[31m café 日本 ✓')).toBe('a\tb\n[31m café 日本 ✓')
  })

  it('does not let an unterminated sequence hide the rest of the line', () => {
    expect(plainText('\u001B]0;exfiltrating')).toBe('0;exfiltrating')
  })

  it('leaves no sequence behind when removing one joins the halves of another', () => {
    expect(plainText('\u001B\u001B[0m[31mx')).not.toMatch(/\p{Cc}/u)
  })

  it('stays linear on hostile input', () => {
    const started = performance.now()
    for (const piece of ['\u001B]', '\u009D', '\u001B[0', '\u009B', '\u001B '])
      plainText(piece.repeat(200_000))
    expect(performance.now() - started).toBeLessThan(2000)
  })
})
