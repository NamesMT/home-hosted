import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../helpers/strip-comments'
import { uiNames } from '../support/uis'

/** A source scan, because happy-dom computes no accessible name. */
const root = fileURLToPath(new URL('../..', import.meta.url))

function templates(): Array<{ file: string, body: string }> {
  const out: Array<{ file: string, body: string }> = []
  for (const ui of uiNames()) {
    const dir = path.join(root, 'uis', ui, 'src')
    for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && entry.name.endsWith('.vue'))
        out.push({ file: path.relative(root, path.join(entry.parentPath, entry.name)).replaceAll('\\', '/'), body: templateRegion(fs.readFileSync(path.join(entry.parentPath, entry.name), 'utf8')) })
    }
  }
  return out.sort((left, right) => left.file.localeCompare(right.file))
}

/** A control whose own opening tag names it: the three attribute forms, all equally valid. */
function namedByAttribute(opening: string): boolean {
  return /aria-label\s*=/.test(opening)
    || /aria-labelledby\s*=/.test(opening)
    || /\btitle\s*=/.test(opening)
    || /\bv-html\s*=/.test(opening)
}

/** Whether a `<label>` opens before `index` and has not closed by then — an implicit association. */
function insideLabel(body: string, index: number): boolean {
  const before = body.slice(0, index)
  const opens = [...before.matchAll(/<label\b/g)].length
  const closes = [...before.matchAll(/<\/label>/g)].length
  return opens > closes
}

/** Whether an `id` this control carries is the target of some `label[for]` in the same template. */
function namedByFor(body: string, opening: string): boolean {
  const id = /\bid\s*=\s*"([^"]+)"/.exec(opening)?.[1]
  if (id === undefined)
    return false
  return new RegExp(`<label[^>]*\\bfor\\s*=\\s*"${id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(body)
}

describe('every interactive control has an accessible name', () => {
  it('finds the controls in both UIs', () => {
    let selects = 0
    let buttons = 0
    for (const { body } of templates()) {
      selects += [...body.matchAll(/<select\b/g)].length
      buttons += [...body.matchAll(/<button\b|<AppButton\b/g)].length
    }
    expect(selects, 'the scan found no <select> — a broken glob would pass for free').toBeGreaterThan(5)
    expect(buttons, 'the scan found no buttons').toBeGreaterThan(30)
  })

  it('names every select', () => {
    const offenders: string[] = []
    for (const { file, body } of templates()) {
      for (const match of body.matchAll(/<select\b[^>]*>/g)) {
        const opening = match[0]
        const index = match.index ?? 0
        if (namedByAttribute(opening) || insideLabel(body, index) || namedByFor(body, opening))
          continue
        offenders.push(`${file}: ${opening.replace(/\s+/g, ' ').slice(0, 110)}`)
      }
    }
    expect(offenders, 'a select with no accessible name announces only its value').toEqual([])
  })

  /**
   * A `placeholder` is not a name. Checkbox, radio, file and similar types are excluded:
   * each has its own naming convention here.
   */
  it('names every text-like input, where a placeholder is not a name', () => {
    const offenders: string[] = []
    let seen = 0
    for (const { file, body } of templates()) {
      for (const match of body.matchAll(/<input\b[^>]*>/g)) {
        const opening = match[0]
        const index = match.index ?? 0
        if (/type\s*=\s*"(?:checkbox|radio|file|range|color|date|datetime-local|time|month|week|hidden|submit|reset|button|image|search)"/.test(opening))
          continue
        seen += 1
        if (namedByAttribute(opening) || insideLabel(body, index) || namedByFor(body, opening))
          continue
        offenders.push(`${file}: ${opening.replace(/\s+/g, ' ').slice(0, 110)}`)
      }
    }
    expect(seen, 'no text-like input found — the scan is stale').toBeGreaterThan(10)
    expect(offenders, 'a named text field announces only "text field"; a placeholder is not a name').toEqual([])
  })

  it('names every button, including an icon-only one added later', () => {
    const offenders: string[] = []
    for (const { file, body } of templates()) {
      for (const match of body.matchAll(/<(?:button|AppButton)\b[^>]*>([\s\S]*?)<\/(?:button|AppButton)>/g)) {
        const opening = /<(?:button|AppButton)\b[^>]*>/.exec(match[0])?.[0] ?? match[0]
        if (namedByAttribute(opening))
          continue
        /** A wrapper's `<slot />` button is named by its caller; naming the wrapper would override every caller's text. */
        if (/<slot\b/.test(match[1] ?? ''))
          continue
        // Text of its own? Tags are stripped, entities count as a glyph a reader hears.
        const inner = (match[1] ?? '').replace(/<[^>]+>/g, ' ').replace(/&[a-z]+;/g, 'x').trim()
        if (inner.length > 0)
          continue
        if (namedByFor(body, opening))
          continue
        offenders.push(`${file}: ${opening.replace(/\s+/g, ' ').slice(0, 110)}`)
      }
    }
    expect(offenders, 'a button with no accessible name announces only "button"').toEqual([])
  })

  it('accepts a control named by its wrapping label', () => {
    const files = templates().filter(entry => entry.body.includes('type="file"'))
    expect(files.length, 'no file input anywhere — the scan is stale').toBeGreaterThan(0)
    let wrapping = 0
    for (const { body } of files) {
      for (const match of body.matchAll(/<input[^>]*type\s*=\s*"file"[^>]*>/g)) {
        if (insideLabel(body, match.index ?? 0))
          wrapping += 1
      }
    }
    expect(wrapping, 'a file input is no longer named by a wrapping label — check how it is named now').toBeGreaterThan(0)
  })

  it('associates an error message with the field that reports it', () => {
    const offenders: string[] = []
    let checked = 0
    for (const { file, body } of templates()) {
      if (!/aria-invalid/.test(body))
        continue
      checked += 1
      if (!/aria-describedby/.test(body))
        offenders.push(`${file}: sets aria-invalid but no aria-describedby`)
      else if (!/\$\{id\}-hint/.test(body))
        offenders.push(`${file}: points aria-describedby at an id no element carries`)
    }
    expect(checked, 'no component sets aria-invalid — the scan is stale').toBeGreaterThan(0)
    expect(offenders, 'a screen reader announces "invalid" and then an unattached sentence').toEqual([])
  })
})
