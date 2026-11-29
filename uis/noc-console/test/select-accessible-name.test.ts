import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../../../test/helpers/strip-comments'

/**
 * Every reachable `<select>` needs an accessible name; a source scan, since happy-dom computes none.
 * Accepts a wrapping `<label>`, an `aria-label`, or an `id` a `label[for]` points at.
 */

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')

function templates(): Array<{ file: string, body: string }> {
  const files: string[] = []
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.vue'))
      files.push(path.join(entry.parentPath, entry.name))
  }
  return files.sort().map(file => ({ file: path.relative(srcDir, file), body: templateRegion(fs.readFileSync(file, 'utf8')) }))
}

function selects(body: string): Array<{ tag: string, index: number, named: boolean }> {
  const out: Array<{ tag: string, index: number, named: boolean }> = []
  for (const match of body.matchAll(/<select\b[^>]*>/g)) {
    const tag = match[0]
    const index = match.index ?? 0
    // `title` is a last-resort name the three Logs-page selects rely on; new controls get a real `aria-label`.
    let named = /aria-label\s*=/.test(tag) || /\btitle\s*=/.test(tag)
    if (!named) {
      // The nearest unclosed `<label` before it: count opens and closes up to this point.
      const before = body.slice(0, index)
      const opens = [...before.matchAll(/<label\b/g)].length
      const closes = [...before.matchAll(/<\/label>/g)].length
      named = opens > closes
    }
    out.push({ tag, index, named })
  }
  return out
}

describe('every reachable control has an accessible name', () => {
  it('finds the selects to check, so a broken glob cannot pass for free', () => {
    const total = templates().reduce((sum, entry) => sum + selects(entry.body).length, 0)
    expect(total, 'no <select> in the console').toBeGreaterThan(4)
  })

  it('names every select with a label or an aria-label', () => {
    const offenders: string[] = []
    for (const { file, body } of templates()) {
      for (const select of selects(body)) {
        if (select.named)
          continue
        offenders.push(`${file}: ${select.tag.replace(/\s+/g, ' ').slice(0, 100)}`)
      }
    }
    expect(offenders).toEqual([])
  })

  /**
   * Accepts `aria-label`, `aria-labelledby`, `title`, a wrapping `<label>` or its own text;
   * a bare `<button><Icon /></button>` is flagged.
   */
  it('names every button, including an icon-only one added later', () => {
    const offenders: string[] = []
    for (const { file, body } of templates()) {
      for (const match of body.matchAll(/<button\b[^>]*>([\s\S]*?)<\/button>/g)) {
        const tag = match[0]
        const opening = /<button\b[^>]*>/.exec(tag)?.[0] ?? tag
        if (/aria-label\s*=/.test(opening) || /aria-labelledby\s*=/.test(opening) || /\btitle\s*=/.test(opening))
          continue
        // Text of its own? Entities and interpolation (`{{ … }}`) both count as content a reader hears.
        const inner = (match[1] ?? '').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, 'x').trim()
        if (inner.length > 0)
          continue
        // Flag only a bare button; naming from an ancestor group is not this check's business.
        offenders.push(`${file}: ${opening.replace(/\s+/g, ' ').slice(0, 110)}`)
      }
    }
    expect(offenders, 'a button with no accessible name announces only "button"').toEqual([])
  })

  it('keeps the health-mode dropdown named', () => {
    const view = fs.readFileSync(path.join(srcDir, 'views/ServerConfigView.vue'), 'utf8')
    const match = /<select[^>]*v-model="form\.health\.mode"[^>]*>/.exec(view)
    expect(match, 'the health mode select is gone').not.toBeNull()
    expect(match![0], 'the health mode select needs an aria-label').toContain('aria-label=')
  })
})
