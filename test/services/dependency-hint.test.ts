import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stockCopy } from '../helpers/stock-copy'

const root = fileURLToPath(new URL('../..', import.meta.url))

const HINTS = [
  // Stock's hint comes from its i18n catalog; noc-console keeps the copy inline.
  ['stock editor', null, 'serverForm.dependsOnHint'],
  ['stock dialog', null, 'serverForm.dependsOnHint'],
  ['noc-console', 'uis/noc-console/src/lib/serverForm.ts', null],
] as const

function hintText(file: string | null, key: string | null): string {
  return key === null ? fs.readFileSync(path.join(root, file!), 'utf8') : stockCopy(key)
}

describe('the dependsOn hint', () => {
  it('states that a dependency is waited for until healthy', () => {
    for (const [name, file, key] of HINTS) {
      const text = hintText(file, key)
      expect(text, `${name} must carry a hint for dependsOn`).toMatch(/started first/i)
      expect(text, `${name} must say the wait is for health`).toMatch(/healthy/i)
      expect(text, `${name} must not use the ambiguous "reverse order"`).not.toMatch(/reverse order/i)
    }
  })

  it('says the dependency is stopped last, not first', () => {
    for (const [name, file, key] of HINTS)
      expect(hintText(file, key), `${name} must say stopped last`).toMatch(/stopped last/i)
  })
})
