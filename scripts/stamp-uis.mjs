#!/usr/bin/env node
/**
 * Pre-commit check: each UI whose shipped files this commit changes must have raised its `ui.json`
 * version. It never picks or writes one (`build-uis.mjs` stamps `tag`/`unix` into `dist/`).
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

function git(...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8' })
}

const staged = git('diff', '--cached', '--name-only', '--diff-filter=ACMRD')
  .split('\n')
  .filter(line => line.trim().length > 0)

// Everything under a UI is a build input except `test/` and its own `README.md`. Deletions count
// too (the `D` in `--diff-filter` above).
const NOT_SHIPPED = [/^test\//, /^README\.md$/]
const uisDir = path.join(root, 'uis')
const touched = new Set()
for (const file of staged) {
  const match = /^uis\/([^/]+)\/(.+)$/.exec(file)
  if (match === null)
    continue
  const [, name, relative] = match
  if (NOT_SHIPPED.some(pattern => pattern.test(relative)))
    continue
  // `uis/shared` is not a UI: it ships inside every one of them.
  for (const ui of name === 'shared' ? fs.readdirSync(uisDir) : [name])
    touched.add(ui)
}

if (touched.size === 0)
  process.exit(0)

const problems = []
for (const name of [...touched].sort()) {
  const metaPath = path.join(root, 'uis', name, 'public', 'ui.json')
  if (!fs.existsSync(metaPath))
    continue

  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'))
  let committed = null
  try {
    committed = JSON.parse(git('show', `HEAD:uis/${name}/public/ui.json`)).version
  }
  catch {
    // A UI this commit adds has nothing to compare against.
  }

  if (committed === meta.version) {
    problems.push(`uis/${name}/public/ui.json is still ${meta.version}, but this commit changes what that UI ships`)
    continue
  }

  process.stdout.write(`[uis] ${name}: ${committed ?? '(new)'} -> ${meta.version}\n`)
}

if (problems.length > 0) {
  for (const problem of problems)
    process.stderr.write(`[uis] ${problem}\n`)
  process.stderr.write('[uis] raise the version first — patch for a fix, minor for a feature, major only for a rewrite or a restyle\n')
  process.exit(1)
}
