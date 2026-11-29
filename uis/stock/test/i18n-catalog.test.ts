import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseCsvData } from 'spreadsheet-i18n'
import { describe, expect, it } from 'vitest'
import { LOCALES } from '../src/i18n/locales'

/** Reads the CSV sheets, the source of truth, not the generated JSON. */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const sheetsDir = path.join(root, 'i18n', 'sheets')
const generatedDir = path.join(root, 'i18n', 'generated')

type Catalog = Record<string, unknown>

type SheetRow = Record<string, string> & { __sheet: string }

function sheetNames(): string[] {
  return fs.readdirSync(sheetsDir).filter(name => name.endsWith('.csv')).map(name => name.slice(0, -4)).sort()
}

function readSheet(): SheetRow[] {
  const rows: SheetRow[] = []
  for (const name of sheetNames()) {
    const file = path.join(sheetsDir, `${name}.csv`)
    // `parseCsvData` is the library's own reader; `delimiter: undefined` asks it to auto-detect.
    const { data } = parseCsvData({ csvString: fs.readFileSync(file, 'utf8'), delimiter: undefined, logName: `${name}.csv` })
    for (const row of data as Record<string, string>[])
      rows.push({ ...row, __sheet: name })
  }
  return rows
}

/** The sheet a key belongs in, per `i18n/sheets/README.md`. */
const DEEP_PREFIXES = new Set(['settings', 'proxy', 'views'])
function homeSheet(key: string): string {
  const segments = key.split('.')
  return segments[0] !== undefined && DEEP_PREFIXES.has(segments[0]) && segments.length > 1
    ? `${segments[0]}.${segments[1]}`
    : segments[0]!
}

function readGenerated(code: string): Catalog {
  const file = path.join(generatedDir, `${code}.json`)
  if (!fs.existsSync(file))
    throw new Error(`missing ${path.relative(root, file)} — run \`pnpm run build:locales\``)
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Catalog
}

function splitKey(raw: string): { key: string, category: string | null } {
  const match = /^(.*)\[(\w+)\]$/.exec(raw)
  return match === null ? { key: raw, category: null } : { key: match[1]!, category: match[2]! }
}

function readEnglish(): Catalog {
  const catalog: Catalog = {}
  const plurals = new Map<string, Record<string, string>>()
  for (const row of readSheet()) {
    const raw = String(row.KEY ?? '')
    if (raw.length === 0)
      continue
    const { key, category } = splitKey(raw)
    const value = String(row.en ?? '')
    if (category === null) {
      catalog[key] = value
      continue
    }
    const forms = plurals.get(key) ?? {}
    forms[category] = value
    plurals.set(key, forms)
  }
  for (const [key, forms] of plurals)
    catalog[key] = forms
  return catalog
}

describe('the sheets', () => {
  it('defines every key exactly once across all sheets', () => {
    // The library merges sheets in glob order, so a repeated key silently lets the last file win.
    const seen = new Map<string, string[]>()
    for (const row of readSheet()) {
      const raw = String(row.KEY ?? '')
      if (raw.length === 0)
        continue
      seen.set(raw, [...(seen.get(raw) ?? []), row.__sheet])
    }
    const duplicates = [...seen]
      .filter(([, sheets]) => sheets.length > 1)
      .map(([key, sheets]) => `${key} in ${sheets.join(', ')}`)
    expect(duplicates).toEqual([])
  })

  it('fills every cell the language actually has a form for', () => {
    // CLDR plural categories per locale: a key ending `[few]` needs no cell in a language without `few`.
    const PLURAL_CATEGORIES: Record<string, readonly string[]> = {
      'en': ['one', 'other'],
      'vi': ['other'],
      'zh-CN': ['other'],
      'ja': ['other'],
      'es': ['one', 'many', 'other'],
      'ko': ['other'],
      'ru': ['one', 'few', 'many', 'other'],
      'fr': ['one', 'many', 'other'],
      'de': ['one', 'other'],
    }
    const codes = LOCALES.map(locale => locale.code)
    expect(codes.length, 'the locale list must be read, not guessed').toBe(9)

    const missing: string[] = []
    for (const row of readSheet()) {
      const raw = String(row.KEY ?? '')
      if (raw.length === 0)
        continue
      const category = /\[(\w+)\]$/.exec(raw)?.[1]
      for (const code of codes) {
        const needs = category === undefined || (PLURAL_CATEGORIES[code] ?? ['other']).includes(category)
        if (needs && String(row[code] ?? '').trim().length === 0)
          missing.push(`${row.__sheet}.csv: ${raw} has no "${code}"`)
      }
    }
    expect(missing, 'an empty cell silently falls back to English').toEqual([])
  })

  it('keeps every key in the sheet its own prefix names', () => {
    const offenders: string[] = []
    for (const row of readSheet()) {
      const key = String(row.KEY ?? '').split('[')[0]!
      if (key.length === 0)
        continue
      const home = homeSheet(key)
      if (row.__sheet !== home)
        offenders.push(`${key} is in ${row.__sheet}.csv, belongs in ${home}.csv`)
    }
    expect(offenders).toEqual([])
  })

  /** Measured by characters, not pixels: the 266 px input fits about 38 average characters. */
  it('keeps the command-palette placeholder short enough to fit its input', () => {
    const row = readSheet().find(entry => entry.KEY === 'palette.placeholder')
    expect(row, 'palette.placeholder must exist, or this scan proves nothing').toBeTruthy()

    const LIMIT = 42
    const codes = new Set(LOCALES.map(locale => locale.code))
    const tooLong: string[] = []
    let checked = 0
    for (const [locale, text] of Object.entries(row!)) {
      // `LOCALES` holds `{ code, iso, name }`, not codes; the `checked` count below guards against matching none.
      if (!codes.has(locale) || typeof text !== 'string')
        continue
      checked += 1
      if (text.length > LIMIT)
        tooLong.push(`${locale} (${text.length} chars): "${text}"`)
    }
    expect(checked, 'the scan must have compared every locale column').toBe(codes.size)
    expect(tooLong, `a palette placeholder over ${LIMIT} characters is cut off in the search box`).toEqual([])
  })

  it('keeps every sheet small enough to read whole', () => {
    // Keeps each sheet small enough to read in one go.
    const BUDGET_KB = 32
    const offenders: string[] = []
    for (const name of sheetNames()) {
      const kb = fs.statSync(path.join(sheetsDir, `${name}.csv`)).size / 1024
      if (kb > BUDGET_KB)
        offenders.push(`${name}.csv is ${kb.toFixed(0)} KB (budget ${BUDGET_KB} KB) — shard it further`)
    }
    expect(offenders).toEqual([])
  })

  it('names in the README every language it offers, without counting them', () => {
    const readme = fs.readFileSync(path.join(root, '..', '..', 'README.md'), 'utf8')
    // The README names languages in English from the base ISO tag; `name` is the endonym.
    const englishName = (iso: string): string =>
      new Intl.DisplayNames(['en'], { type: 'language' }).of(iso.split('-')[0]!) ?? iso
    const missing = LOCALES.filter(locale => !readme.includes(englishName(locale.iso))).map(locale => locale.code)
    expect(missing, 'a supported language the README never mentions').toEqual([])
    expect(readme, 'a hardcoded language count drifts; the list says it better').not.toMatch(/\b(?:nine|eight|ten) (?:languages|locales)\b/i)
  })

  it('gives every sheet a column for every supported locale', () => {
    const offenders: string[] = []
    for (const name of sheetNames()) {
      const rows = readSheet().filter(row => row.__sheet === name)
      const header = Object.keys(rows[0] ?? {})
      const absent = LOCALES.filter(locale => !header.includes(locale.code)).map(locale => locale.code)
      if (absent.length > 0)
        offenders.push(`${name}.csv: ${absent.join(', ')}`)
    }
    expect(offenders).toEqual([])
  })

  it('keeps every row at exactly one column per locale', () => {
    const width = 1 + LOCALES.length
    const offenders: string[] = []
    for (const name of sheetNames()) {
      const file = path.join(sheetsDir, `${name}.csv`)
      const { data } = parseCsvData({ csvString: fs.readFileSync(file, 'utf8'), delimiter: undefined, logName: `${name}.csv` })
      for (const row of data as Record<string, string>[]) {
        const key = String(row.KEY ?? '')
        const cells = Object.values(row).filter(value => value !== undefined).length
        if (cells !== width)
          offenders.push(`${name}.csv: ${key} has ${cells} cells, expected ${width}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('never puts a comma-separated list in the KEY column', () => {
    // `parseCsvData` treats extra columns as fields, so a stray comma in a key silently becomes
    // an unnamed column rather than an error.
    const offenders = readSheet()
      .map(row => String(row.KEY ?? ''))
      .filter(key => key.includes(','))
    expect(offenders).toEqual([])
  })

  it('balances the placeholders in every cell', () => {
    // Checked per cell rather than per key, so the locale that broke it is named.
    const offenders: string[] = []
    for (const row of readSheet()) {
      for (const locale of LOCALES) {
        const value = String(row[locale.code] ?? '')
        if (value.length === 0)
          continue
        const opens = (value.match(/\{/g) ?? []).length
        const closes = (value.match(/\}/g) ?? []).length
        if (opens !== closes)
          offenders.push(`${row.KEY} [${locale.code}]: ${value}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('keeps each translation’s placeholders the same as the English', () => {
    const rows = readSheet()
    const englishOf = new Map<string, string>()
    for (const row of rows)
      englishOf.set(String(row.KEY ?? ''), String(row.en ?? ''))

    const offenders: string[] = []
    for (const row of rows) {
      const raw = String(row.KEY ?? '')
      const { key, category } = splitKey(raw)
      // A category English does not fill is compared against `other`, which is the form its
      // readers and ours both fall back to for that category.
      const english = englishOf.get(raw) || (category === null ? '' : englishOf.get(`${key}[other]`) ?? '')
      const en = new Set(english.match(/\{(\w+)\}/g) ?? [])
      for (const locale of LOCALES) {
        if (locale.code === 'en')
          continue
        // An empty cell is a category this language does not have, not a translation that
        // dropped a placeholder — the emptiness check owns that case.
        if (String(row[locale.code] ?? '').length === 0)
          continue
        const found = new Set(String(row[locale.code] ?? '').match(/\{(\w+)\}/g) ?? [])
        const missing = [...en].filter(name => !found.has(name))
        const extra = [...found].filter(name => !en.has(name))
        if (missing.length > 0 || extra.length > 0)
          offenders.push(`${raw} [${locale.code}]: missing ${missing.join(',') || '—'} / extra ${extra.join(',') || '—'}`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('does not spell out a unit beside a count that a duration formatter already renders', () => {
    const spelledOut = /\{\w+\}\s*(?:days?|hours?|minutes?|seconds?|weeks?)\b/i
    const countOfDays = new Set([
      'settings.tls.days',
      'proxy.engine.expiresSoon',
      'proxy.certificate.daysLeft',
      // A retry delay the proxy itself reports in whole minutes.
      'proxy.retry.inMinutes[one]',
      'proxy.retry.inMinutes[other]',
      'proxy.retry.inHours[one]',
      'proxy.retry.inHours[other]',
    ])

    const offenders: string[] = []
    for (const row of readSheet()) {
      const key = String(row.KEY ?? '')
      const english = String(row.en ?? '')
      if (!spelledOut.test(english) || countOfDays.has(key))
        continue
      offenders.push(`${key} [${row.__sheet}]: ${english}`)
    }
    expect(offenders).toEqual([])
  })

  it('fills every message, or provides the `other` its runtime falls back to', () => {
    // A blank plural cell is safe only when `other` is filled; a blank non-plural cell renders nothing.
    const rows = readSheet()
    const others = new Set<string>()
    for (const row of rows) {
      const { key, category } = splitKey(String(row.KEY ?? ''))
      if (category === 'other' && String(row.en ?? '').trim().length > 0)
        others.add(key)
    }

    const offenders: string[] = []
    for (const row of rows) {
      const { key, category } = splitKey(String(row.KEY ?? ''))
      for (const locale of LOCALES) {
        if (String(row[locale.code] ?? '').trim().length > 0)
          continue
        if (category === null)
          offenders.push(`${row.KEY} [${locale.code}] renders nothing`)
        else if (!String(row[`${key}[other]` as never] ?? '').length && !others.has(key))
          offenders.push(`${row.KEY} [${locale.code}] and no \`other\` to fall back to`)
      }
    }
    expect(offenders).toEqual([])
  })
})

describe('keys the code names statically', () => {
  it('resolves every titleKey the router declares', () => {
    const router = fs.readFileSync(path.join(root, 'src', 'router.ts'), 'utf8')
    const keys = [...router.matchAll(/titleKey: '([^']+)'/g)].map(match => match[1]!)
    // Anti-vacuity: a regex that matched none would pass the assertion below.
    expect(keys.length).toBeGreaterThan(4)
    expect(keys.filter(key => !englishKeys().has(key))).toEqual([])
  })

  it('resolves every label key the status tables name', () => {
    const status = fs.readFileSync(path.join(root, 'src', 'lib', 'status.ts'), 'utf8')
    const keys = [...status.matchAll(/labelKey: '([^']+)'/g)].map(match => match[1]!)
    expect(keys.length).toBeGreaterThan(5)
    expect(keys.filter(key => !englishKeys().has(key))).toEqual([])
  })

  it('resolves every section key the command palette names', () => {
    const palette = fs.readFileSync(path.join(root, 'src', 'components', 'shell', 'CommandPalette.vue'), 'utf8')
    // The two tables are arrays of `['id', 'catalog.key']` pairs.
    const keys = [...palette.matchAll(/\[\s*'[a-z]+',\s*'([^']+)'\s*\]/g)].map(match => match[1]!)
    // Anti-vacuity: a regex that matched nothing would make the assertion below pass for free.
    expect(keys.length).toBeGreaterThan(8)
    expect(keys.filter(key => !englishKeys().has(key))).toEqual([])
  })
})

describe('locale coverage', () => {
  it('has an endonym and an ISO tag for every supported locale', () => {
    for (const locale of LOCALES) {
      expect(locale.name.trim().length, `${locale.code} has no name`).toBeGreaterThan(0)
      // The ISO tag is handed to `Intl`, which rejects a malformed one with a RangeError.
      expect(() => new Intl.DateTimeFormat(locale.iso), `${locale.code} has an invalid iso tag`).not.toThrow()
    }
  })

  it('uses unique locale codes', () => {
    const codes = LOCALES.map(locale => locale.code)
    expect(new Set(codes).size).toBe(codes.length)
  })

  it('generated a catalog for every locale that is not the default', () => {
    // The generated directory is git-ignored and built by `pnpm install`.
    const missing = LOCALES
      .filter(locale => locale.code !== 'en')
      .filter(locale => !fs.existsSync(path.join(generatedDir, `${locale.code}.json`)))
      .map(locale => locale.code)
    expect(missing, 'run `pnpm run build:locales` to generate these').toEqual([])
  })

  it('matches the sheet it was generated from', () => {
    for (const locale of LOCALES) {
      const generated = readGenerated(locale.code)
      const expected: Catalog = {}
      const plurals = new Map<string, Record<string, string>>()
      for (const row of readSheet()) {
        const raw = String(row.KEY ?? '')
        if (raw.length === 0)
          continue
        const { key, category } = splitKey(raw)
        const value = String(row[locale.code] ?? '')
        if (category === null) {
          expected[key] = value
          continue
        }
        if (value.length === 0)
          continue
        const forms = plurals.get(key) ?? {}
        forms[category] = value
        plurals.set(key, forms)
      }
      for (const [key, forms] of plurals)
        expected[key] = forms
      expect(generated, `${locale.code} is stale — run \`pnpm run build:locales\``).toEqual(expected)
    }
  })
})

function englishKeys(catalogs = readEnglish()): Map<string, unknown> {
  const out = new Map<string, unknown>()
  for (const [key, value] of Object.entries(catalogs))
    out.set(key, value)
  return out
}

/** Bare numbers are excluded on purpose: translations reword counts ("1 行に 1 つ" for "one per line"). */
describe('a translation does not keep a path the English dropped', () => {
  function pathsIn(text: string): Set<string> {
    const out = new Set<string>()
    for (const match of text.matchAll(/(?:[A-Za-z]:\\|%[A-Za-z]+%|\/mnt\/)[^\s,.;:!?)\]]*/g))
      out.add(match[0].toLowerCase())
    return out
  }

  it('no cell names a path the English cell dropped', () => {
    const offenders: string[] = []
    for (const row of readSheet()) {
      const english = row.en ?? ''
      if (english.length === 0)
        continue
      const allowed = pathsIn(english)
      for (const [locale, cell] of Object.entries(row)) {
        if (locale === 'en' || locale === 'KEY' || locale === '__sheet' || !cell)
          continue
        for (const path of pathsIn(cell)) {
          if (!allowed.has(path))
            offenders.push(`${row.KEY} [${locale}]: keeps "${path}", which the English dropped`)
        }
      }
    }
    expect(offenders, 'a translation still names a path the English dropped').toEqual([])
  })
})

/** `t()` stringifies a plural key's object into `[object Object]`. */
describe('plural keys go through tc()', () => {
  it('never passes a plural key to t()', () => {
    const pluralKeys = new Set(
      readSheet()
        .map(row => String(row.KEY ?? ''))
        .filter(key => /\[\w+\]$/.test(key))
        .map(key => key.replace(/\[[^\]]+\]$/, '')),
    )
    expect(pluralKeys.size, 'the sheets should hold plural keys').toBeGreaterThan(0)

    const sourcesDir = path.join(root, 'src')
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        if (!/\.(?:ts|vue)$/.test(entry.name))
          continue
        const text = fs.readFileSync(full, 'utf8')
        for (const match of text.matchAll(/\bt\(\s*'([^']+)'/g)) {
          if (pluralKeys.has(match[1]!))
            offenders.push(`${path.relative(root, full)}: t('${match[1]}')`)
        }
      }
    }
    walk(sourcesDir)

    expect(offenders, 'a plural key rendered with t() prints [object Object]').toEqual([])
  })
})
