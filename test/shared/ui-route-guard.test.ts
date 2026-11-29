import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { uiNames } from '../support/uis'

/**
 * A route missing from `WORKSPACE_ROUTES` redirects a canonical URL to itself, an infinite loop.
 * A source check, because a mounted component never runs the guard.
 */
describe('the workspace route guard', () => {
  for (const ui of uiNames()) {
    it(`${ui} names every workspace route in WORKSPACE_ROUTES`, () => {
      const source = fs.readFileSync(path.join(process.cwd(), 'uis', ui, 'src', 'router.ts'), 'utf8')

      const declared = [...source.matchAll(/path: '\/w\/:workspaceId[^']*',\s*name: '([^']+)'/g)].map(match => match[1]!)
      expect(declared.length, 'the routes must be parsed').toBeGreaterThanOrEqual(3)

      const guardMatch = /const WORKSPACE_ROUTES = new Set\(\[([^\]]+)\]\)/.exec(source)
      expect(guardMatch, 'WORKSPACE_ROUTES must exist').not.toBeNull()
      const guarded = new Set([...guardMatch![1]!.matchAll(/'([^']+)'/g)].map(match => match[1]!))

      const missing = declared.filter(name => !guarded.has(name))
      expect(missing, 'a missing name makes the guard redirect the page to itself').toEqual([])
    })
  }
})
