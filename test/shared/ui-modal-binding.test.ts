import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { uiNames } from '../support/uis'

/**
 * `Modal` emits `update:open` as it opens, so `:open` plus a handler resets the flag on the way in.
 * A source check, because a headless mount never opens the dialog.
 */
describe('the Modal binding', () => {
  it('opens with v-model:open in every view', () => {
    const roots = uiNames().map(ui => path.join(process.cwd(), 'uis', ui, 'src'))
    const offenders: string[] = []
    for (const root of roots) {
      for (const file of filesUnder(root)) {
        const source = fs.readFileSync(file, 'utf8')
        for (const match of source.matchAll(/<Modal\b[^>]*>/g)) {
          const tag = match[0]
          if (/(?<!v-model):open=/.test(tag))
            offenders.push(`${path.relative(process.cwd(), file)}: ${tag.replace(/\s+/g, ' ').slice(0, 80)}`)
        }
      }
    }
    expect(offenders, 'a Modal needs v-model:open; :open is reset by its own update event').toEqual([])
  })
})

function filesUnder(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory())
      out.push(...filesUnder(full))
    else if (entry.name.endsWith('.vue'))
      out.push(full)
  }
  return out
}
