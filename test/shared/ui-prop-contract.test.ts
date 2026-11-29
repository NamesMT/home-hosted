import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../helpers/strip-comments'
import { openingTags } from '../helpers/template-render'
import { uiNames } from '../support/uis'

const root = fileURLToPath(new URL('../..', import.meta.url))

/**
 * Vue puts an undeclared prop in `$attrs` silently, and typechecking cannot see a template caller.
 * A general scan cannot work (a native root accepts any attribute), so the two copies are paired.
 */

/** The props a component declares, from its `defineProps<{...}>()` block. */
function declaredProps(file: string): string[] {
  const text = fs.readFileSync(file, 'utf8')
  const block = /(?:withDefaults\()?defineProps<\{([\s\S]*?)\}>\(\)/.exec(text)
  const declared = block === null ? [] : [...block[1]!.matchAll(/^\s{2}(\w+)\??:/gm)].map(match => match[1]!)
  // A `defineModel('x')` is a prop too, and it is declared outside the props block.
  const models = [...text.matchAll(/defineModel<[^>]*>\('(\w+)'/g)].map(match => match[1]!)
  return [...new Set([...declared, ...models])].sort()
}

const confirmButton = (ui: string): string => path.join(root, 'uis', ui, 'src', 'components', ui === 'stock' ? 'settings/ConfirmButton.vue' : 'ConfirmButton.vue')

/** Every attribute bound on a `<ConfirmButton>` in one UI, camelCased the way Vue reads it. */
function boundOnConfirmButton(ui: string): Array<{ file: string, prop: string }> {
  const out: Array<{ file: string, prop: string }> = []
  for (const entry of fs.readdirSync(path.join(root, 'uis', ui, 'src'), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.vue') || entry.name === 'ConfirmButton.vue')
      continue
    const file = path.join(entry.parentPath, entry.name)
    // Read to the tag's own `>`: a `>` inside a `:title` ternary would truncate it.
    for (const tag of openingTags(templateRegion(fs.readFileSync(file, 'utf8')), 'ConfirmButton')) {
      for (const attribute of tag.matchAll(/(?:^|\s)(:\w+|v-model:\w+|\w[\w-]*)=/g)) {
        const name = attribute[1]!
        if (name.startsWith('@'))
          continue
        const prop = name.replace(/^:/, '').replace(/^v-model:/, '').replace(/-([a-z0-9])/g, (_all, letter: string) => letter.toUpperCase())
        if (/^v[A-Z]/.test(prop) || ['key', 'class', 'style', 'ref'].includes(prop))
          continue
        out.push({ file: path.relative(root, file).replaceAll('\\', '/'), prop })
      }
    }
  }
  return out
}

describe('the two ConfirmButton copies take the same props', () => {
  it('declares one prop set in both UIs', () => {
    const stock = declaredProps(confirmButton('stock'))
    const noc = declaredProps(confirmButton('noc-console'))
    expect(stock.length, 'stock ConfirmButton props').toBeGreaterThanOrEqual(5)
    expect(noc.length, 'noc-console ConfirmButton props').toBeGreaterThanOrEqual(5)
    // `variant`/`size` vs `tone` is the one honest difference: the two UIs have different buttons.
    const shared = ['label', 'confirmLabel', 'disabled', 'title', 'hint', 'alternativeLabel']
    for (const prop of shared)
      expect({ prop, stock: stock.includes(prop), noc: noc.includes(prop) }, `${prop} must exist in both`).toEqual({ prop, stock: true, noc: true })
  })

  it('binds no prop name its own copy does not declare', () => {
    const offenders: string[] = []
    for (const ui of uiNames()) {
      const declared = declaredProps(confirmButton(ui))
      for (const { file, prop } of boundOnConfirmButton(ui)) {
        if (!declared.includes(prop))
          offenders.push(`${file}: \`${prop}\` is not a ${ui} ConfirmButton prop (${declared.join(', ')})`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('finds the call sites to check', () => {
    for (const ui of uiNames())
      expect(boundOnConfirmButton(ui).length, `${ui} ConfirmButton call sites`).toBeGreaterThan(5)
  })
})
