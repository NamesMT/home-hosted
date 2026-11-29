import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../helpers/strip-comments'

/**
 * noc-console wraps tables in a `.tblwrap` ancestor; stock marks each scroller and is scanned
 * by uis/stock/test/mobile-layout.test.ts.
 */
const root = fileURLToPath(new URL('../..', import.meta.url))

function templates(ui: string): Array<{ file: string, body: string }> {
  const dir = path.join(root, 'uis', ui, 'src')
  const out: Array<{ file: string, body: string }> = []
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.vue')) {
      const file = path.join(entry.parentPath, entry.name)
      out.push({ file: path.relative(root, file).replaceAll('\\', '/'), body: templateRegion(fs.readFileSync(file, 'utf8')) })
    }
  }
  return out.sort((left, right) => left.file.localeCompare(right.file))
}

describe('a horizontal scroller announces itself', () => {
  it('never hand-rolls a scroller in noc-console, where only .tblwrap carries the hint', () => {
    const offenders: string[] = []
    let wrappers = 0
    for (const { file, body } of templates('noc-console')) {
      for (const match of body.matchAll(/class="([^"]*\boverflow-x-(?:auto|scroll)\b[^"]*)"/g))
        offenders.push(`${file}: "${match[1] ?? ''}"`)
      wrappers += [...body.matchAll(/class="[^"]*\btblwrap\b[^"]*"/g)].length
    }
    expect(offenders, 'a bare `overflow-x-auto` here builds a scroller with no edge hint — wrap it in .tblwrap').toEqual([])
    expect(wrappers, 'no .tblwrap anywhere — the tables have moved to another mechanism').toBeGreaterThan(0)
  })

  it('keeps .tblwrap the scroller, with the edge shadow layered on it', () => {
    const styles = fs.readFileSync(path.join(root, 'uis', 'noc-console', 'src', 'styles.css'), 'utf8')
    /** `.tblwrap` is declared twice: one rule makes the scroller, the other carries the shadow. */
    const rules = [...styles.matchAll(/^\.tblwrap\s*\{([^}]*)\}/gm)].map(match => match[1] ?? '')
    expect(rules.length, '.tblwrap is no longer declared — the tables have moved to another mechanism').toBeGreaterThan(0)

    const all = rules.join('\n')
    expect(all, '.tblwrap stopped being a scroller').toMatch(/overflow:\s*auto/)
    /** `background-attachment: local` shows and hides the shadow with the scroll position, with no script. */
    expect(all, 'the scroller lost its edge shadow').toMatch(/background:\s*linear-gradient|background-image:/)
    expect(all, 'the shadow must follow the scroll position').toContain('background-attachment: local')
    expect(all, 'the cover colour must be a declared ground, not a hardcoded one').toContain('--scroll-cover')
  })

  it('leaves the stock scan to the stock test, which really does scan stock', () => {
    const test = fs.readFileSync(path.join(root, 'uis', 'stock', 'test', 'mobile-layout.test.ts'), 'utf8')
    expect(test, 'the stock scroller guard is gone — nothing checks scroll-hint-x now').toContain('scroll-hint-x')
    expect(test, 'the stock guard no longer scans for scrollers').toContain('overflow-x-auto')
  })
})
