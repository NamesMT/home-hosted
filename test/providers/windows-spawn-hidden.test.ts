/**
 * Read from source: the defect is an option beside a spawn, which a mocked execFile never sees
 * and whose console window no test can observe.
 */
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const WINDOWS_PROGRAMS = [
  'powershell.exe',
  'powershell',
  'wmic',
  'taskkill',
  'netstat',
  'cmd.exe',
  'reg.exe',
  'schtasks.exe',
  'where.exe',
  'wscript.exe',
  'cscript.exe',
  'icacls',
] as const

/** Discovered rather than listed, so a new source file cannot escape the guard. */
function sources(): string[] {
  const root = fileURLToPath(new URL('../../src', import.meta.url))
  const found: string[] = []
  for (const entry of readdirSync(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !entry.name.endsWith('.ts'))
      continue
    const relative = path.relative(path.join(root, '..'), path.join(entry.parentPath, entry.name))
    found.push(relative.split(path.sep).join('/'))
  }
  return found.sort()
}

const read = (relative: string): string => readFileSync(fileURLToPath(new URL(`../../${relative}`, import.meta.url)), 'utf8')

/** Delimited by matching parens: a fixed character window reached the next call's windowsHide. */
function callAround(source: string, at: number): string {
  // Back up to this call's own paren, not lastIndexOf('('): the argument array contains parens too.
  const identifier = /(exec[A-Za-z]*|spawn[A-Za-z]*)\(/g
  let callStart = -1
  for (const match of source.matchAll(identifier)) {
    if ((match.index ?? 0) > at)
      break
    callStart = match.index ?? -1
  }
  if (callStart === -1)
    return ''
  const open = source.indexOf('(', callStart)
  if (open === -1)
    return ''
  let depth = 0
  let quote: string | null = null
  for (let index = open; index < source.length; index += 1) {
    const char = source[index]
    if (quote !== null) {
      if (char === '\\') {
        index += 1
        continue
      }
      if (char === quote)
        quote = null
      continue
    }
    if (char === '\'' || char === '"' || char === '`') {
      quote = char
      continue
    }
    if (char === '(') {
      depth += 1
    }
    else if (char === ')') {
      depth -= 1
      if (depth === 0)
        return source.slice(open, index + 1)
    }
  }
  return source.slice(open)
}

describe('every Windows helper process is launched hidden', () => {
  it('passes windowsHide wherever a Windows program is started', () => {
    const offenders: string[] = []
    let seen = 0
    for (const relative of sources()) {
      const source = read(relative)
      for (const program of WINDOWS_PROGRAMS) {
        // `'name'` as a call argument: a mention in a comment or a type does not count.
        const pattern = new RegExp(`[\\s(]'${program.replace(/\./g, '\\.')}'`, 'g')
        for (const match of source.matchAll(pattern)) {
          seen += 1
          const call = callAround(source, match.index ?? 0)
          if (!call.includes('windowsHide'))
            offenders.push(`${relative}: ${program} at offset ${match.index}`)
        }
      }
    }
    expect(seen, 'the Windows spawns must have been parsed').toBeGreaterThanOrEqual(4)
    expect(offenders).toEqual([])
  })

  it('keeps the periodic process scan hidden, which is the one a person watches', () => {
    const proc = read('src/providers/proc.ts')
    const start = proc.indexOf('execFileAsync(\'powershell.exe\'')
    expect(start, 'the Windows process scan must still be there').toBeGreaterThan(-1)
    expect(callAround(proc, start)).toContain('windowsHide: true')
    const fallback = proc.indexOf('execFileAsync(\'wmic\'')
    expect(fallback).toBeGreaterThan(-1)
    expect(callAround(proc, fallback)).toContain('windowsHide: true')
  })
})
