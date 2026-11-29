#!/usr/bin/env node
/**
 * Builds each UI's catalog JSON from the sheets under its `i18n/sheets/`.
 *
 * The sheets are the source of truth — one row per string, one column per language — sharded by key
 * prefix so each file stays small enough to read whole. The rule is in each UI's `i18n/sheets/README.md`.
 * The JSON is generated and git-ignored; run this after editing a sheet.
 *
 * A plural entry is one row per CLDR category, keyed `<key>[one]`, `<key>[few]`, … and folded back
 * into the message object `@i18n-micro` expects. `spreadsheet-i18n` writes flat strings only, so the
 * fold is here rather than in the library.
 */
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { scanConvert } from 'spreadsheet-i18n'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))

/** The CLDR categories, in the order a generated object lists them. */
const CATEGORIES = ['zero', 'one', 'two', 'few', 'many', 'other']

const PLURAL_KEY = /^(.*)\[(\w+)\]$/

/** Folds `<key>[category]` rows into one message object per key, in every language. */
function foldPlurals(catalog) {
  const folded = {}
  const plurals = new Map()

  for (const [key, value] of Object.entries(catalog)) {
    const match = PLURAL_KEY.exec(key)
    if (match === null) {
      folded[key] = value
      continue
    }
    const [, base, category] = match
    const forms = plurals.get(base) ?? {}
    forms[category] = value
    plurals.set(base, forms)
  }

  for (const [base, forms] of plurals) {
    const present = CATEGORIES.filter(category => forms[category] !== undefined)
    folded[base] = Object.fromEntries(present.map(category => [category, forms[category]]))
  }
  return folded
}

/** Every UI that keeps an `i18n/sheets/` directory, in a stable order. */
function uiNames() {
  const uisDir = path.join(root, 'uis')
  return fs.readdirSync(uisDir)
    .filter(name => fs.existsSync(path.join(uisDir, name, 'i18n', 'sheets')))
    .sort()
}

async function build(ui) {
  const i18nDir = path.join(root, 'uis', ui, 'i18n')
  const sheetsDir = path.join(i18nDir, 'sheets')
  const outDir = path.join(i18nDir, 'generated')

  // Built beside the output and renamed into place file by file, so a test run or the dev server
  // reading the catalogs meanwhile never sees a missing or half-written one.
  const stage = fs.mkdtempSync(path.join(i18nDir, '.generated-'))
  try {
    await scanConvert({
      outDir: stage,
      // Every shard is a CSV, at any depth, and they merge into one file per locale.
      include: /\.csv$/,
      // Flat keys are the catalog's convention, and the plural rows have to keep their exact names.
      keyStyle: 'flat',
      // The default turns a space before `!?:;` into U+00A0; that is the sheets' choice to make.
      replacePunctuationSpace: false,
    }, sheetsDir)

    fs.mkdirSync(outDir, { recursive: true })
    const files = fs.readdirSync(stage).filter(name => name.endsWith('.json')).sort()
    let keys = 0
    for (const file of files) {
      const staged = path.join(stage, file)
      const catalog = foldPlurals(JSON.parse(fs.readFileSync(staged, 'utf8')))
      keys = Math.max(keys, Object.keys(catalog).length)
      fs.writeFileSync(staged, `${JSON.stringify(catalog, null, 2)}\n`)
      fs.renameSync(staged, path.join(outDir, file))
    }
    for (const stale of fs.readdirSync(outDir)) {
      if (!files.includes(stale))
        fs.rmSync(path.join(outDir, stale), { recursive: true, force: true })
    }
    console.log(`[locales] ${ui}: ${files.length} catalogs, ${keys} keys each`)
  }
  finally {
    fs.rmSync(stage, { recursive: true, force: true })
  }
}

const requested = process.argv.slice(2)
const targets = requested.length > 0 ? requested : uiNames()
if (targets.length === 0) {
  console.error('[locales] no UI with an i18n/sheets/ directory was found')
  process.exit(1)
}
for (const ui of targets)
  await build(ui)
