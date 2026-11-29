import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../../../test/helpers/strip-comments'

/**
 * A count is spelled, never `4 item(s)`; a unit such as `timeout (s)` is not a count,
 * so the scan looks for `(s)` only glued to an interpolated number.
 */

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))

/** Every source file the UI ships, `.vue` templates and script strings alike. */
function sources(): Array<{ file: string, text: string }> {
  const out: Array<{ file: string, text: string }> = []
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        walk(full)
        continue
      }
      if (!/\.(?:vue|ts)$/.test(entry.name))
        continue
      out.push({ file: path.relative(root, full), text: fs.readFileSync(full, 'utf8') })
    }
  }
  walk(path.join(root, 'src'))
  return out
}

const SHIPPED = sources()

/** `(s)` glued to a template interpolation or a script template-literal count; unit labels follow a word. */
const COUNT_BEFORE_UNIT = /\{\{[^}]*\}\}[^<>{}\n]*?\(s\)/
const COUNT_IN_TEMPLATE = /\$\{[^}]*\}[^`"'\n]*?\(s\)/

/** A literal `$`, so the plant below is built without writing a `${` that a linter reads as a template. */
const DOLLAR = String.fromCharCode(36)

describe('noc-console spells its counts', () => {
  it('never renders a count as `N thing(s)`', () => {
    const offenders: string[] = []
    for (const { file, text } of SHIPPED) {
      // Comments are stripped: this test's own explanation contains the pattern it forbids.
      const clean = stripComments(text, file)
      const lines = clean.split('\n')
      lines.forEach((line, index) => {
        if (COUNT_BEFORE_UNIT.test(line) || COUNT_IN_TEMPLATE.test(line))
          offenders.push(`${file}:${index + 1}: ${line.trim().slice(0, 100)}`)
      })
    }
    expect(offenders, 'a count is singular or plural, never `(s)`').toEqual([])
  })

  /** Planted samples prove the template and script halves still fire, so a silent scan cannot look green. */
  it('catches a planted template count and a planted script count', () => {
    expect(COUNT_BEFORE_UNIT.test('<span>{{ rows.length }} route(s)</span>'), 'template half').toBe(true)
    const planted = `const m = \`restored ${DOLLAR}{n} item(s)\``
    expect(COUNT_IN_TEMPLATE.test(planted), 'script half').toBe(true)
    expect(COUNT_BEFORE_UNIT.test('<span class="field__label">timeout (s)</span>'), 'a unit is not a count').toBe(false)
  })
})
