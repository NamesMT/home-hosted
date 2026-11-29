import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { decodeStateFile, readStateFile } from '#src/helpers/config-text'

/** Windows editors prepend a BOM (or write UTF-16LE), which `JSON.parse` refuses. */

const root = fileURLToPath(new URL('../..', import.meta.url))
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-config-text-'))
  dirs.push(dir)
  return dir
}

const BODY = '{\n  "servers": []\n}'
const UTF8_BOM = [0xEF, 0xBB, 0xBF]
const UTF16LE_BOM = [0xFF, 0xFE]
const UTF16BE_BOM = [0xFE, 0xFF]

/** UTF-16BE has no Node decoder, so the fixture is written by swapping an LE buffer. */
function utf16be(text: string): Buffer {
  const bytes = Buffer.from(text, 'utf16le')
  bytes.swap16()
  return bytes
}

describe('decodeStateFile', () => {
  it('reads a plain UTF-8 file unchanged', () => {
    expect(decodeStateFile(Buffer.from(BODY, 'utf8'))).toBe(BODY)
  })

  it('strips a UTF-8 byte-order mark', () => {
    const bytes = Buffer.concat([Buffer.from(UTF8_BOM), Buffer.from(BODY, 'utf8')])
    expect(decodeStateFile(bytes)).toBe(BODY)
    expect(JSON.parse(decodeStateFile(bytes))).toEqual({ servers: [] })
  })

  it('decodes UTF-16LE, which `>` and Out-File write on Windows', () => {
    const bytes = Buffer.concat([Buffer.from(UTF16LE_BOM), Buffer.from(BODY, 'utf16le')])
    expect(decodeStateFile(bytes)).toBe(BODY)
  })

  it('decodes UTF-16BE', () => {
    const bytes = Buffer.concat([Buffer.from(UTF16BE_BOM), utf16be(BODY)])
    expect(decodeStateFile(bytes)).toBe(BODY)
  })

  it('leaves a mark inside the content alone, so a real U+FEFF is not silently eaten', () => {
    // Only a mark in the first position is a BOM; a value starting with U+FEFF is content.
    const body = '{"label":"a"}'
    const withInner = body.replace('a', '\uFEFFa')
    expect(decodeStateFile(Buffer.from(withInner, 'utf8'))).toBe(withInner)
  })

  it('still fails on content that is not JSON, so the mark is not a blanket rescue', () => {
    const bytes = Buffer.concat([Buffer.from(UTF8_BOM), Buffer.from('{ not json', 'utf8')])
    expect(() => JSON.parse(decodeStateFile(bytes))).toThrow()
  })

  it('keeps CRLF line endings intact, so a Windows-saved file is byte-faithful apart from the mark', () => {
    const crlf = '{\r\n  "servers": []\r\n}\r\n'
    const bytes = Buffer.concat([Buffer.from(UTF8_BOM), Buffer.from(crlf, 'utf8')])
    expect(decodeStateFile(bytes)).toBe(crlf)
  })
})

describe('readStateFile', () => {
  it('reads a BOM-prefixed file from disk', () => {
    const file = path.join(scratch(), 'servers.config.json')
    fs.writeFileSync(file, Buffer.concat([Buffer.from(UTF8_BOM), Buffer.from(BODY, 'utf8')]))
    expect(JSON.parse(readStateFile(file))).toEqual({ servers: [] })
  })

  it('still throws ENOENT for a missing file, which callers branch on', () => {
    expect(() => readStateFile(path.join(scratch(), 'absent.json'))).toThrow(/ENOENT/)
  })
})

/** A list of hand-editable files, not a blanket `readFileSync` ban: files this package writes cannot carry a BOM. */
describe('a hand-edited file goes through readStateFile', () => {
  const HAND_EDITABLE: Array<{ file: string, why: string }> = [
    { file: 'src/services/ui.ts', why: 'ui.json is written by a UI author (docs/UI_CREATION.md)' },
    { file: 'src/index.ts', why: '--print-config reads settings.json and servers.config.json' },
    { file: 'src/config/settings.ts', why: 'settings.json is hand-edited' },
    { file: 'src/config/store.ts', why: 'servers.config.json is hand-edited' },
    { file: 'src/config/workspaces.ts', why: 'workspaces.json is hand-edited' },
    { file: 'src/config/secrets.ts', why: '.control-secrets.json is hand-editable by hand' },
    { file: 'src/helpers/env-file.ts', why: 'an entry\'s envFile is written by a person, not by this panel' },
  ]

  /** Anchored on the read, not an enclosing `JSON.parse`: the value is often handed to a schema first. */
  function utf8ReadsOf(source: string): string[] {
    // `[^)]*?` cannot cross a nested call like `path.join(...)`, so scan for balanced parens instead.
    const out: Array<{ target: string, at: number }> = []
    for (const start of source.matchAll(/readFileSync\(/g)) {
      const open = start.index! + start[0].length - 1
      let depth = 0
      let close = open
      for (; close < source.length; close++) {
        if (source[close] === '(')
          depth += 1
        else if (source[close] === ')' && --depth === 0)
          break
      }
      const call = source.slice(open + 1, close)
      // Split at the argument's own top-level comma: `path.join(dir, 'ui.json')` holds one.
      const target = firstArgument(call)
      const chained = /\.toString\(\s*'utf-?8'\s*\)/.test(source.slice(close, close + 20))
      if (!isUtf8Decoded(call, chained))
        continue
      out.push({ target, at: open + 1 })
    }
    return out
      // The `.schema.json` re-read before regenerating it is this package's own output, never hand-edited.
      .filter(read => !inWriteSchema(source, read.at))
      .filter(read => !/package\.json/.test(read.target))
      .map(read => read.target)
  }

  function firstArgument(call: string): string {
    let depth = 0
    for (let index = 0; index < call.length; index++) {
      const character = call[index]
      if (character === '(' || character === '[' || character === '{')
        depth += 1
      else if (character === ')' || character === ']' || character === '}')
        depth -= 1
      else if (character === ',' && depth === 0)
        return call.slice(0, index).trim()
    }
    return call.trim()
  }

  function isUtf8Decoded(call: string, chained: boolean): boolean {
    if (/,\s*'utf-?8'\s*$/.test(call))
      return true
    if (/,\s*\{[\s\S]*\bencoding\s*:\s*'utf-?8'[\s\S]*\}\s*$/.test(call))
      return true
    return chained
  }

  function inWriteSchema(source: string, at: number): boolean {
    const start = Math.max(source.lastIndexOf('writeSchema(', at), source.lastIndexOf('writeJsonSchema(', at))
    if (start < 0)
      return false
    const end = source.indexOf('\n  }', start)
    return end < 0 || at < end
  }

  it('finds every file it claims to check', () => {
    for (const { file } of HAND_EDITABLE)
      expect(fs.existsSync(path.join(root, file)), `${file} must exist`).toBe(true)
  })

  it('never parses one from a raw `utf8` read', () => {
    const offenders = HAND_EDITABLE
      .flatMap(({ file, why }) => utf8ReadsOf(fs.readFileSync(path.join(root, file), 'utf8')).map(read => `${file} (${read}) — ${why}`))
    expect(offenders, 'a `utf8` read has already destroyed the bytes that tell UTF-16 from UTF-8').toEqual([])
  })

  it('still reaches every spelling of the read it forbids', () => {
    const shapes = [
      'const a = fs.readFileSync(file, \'utf8\')',
      'const a = fs.readFileSync(file, \'utf-8\')',
      'const a = fs.readFileSync(file, { encoding: \'utf8\' })',
      'const a = fs.readFileSync(path.join(dir, \'ui.json\')).toString(\'utf8\')',
    ]
    for (const source of shapes)
      expect(utf8ReadsOf(source), `the scan must see ${source}`).toHaveLength(1)

    expect(utf8ReadsOf('const a = readStateFile(file)')).toEqual([])
    expect(utf8ReadsOf('const a = fs.readFileSync(file)')).toEqual([])
  })
})
