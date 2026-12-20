import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/** Reads the two config files rather than booting a server: the failure is a missing proxy key. */
const root = fileURLToPath(new URL('../..', import.meta.url))

function sameOriginPaths(source: string): string[] {
  const found = new Set<string>()
  for (const m of source.matchAll(/fetch\(\s*[`'"](\/[^`'"$]*)|href="(\/[^"$]*)/g)) {
    const value = (m[1] ?? m[2])!
    if (!value.startsWith('/api'))
      found.add(`/${value.split('/')[1] ?? ''}`)
  }
  return [...found].filter(Boolean).sort()
}

function uiSources(): string[] {
  const found: string[] = []
  const uisDir = path.join(root, 'uis')
  for (const ui of fs.readdirSync(uisDir, { withFileTypes: true })) {
    if (!ui.isDirectory())
      continue
    const srcDir = path.join(uisDir, ui.name, 'src')
    if (!fs.existsSync(srcDir))
      continue
    for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
      if (entry.isFile() && /\.(?:ts|vue)$/.test(entry.name))
        found.push(path.join(entry.parentPath, entry.name))
    }
  }
  return found.sort()
}

describe('the dev proxy forwards every non-API path a UI reads', () => {
  it('finds the UI sources, so a broken glob cannot pass for free', () => {
    expect(uiSources().length).toBeGreaterThan(40)
  })

  it('names a proxy entry for each one', () => {
    const shared = fs.readFileSync(path.join(root, 'uis/vite.shared.ts'), 'utf8')
    const proxied = new Set(
      [...shared.matchAll(/^\s*'([^']+)':\s*\{\s*target:/gm)].map(m => m[1]!),
    )
    expect(proxied.has('/api')).toBe(true)

    const missing = new Set<string>()
    for (const file of uiSources()) {
      for (const prefix of sameOriginPaths(fs.readFileSync(file, 'utf8'))) {
        if (!proxied.has(prefix))
          missing.add(`${prefix} (from ${path.relative(root, file)})`)
      }
    }
    expect([...missing]).toEqual([])
  })

  it('keeps the paths the UI contract promises, one of them still outside /api', () => {
    const shared = fs.readFileSync(path.join(root, 'uis/vite.shared.ts'), 'utf8')
    expect(shared).toContain('\'/healthz\'')
    expect(shared).toContain('/openapi')
  })
})
