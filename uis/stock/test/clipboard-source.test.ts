import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../../../test/helpers/strip-comments'

/** `navigator.clipboard` is undefined on insecure origins; every copy must go through `copyText`. */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')

/**
 * Every way to reach the clipboard object: a property, a bracket, or a destructure from `navigator`.
 * The `@/lib/clipboard` import path is deliberately not a match.
 */
const REACH = /navigator\s*(?:\.\s*clipboard|\[\s*['"`]clipboard['"`]\s*\])|\{[^}]*\bclipboard\b[^}]*\}\s*=\s*navigator/g

function clipboardReaches(source: string): string[] {
  return [...stripComments(source).matchAll(REACH)].map(match => match[0])
}

describe('the clipboard has one writer', () => {
  it('finds the sources to check, so a broken glob cannot pass for free', () => {
    const files = fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile() && /\.(?:ts|vue)$/.test(entry.name))
    expect(files.length).toBeGreaterThan(20)
  })

  it('reaches the API in every spelling, or the matcher is decoration', () => {
    expect(clipboardReaches('navigator.clipboard.writeText(t)'), 'the spelling it already caught').toHaveLength(1)
    expect(clipboardReaches('navigator[\'clipboard\'].writeText(t)'), 'bracket access').toHaveLength(1)
    expect(clipboardReaches('const { clipboard } = navigator\nclipboard?.writeText(t)'), 'a destructured alias').toHaveLength(1)
    expect(clipboardReaches('// navigator.clipboard is absent on http, so copyText guards it'), 'a comment is not a call').toHaveLength(0)
    expect(clipboardReaches('import { copyText } from \'@/lib/clipboard\''), 'the import path is not a reach').toHaveLength(0)
  })

  it('routes every clipboard write through the helper', () => {
    const offenders: string[] = []
    for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:ts|vue)$/.test(entry.name))
        continue
      const file = path.join(entry.parentPath, entry.name)
      const relative = path.relative(srcDir, file)
      if (relative === path.join('lib', 'clipboard.ts'))
        continue
      // This stripper knows a `//` in a URL is not a comment; the helper's docstring quotes `http://`.
      const source = stripComments(fs.readFileSync(file, 'utf8'), entry.name)
      for (const match of source.matchAll(REACH)) {
        const line = source.slice(0, match.index).split('\n').length
        offenders.push(`${relative}:${line}`)
      }
    }
    expect(offenders).toEqual([])
  })
})
