#!/usr/bin/env node
/** Type-checks every UI under `uis/` — each one carries its own tsconfig. */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..', import.meta.url))
const uisDir = path.join(root, 'uis')

const uis = fs.readdirSync(uisDir, { withFileTypes: true })
  .filter(entry => entry.isDirectory() && fs.existsSync(path.join(uisDir, entry.name, 'tsconfig.json')))
  .map(entry => entry.name)
  .sort()

if (uis.length === 0) {
  console.error(`[uis] no UI with a tsconfig.json under ${uisDir}`)
  process.exit(1)
}

for (const name of uis) {
  process.stdout.write(`[uis] vue-tsc ${name}\n`)
  // `node <entry>`: Windows cannot start a `.cmd` shim without a shell.
  execFileSync(process.execPath, [path.join(root, 'node_modules', 'vue-tsc', 'bin', 'vue-tsc.js'), '--noEmit', '-p', path.join('uis', name, 'tsconfig.json')], {
    cwd: root,
    stdio: 'inherit',
  })
}
