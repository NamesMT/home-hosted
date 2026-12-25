import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = fileURLToPath(new URL('../..', import.meta.url))

describe('the UI contract route table', () => {
  it('names every route the shared client calls', () => {
    // Also the per-UI workspace-scoped wrappers: `scoped()` differs per UI, so those calls stay in each UI.
    const sources = [
      fs.readFileSync(path.join(root, 'src/shared/api-client.ts'), 'utf8'),
      fs.readFileSync(path.join(root, 'uis/stock/src/lib/api.ts'), 'utf8'),
    ]
    const called = new Set<string>()
    for (const source of sources) {
      for (const m of source.matchAll(/scoped\(\s*[`']([^`'$]*\/api\/[^`'$]*)|request(?:<[^>]*>)?\(\s*[`']([^`'$]*\/api\/[^`'$]*)/g)) {
        const route = (m[1] ?? m[2])!
        called.add(route.replace(/\$\{[^}]*\}/g, ':id').replace(/\/+$/, ''))
      }
    }

    expect(called.size, 'the clients must name several routes').toBeGreaterThanOrEqual(20)
    expect([...called].some(r => r.startsWith('/api/ddns')), 'the scoped half must be included').toBe(true)

    const doc = fs.readFileSync(path.join(root, 'docs/API_REFERENCE.md'), 'utf8')
    const undocumented = [...called].filter((route) => {
      const stem = route.split('/').slice(0, 3).join('/')
      return !doc.includes(stem)
    })
    expect(undocumented.sort(), 'a route the UIs call that the contract never names').toEqual([])
  })
})
