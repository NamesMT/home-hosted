#!/usr/bin/env node
/**
 * The machine-readable "you must act" notes: the bold sentence that opens each UPGRADING.md paragraph,
 * as plain text by version. npm serves unknown manifest fields, so an older panel's update check reads
 * them from the registry (`src/helpers/update-notice.ts`).
 *
 *   node scripts/upgrade-notes.mjs <version>           # print them
 *   node scripts/upgrade-notes.mjs --write <version>   # store them in package.json#upgradeNotes
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import semver from 'semver'
import { upgradingSections } from './upgrading.mjs'

/** Panels cut a longer note short (`MAX_NOTE_LENGTH` in `src/helpers/update-notice.ts`). */
const MAX_NOTE_LENGTH = 300

const args = process.argv.slice(2)
const write = args[0] === '--write'
const version = (args[write ? 1 : 0] ?? '').trim().replace(/^v/, '')
if (semver.valid(version) !== version) {
  console.error('usage: upgrade-notes.mjs [--write] <version>')
  process.exit(1)
}

/** Advice for going back is not something an upgrade needs. */
const DOWNGRADE = /^Before downgrading\b/

function notesOf(section) {
  const sentences = section.body
    .split(/\n\s*\n/)
    .map(paragraph => /^\*\*(.+?)\*\*/s.exec(paragraph.trim())?.[1])
    .filter(sentence => sentence !== undefined)
    .map(sentence => sentence.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().replace(/[,;:]$/, ''))
  if (sentences.length === 0)
    throw new Error(`UPGRADING.md ## ${section.version} has no paragraph opening with a **bold sentence**, so panels could not show it`)
  const long = sentences.find(sentence => [...sentence].length > MAX_NOTE_LENGTH)
  if (long !== undefined)
    throw new Error(`UPGRADING.md ## ${section.version}: keep the bold sentence within ${MAX_NOTE_LENGTH} characters: "${long}"`)
  return sentences.filter(sentence => !DOWNGRADE.test(sentence))
}

let notes
try {
  notes = Object.fromEntries(upgradingSections(version).map(section => [section.version, notesOf(section)]).filter(([, list]) => list.length > 0))
}
catch (error) {
  console.error(`[release] ${error.message}`)
  process.exit(1)
}

if (!write) {
  process.stdout.write(`${JSON.stringify(notes, null, 2)}\n`)
  process.exit(0)
}

const manifest = path.join(fileURLToPath(new URL('..', import.meta.url)), 'package.json')
const pkg = JSON.parse(fs.readFileSync(manifest, 'utf8'))
pkg.upgradeNotes = notes
fs.writeFileSync(manifest, `${JSON.stringify(pkg, null, 2)}\n`)
console.log(`[release] package.json#upgradeNotes: ${Object.keys(notes).length} version(s)`)
