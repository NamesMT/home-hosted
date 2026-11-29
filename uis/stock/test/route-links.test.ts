import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const repoRoot = path.resolve(root, '..', '..')

/** The file kinds that can hold a link; a regex literal inside `.test()` trips the lint. */
const SOURCE_FILE = /\.(?:vue|ts)$/

function sources(ui: string): string[] {
  const base = path.join(repoRoot, 'uis', ui, 'src')
  return readdirSync(base, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile() && SOURCE_FILE.test(entry.name))
    .map(entry => path.join(entry.parentPath ?? (entry as unknown as { path: string }).path, entry.name))
}

function declaredPaths(ui: string): string[] {
  const text = readFileSync(path.join(repoRoot, 'uis', ui, 'src', 'router.ts'), 'utf8')
  return [...text.matchAll(/path:\s*'([^']+)'/g)].map(match => match[1]!)
}

/** A `to` that is a plain literal starting with `/`; a `workspacePath(...)` call is the correct form. */
const LITERAL_TO = /:to="`?(\/[^`"]*)`?"/g

describe('route links', () => {
  for (const ui of ['stock', 'noc-console']) {
    it(`${ui}: every literal link matches a declared path or a builder`, () => {
      const routes = declaredPaths(ui)
      const isDeclared = (target: string): boolean => {
        if (target.startsWith('/w/'))
          return true // workspace pages are built by `workspacePath`, which owns the shape
        return routes.some((route) => {
          if (route === target)
            return true
          const pattern = new RegExp(`^${route.replace(/:[^/]+/g, '[^/]+').replace(/\*/g, '.*')}$`)
          return pattern.test(target)
        })
      }

      const offenders: string[] = []
      for (const file of sources(ui)) {
        const text = readFileSync(file, 'utf8')
        for (const match of text.matchAll(LITERAL_TO)) {
          const target = match[1]!
          // An interpolated target is fine when it carries the workspace segment itself (`/w/${id}/logs`).
          if (target.startsWith('/w/'))
            continue
          if (target.includes('${'))
            offenders.push(`${path.relative(repoRoot, file)}: ${match[0]} — no workspace segment; use workspacePath()`)
          else if (!isDeclared(target))
            offenders.push(`${path.relative(repoRoot, file)}: ${match[0]} — no route declares it`)
        }
      }
      expect(offenders).toEqual([])
    })
  }
})
