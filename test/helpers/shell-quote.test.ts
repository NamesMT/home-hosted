import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { quoteForCmd, shellQuote } from '#src/helpers/shell'

/**
 * What `cmd.exe` does with a double-quoted region: a run of N backslashes followed by a quote emits
 * N/2 backslashes plus a literal quote when N is odd, and a run before anything else passes through.
 */
function cmdUnquote(quoted: string): string {
  const inner = quoted.slice(1, -1)
  let out = ''
  for (let index = 0; index < inner.length;) {
    if (inner[index] !== '\\') {
      out += inner[index++]
      continue
    }
    let run = 0
    while (inner[index] === '\\') {
      run += 1
      index += 1
    }
    if (inner[index] === undefined) {
      out += '\\'.repeat(run / 2)
      break
    }
    if (inner[index] === '"') {
      out += '\\'.repeat(Math.floor(run / 2))
      if (run % 2 === 1) {
        out += '"'
        index += 1
      }
    }
    else {
      out += '\\'.repeat(run)
    }
  }
  return out.replaceAll('%%', '%')
}

/** `shellQuote` on Windows, by presenting that platform for the duration of the call. */
function win32Quote(value: string): string {
  const platform = Object.getOwnPropertyDescriptor(process, 'platform')
  Object.defineProperty(process, 'platform', { value: 'win32', configurable: true })
  try {
    return shellQuote(value)
  }
  finally {
    Object.defineProperty(process, 'platform', platform!)
  }
}

describe('shell quoting', () => {
  /** The real branch is the platform's, so this asserts the POSIX shape only where that is what runs. */
  it.skipIf(process.platform === 'win32')('quotes for POSIX with single quotes, escaping an embedded one', () => {
    expect(shellQuote('/tmp/a b')).toBe(`'/tmp/a b'`)
    expect(shellQuote(`/tmp/it's`)).toBe(`'/tmp/it'\\''s'`)
  })

  /**
   * A Windows home is `C:\Users\…`, so the naive `"…"` doubled nothing and cmd turned the trailing
   * backslash into an escaped quote: the pasted command silently reached a different directory.
   */
  it.each([
    'C:\\Users\\me\\.home-hosted\\.hh',
    'C:\\Program Files\\app',
    'plain',
    '/posix/style',
    'x%PATH%y',
  ])('round-trips %s through the cmd.exe quoting rule', (value) => {
    // Every Windows branch reachable from shellQuote, so a regression in either is caught.
    for (const quote of [quoteForCmd, win32Quote])
      expect(cmdUnquote(quote(value))).toBe(value)
  })

  it('doubles a backslash run before the closing quote, which cmd would otherwise escape', () => {
    expect(quoteForCmd('C:\\a\\')).toBe('"C:\\a\\\\"')
  })
})
