import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { ERROR_CODES, statusOfCode } from '#src/shared/error-codes'
import { stripComments } from '../helpers/strip-comments'

/**
 * Reads every code literal in the value of a `code:` property — a plain literal, each arm of a ternary,
 * a `??` fallback — and the code argument of `configFailure(error, '<CODE>')`. A code reached only
 * through an identifier is missed, which is safe because the catalogue is a superset.
 */
const root = fileURLToPath(new URL('../..', import.meta.url))

const SOURCE = /\.ts$/
const CODE_SOURCES = [path.join(root, 'src')]

const CODE_KEY = /(?<![.\w$])code:/g
const CONFIG_FAILURE = /(?<![.\w$])configFailure\(\s*[\w$.]+\s*,\s*'([A-Z][A-Z0-9_]*)'/g
const LITERAL = /'([A-Z][A-Z0-9_]*)'/g

/** The source text of the expression starting at `from`: up to a `,`, `}` or `)` at its own depth. */
function expressionAt(source: string, from: number): string {
  let depth = 0
  let at = from
  while (at < source.length) {
    const char = source[at]!
    if (char === '\'' || char === '"' || char === '`') {
      const end = source.indexOf(char, at + 1)
      at = end === -1 ? source.length : end + 1
      continue
    }
    if (char === '(' || char === '[' || char === '{') {
      depth += 1
    }
    else if (char === ')' || char === ']' || char === '}') {
      if (depth === 0)
        break
      depth -= 1
    }
    else if ((char === ',' || char === ';') && depth === 0) {
      break
    }
    at += 1
  }
  return source.slice(from, at)
}

function sourceFiles(dir: string): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !SOURCE.test(entry.name))
      continue
    const file = path.join(entry.parentPath, entry.name)
    // The catalogue declares the codes; it is where they are allowed to appear without being thrown.
    if (file === path.join(root, 'src', 'shared', 'error-codes.ts'))
      continue
    // The engine's DNS-01 channel speaks to Caddy, not to a client; the spec leaves `/_acme` out.
    if (file === path.join(root, 'src', 'services', 'acme-challenge.ts'))
      continue
    files.push(file)
  }
  return files
}

interface CodeSite {
  code: string
  file: string
  line: number
}

function codeSites(): CodeSite[] {
  const sites: CodeSite[] = []
  for (const dir of CODE_SOURCES) {
    for (const file of sourceFiles(dir)) {
      const source = stripComments(fs.readFileSync(file, 'utf8'))
      const add = (code: string, index: number): void => {
        sites.push({ code, file: path.relative(root, file), line: source.slice(0, index).split('\n').length })
      }
      for (const match of source.matchAll(CODE_KEY)) {
        const start = (match.index ?? 0) + match[0].length
        for (const literal of expressionAt(source, start).matchAll(LITERAL))
          add(literal[1]!, start)
      }
      for (const match of source.matchAll(CONFIG_FAILURE))
        add(match[1]!, match.index ?? 0)
    }
  }
  return sites
}

describe('the error-code catalogue', () => {
  const sites = codeSites()

  it('finds the literal codes it claims to check', () => {
    expect(sites.length, 'the scan must see the codes the API throws').toBeGreaterThan(50)
    expect(new Set(sites.map(site => site.code)).size).toBeGreaterThan(40)
    expect(sites.some(site => site.code === 'UNKNOWN_SERVER')).toBe(true)
  })

  it('has every literal code in the catalogue', () => {
    const missing = sites
      .filter(site => !(site.code in ERROR_CODES))
      .map(site => `${site.code} at ${site.file}:${site.line}`)
    expect(missing, 'a code thrown by the API must be catalogued in src/shared/error-codes.ts').toEqual([])
  })

  it('reads the codes a ternary, a fallback or `configFailure` names', () => {
    const codes = new Set(sites.map(site => site.code))
    for (const code of ['FREE_PORT_FAILED', 'INVALID_WORKSPACE', 'WORKSPACE_EXISTS', 'INVALID_INCLUDE', 'INVALID_EXCLUDE', 'TELEGRAM_SEND_FAILED', 'HTTP_EXCEPTION', 'INVALID_SERVER', 'DEPLOY_FAILED'])
      expect(codes.has(code), code).toBe(true)
  })

  it('carries no Node errno as a code', () => {
    const errnos = sites.filter(site => site.code.startsWith('ERR_')).map(site => `${site.code} at ${site.file}:${site.line}`)
    expect(errnos).toEqual([])
  })

  it('declares a usable status and a meaning for every entry', () => {
    for (const [code, spec] of Object.entries(ERROR_CODES)) {
      expect(spec.status, code).toBeGreaterThanOrEqual(400)
      expect(spec.status, code).toBeLessThanOrEqual(599)
      expect(spec.meaning.length, code).toBeGreaterThan(10)
    }
  })

  it('answers a status for a catalogued code and none for an unknown one', () => {
    expect(statusOfCode('UNKNOWN_SERVER')).toBe(404)
    expect(statusOfCode('SERVER_BUSY')).toBe(409)
    expect(statusOfCode('NOT_A_REAL_CODE')).toBeNull()
  })

  /** Deliberately narrow: a general "all codes distinct" check is vacuous, since object keys already are. */
  it('has one code for "no such backup"', () => {
    expect(ERROR_CODES).toHaveProperty('BACKUP_NOT_FOUND')
    expect(ERROR_CODES).not.toHaveProperty('UNKNOWN_BACKUP')
    expect(sites.some(site => site.code === 'BACKUP_NOT_FOUND'), 'the backup routes must use it').toBe(true)
    expect(sites.some(site => site.code === 'UNKNOWN_BACKUP')).toBe(false)
  })

  /** A code named only by a response schema counts: the rule is "appears outside the catalogue", not "is thrown". */
  it('leaves no catalogued code unreachable', () => {
    const root = fileURLToPath(new URL('../..', import.meta.url))
    const sources: string[] = []
    for (const dir of ['src', 'test']) {
      for (const entry of fs.readdirSync(path.join(root, dir), { recursive: true, withFileTypes: true })) {
        if (!entry.isFile() || !entry.name.endsWith('.ts'))
          continue
        const full = path.join(entry.parentPath, entry.name)
        const rel = path.relative(root, full).replaceAll('\\', '/')
        if (rel === 'src/shared/error-codes.ts' || rel === 'test/shared/error-codes.test.ts')
          continue
        sources.push(fs.readFileSync(full, 'utf8'))
      }
    }
    const haystack = sources.join('\n')
    const unreachable = Object.keys(ERROR_CODES).filter(code => !new RegExp(`\\b${code}\\b`).test(haystack))
    expect(unreachable, 'a catalogued code nothing can ever send is a promise the API does not keep').toEqual([])
  })

  it('is listed in docs/API.md', () => {
    const doc = fs.readFileSync(path.join(root, 'docs', 'API.md'), 'utf8')
    const unlisted = Object.keys(ERROR_CODES).filter(code => !doc.includes(code))
    expect(unlisted, 'every catalogued code must appear in docs/API.md').toEqual([])
  })
})

/** `process` is imported for `platform` guards in the repo's other scans; kept explicit here. */
void process
