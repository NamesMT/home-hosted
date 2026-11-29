#!/usr/bin/env node
/**
 * `prepare`: set up a checkout (git hooks, i18n catalogs), and never fail a consumer's install.
 *
 * `prepare` also runs for a `file:` or git dependency, where there is no `.git`, no devDependencies
 * and maybe no pnpm. So both steps are conditional and non-fatal: hooks only with a `.git` and the
 * binary, catalogs only where the sheets exist.
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))

/** The tool in this repository's `node_modules/.bin`, which the shell's `PATH` may not have. */
function localBin(tool) {
  const name = process.platform === 'win32' ? `${tool}.cmd` : tool
  const candidate = path.join(root, 'node_modules', '.bin', name)
  return fs.existsSync(candidate) ? candidate : null
}

function run(label, command, args) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit' })
  if (result.error !== undefined || result.status !== 0) {
    // Never fatal: a consumer install must not fail on a contributor-only step.
    const why = result.error !== undefined ? result.error.message : `exited ${result.status}`
    process.stderr.write(`[prepare] skipped ${label} (${why})\n`)
    return false
  }
  return true
}

// 1. Git hooks — only in a checkout, and only when the tool is actually installed.
if (fs.existsSync(path.join(root, '.git'))) {
  const hooks = localBin('simple-git-hooks')
  if (hooks === null)
    process.stderr.write('[prepare] simple-git-hooks is not installed — no git hooks set up\n')
  else
    run('git hooks', hooks, [])
}

// 2. The generated i18n catalogs — only when the sheets they come from are here.
const sheets = path.join(root, 'uis', 'stock', 'i18n', 'sheets')
if (fs.existsSync(sheets))
  run('i18n catalogs', process.execPath, [path.join(root, 'scripts', 'build-locales.mjs')])
