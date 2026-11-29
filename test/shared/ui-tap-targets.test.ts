import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cssRules } from '../helpers/strip-comments'

/** happy-dom has no layout engine, so these are source rules on the shape that sets the size. */
const repoRoot = fileURLToPath(new URL('../..', import.meta.url))
const floorPath = path.join(repoRoot, 'uis/tap-targets.css')
const UIS = ['noc-console', 'stock'] as const

function read(file: string): string {
  return fs.readFileSync(file, 'utf8')
}

/** Comments and strings are blanked by the shared reader: a regex stripper breaks on `content: '/*'`. */
function declaredPx(source: string, selector: string, property: 'min-width' | 'min-height'): number[] {
  const values: number[] = []
  for (const rule of cssRules(source)) {
    if (!rule.selectors.includes(selector))
      continue
    const match = new RegExp(`(?<![\\w-])${property}\\s*:\\s*(-?[\\d.]+)px`).exec(rule.body)
    if (match?.[1] !== undefined)
      values.push(Number(match[1]))
  }
  return values
}

/** The rules inside one `@media` tier, by its condition — the 44 px tier is asked for by name. */
function rulesInTier(source: string, condition: string): string {
  return cssRules(source)
    .filter(rule => rule.media.includes(condition))
    .map(rule => `${rule.selectors.join(', ')} {${rule.body}}`)
    .join('\n')
}

describe('every control has a thumb-sized target', () => {
  it('finds the floor file the UIs share', () => {
    expect(fs.existsSync(floorPath), `missing ${floorPath}`).toBe(true)
  })

  it('is imported by both UIs, not one', () => {
    const missing: string[] = []
    for (const ui of UIS) {
      const css = read(path.join(repoRoot, 'uis', ui, 'src', 'styles.css'))
      if (!css.includes('tap-targets.css'))
        missing.push(`uis/${ui}/src/styles.css does not import ../../tap-targets.css`)
    }
    expect(missing).toEqual([])
  })

  it('states the decided numbers: 24 px at normal density, 44 px on a coarse pointer', () => {
    const css = read(floorPath)
    expect(css).toMatch(/--hh-tap:\s*24px/)
    expect(css).toMatch(/--hh-tap-icon:\s*24px/)
    // The 44 px tier must be the coarse-pointer one, or a desktop window gets restyled for a
    // thumb and the rule stops meaning "touch".
    const coarse = rulesInTier(css, '(pointer: coarse)')
    expect(coarse, 'no @media (pointer: coarse) block').not.toBe('')
    expect(coarse).toMatch(/--hh-tap:\s*44px/)
    expect(coarse).toMatch(/--hh-tap-icon:\s*44px/)
  })

  it('never lets a UI re-pin a control class under the 24px floor', () => {
    const offenders: string[] = []
    for (const ui of UIS) {
      const css = read(path.join(repoRoot, 'uis', ui, 'src', 'styles.css'))
      for (const property of ['min-width', 'min-height'] as const) {
        for (const value of declaredPx(css, '.btn--icon', property)) {
          if (value < 24)
            offenders.push(`uis/${ui}/src/styles.css: .btn--icon { ${property}: ${value}px } is under the 24px floor`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('sizes the two icon-control shapes both UIs render', () => {
    const css = read(floorPath)
    expect(css).toMatch(/button:not\(\[role='switch'\]\):has\(>\s*svg:only-child\)/)
    expect(css).toMatch(/a:has\(>\s*svg:only-child\)/)
    expect(css).toMatch(/\.btn--icon/)
  })
})

/** `::file-selector-button` cannot be measured by happy-dom, so the shape that sizes it is pinned. */
describe('the file input', () => {
  const floor = read(floorPath)

  it('is covered by the floor, and so is its selector button', () => {
    expect(floor).toContain('input[type=\'file\']')
    expect(floor).toContain('::file-selector-button')
    expect(floor).not.toMatch(/input:not\(\[type='checkbox'\]\).*not\(\[type='file'\]\)/)
  })
})
