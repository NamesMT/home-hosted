import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { t } from '../src/i18n'

/** Compares the resolved sentences, not the key names, which could agree while the copy drifted. */
const root = fileURLToPath(new URL('..', import.meta.url))
const DIALOG = path.join(root, 'src/components/server/AddServerDialog.vue')
const EDITOR = path.join(root, 'src/components/server/ServerConfigEditor.vue')

/** Labels whose two hints carry different information on purpose. */
const COMPLEMENTARY = new Map([
  ['Arguments', 'the dialog explains that whitespace is preserved; the editor lists the placeholders'],
  ['Bind address', 'the dialog warns about exposure; the editor explains when a custom IPv4 stays selectable'],
  ['Run a bootstrap', 'the dialog says what a bootstrap is for; the editor says what `off` writes'],
])

/** The text behind an attribute: a catalog key resolves, a literal stays as written. */
function wording(raw: string): string {
  const key = /^t\('([^']+)'\)$/.exec(raw.trim())
  return key === null ? raw : t(key[1]!)
}

function hintsByLabel(file: string): Map<string, string> {
  const text = fs.readFileSync(file, 'utf8')
  const out = new Map<string, string>()
  // One element at a time, so a `Disclosure`'s own hint is never read as some field's.
  for (const tag of text.split('<').slice(1)) {
    const end = tag.indexOf('>')
    if (end === -1)
      continue
    const element = tag.slice(0, end)
    const label = /:?label="([^"]*)"/.exec(element)
    const hint = /:?hint="([^"]*)"/.exec(element)
    if (label !== null && hint !== null)
      out.set(wording(label[1]!), wording(hint[1]!))
  }
  return out
}

describe('field hints', () => {
  it('describes a shared field the same way in both places', () => {
    const dialog = hintsByLabel(DIALOG)
    const editor = hintsByLabel(EDITOR)
    expect(dialog.size).toBeGreaterThan(15)
    expect(editor.size).toBeGreaterThan(12)

    const divergent = [...dialog.keys()]
      .filter(label => editor.has(label) && editor.get(label) !== dialog.get(label))
      .filter(label => !COMPLEMENTARY.has(label))

    expect(divergent, 'a shared label with two hints means one of them is the vaguer duplicate').toEqual([])
  })

  it('keeps the documented exceptions to three, so one is added deliberately', () => {
    const dialog = hintsByLabel(DIALOG)
    const editor = hintsByLabel(EDITOR)
    const actuallyDifferent = [...dialog.keys()]
      .filter(label => editor.has(label) && editor.get(label) !== dialog.get(label))
    expect(actuallyDifferent.sort()).toEqual([...COMPLEMENTARY.keys()].sort())
  })
})
