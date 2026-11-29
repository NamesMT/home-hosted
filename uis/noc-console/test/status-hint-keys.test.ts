import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * The status bar's hint lists exactly the keys the current view handles, plus the shell's own.
 * A source scan pairing each view's `useKeyHints` with the cases its `useKeyHandler` answers.
 */

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')
const APP = fs.readFileSync(path.join(srcDir, 'App.vue'), 'utf8')

/** Every `<view>.vue` that registers a key handler, with its template body. */
function views(): Array<{ file: string, source: string }> {
  const out: Array<{ file: string, source: string }> = []
  for (const entry of fs.readdirSync(path.join(srcDir, 'views'), { withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.vue'))
      continue
    const file = path.join(srcDir, 'views', entry.name)
    out.push({ file: path.relative(srcDir, file), source: fs.readFileSync(file, 'utf8') })
  }
  return out.sort((a, b) => a.file.localeCompare(b.file))
}

/** Keys the shell answers on every route (`/` filter, `a` add server), so a view may list them unhandled. */
const SHELL_KEYS = new Set(['/', 'a'])

/** The `case '<key>':` labels of the handler's `switch`; `Enter` is the shell's own and excluded. */
function handledKeys(source: string): string[] {
  const start = source.indexOf('useKeyHandler(')
  if (start === -1)
    return []
  // The switch that belongs to this handler: everything up to the next top-level `})`.
  const end = source.indexOf('\n})', start)
  const body = source.slice(start, end === -1 ? undefined : end)
  const keys = [...body.matchAll(/case '([^']+)':/g)]
    .map(match => match[1]!)
    .filter(key => key !== 'Enter')
  return [...new Set(keys)]
}

function declaredKeys(source: string): string[] {
  const start = source.indexOf('useKeyHints([')
  if (start === -1)
    return []
  const end = source.indexOf('\n])', start)
  const body = source.slice(start, end === -1 ? undefined : end)
  return [...body.matchAll(/keys: \[([^\]]*)\]/g)]
    .flatMap(match => [...match[1]!.matchAll(/'([^']+)'/g)].map(inner => inner[1]!))
}

describe('the status bar names the shortcuts this page answers', () => {
  it('renders the registered hints rather than a fixed sentence', () => {
    expect(APP, 'the shell must not carry a fixed list of per-page keys').not.toMatch(/<kbd class="kbd">j<\/kbd><kbd class="kbd">k<\/kbd> move/)
    expect(APP, 'the bar reads the registry').toContain('currentKeyHints()')
  })

  it('finds the views that register a handler, so a broken glob cannot pass for free', () => {
    const withHandlers = views().filter(view => view.source.includes('useKeyHandler('))
    // A floor that catches a scan that stopped finding handlers.
    expect(withHandlers.length, 'no view registers a key handler').toBeGreaterThanOrEqual(2)
  })

  it('declares a hint for every key a view handles, and handles every key it declares', () => {
    const problems: string[] = []
    for (const view of views()) {
      const handled = handledKeys(view.source)
      if (handled.length === 0)
        continue
      const declared = declaredKeys(view.source)
      for (const key of handled) {
        if (!declared.includes(key))
          problems.push(`${view.file}: handles '${key}' but the status hint never names it`)
      }
      for (const key of declared) {
        if (!handled.includes(key) && !SHELL_KEYS.has(key))
          problems.push(`${view.file}: the status hint names '${key}', which neither this view nor the shell handles`)
      }
    }
    expect(problems).toEqual([])
  })

  it('gives a view that handles keys a registry entry to render', () => {
    for (const view of views()) {
      if (!view.source.includes('useKeyHandler('))
        continue
      expect(view.source, `${view.file} handles keys without declaring any hints`).toContain('useKeyHints([')
    }
  })

  it('always offers the help key, even where the page has no shortcuts of its own', () => {
    const hintBlock = APP.slice(APP.indexOf('status__hint'))
    expect(hintBlock.slice(0, 2000), 'the bar always names `?`').toContain('<kbd class="kbd">?</kbd> keys')
    expect(hintBlock.slice(0, 2000)).not.toMatch(/v-if="keyHints\.length > 0"><kbd class="kbd">\?<\/kbd>/)
  })
})
