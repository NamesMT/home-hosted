import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { needsAttention } from '#src/shared/server-attention'
import { stripComments } from '../helpers/strip-comments'

const root = fileURLToPath(new URL('../..', import.meta.url))

describe('needsAttention', () => {
  it('counts every status that means the entry is down for a reason nobody chose', () => {
    expect(needsAttention({ status: 'crashed' })).toBe(true)
    expect(needsAttention({ status: 'conflict' })).toBe(true)
  })

  it('counts an entry the panel gave up on, which is `stopped` with a reason', () => {
    expect(needsAttention({ status: 'stopped', stoppedByPanel: true })).toBe(true)
  })

  it('counts a running entry failing its own health check', () => {
    expect(needsAttention({ status: 'running', health: 'unhealthy' })).toBe(true)
  })

  it('does not count an operator’s stop, however unhealthy it last was', () => {
    // `health` keeps its last value through a stop, so a stopped entry must not hold the panel degraded.
    expect(needsAttention({ status: 'stopped', health: 'unhealthy' })).toBe(false)
    expect(needsAttention({ status: 'stopped', health: 'healthy' })).toBe(false)
  })

  it('does not count the ordinary states', () => {
    for (const status of ['stopped', 'starting', 'running', 'stopping', 'backoff'] as const)
      expect(needsAttention({ status, health: 'healthy' }), status).toBe(false)
    expect(needsAttention({ status: 'running', health: 'unknown' })).toBe(false)
    expect(needsAttention({ status: 'running', health: 'disabled' })).toBe(false)
  })

  it('treats an absent stoppedByPanel as false', () => {
    expect(needsAttention({ status: 'stopped' })).toBe(false)
  })
})

/**
 * A unit test cannot see a new call site re-deriving the rule, so this scans for the construct:
 * a `filter` that tests both a down status and `unhealthy`.
 */
describe('the attention rule lives in one place', () => {
  function sources(dir: string, found: string[] = []): string[] {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist')
          continue
        sources(full, found)
      }
      else if (/\.(?:ts|vue)$/.test(entry.name)) {
        found.push(full)
      }
    }
    return found
  }

  /** Every `filter(…)` argument in `source`, parenthesis-balanced, whitespace kept. */
  function filterPredicates(source: string): string[] {
    const found: string[] = []
    for (const match of source.matchAll(/\bfilter\s*\(/g)) {
      const from = match.index + match[0].length
      let depth = 1
      let index = from
      for (; index < source.length && depth > 0; index += 1) {
        const char = source[index]!
        if (char === '(' || char === '[' || char === '{')
          depth += 1
        else if (char === ')' || char === ']' || char === '}')
          depth -= 1
      }
      found.push(source.slice(from, index - 1))
    }
    return found
  }

  it('is not spelled out again by a caller', () => {
    const files = [
      ...sources(path.join(root, 'src')),
      ...sources(path.join(root, 'uis', 'stock', 'src')),
      ...sources(path.join(root, 'uis', 'noc-console', 'src')),
      ...sources(path.join(root, 'uis', 'shared')),
    ]
    const offenders: string[] = []
    for (const file of files) {
      const rel = path.relative(root, file).replaceAll('\\', '/')
      if (rel === 'src/shared/server-attention.ts')
        continue
      const body = stripComments(fs.readFileSync(file, 'utf8'), path.basename(file))
      for (const predicate of filterPredicates(body)) {
        const namesDown = /\bstatus\s*===\s*'(?:crashed|conflict)'/.test(predicate)
        const namesUnhealthy = /\bhealth\s*===\s*'unhealthy'/.test(predicate)
        if (namesDown && namesUnhealthy) {
          offenders.push(`${rel}: filter(…) decides both a down status and health`)
          break
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('is what `/healthz` and both UIs actually call', () => {
    const read = (rel: string): string => fs.readFileSync(path.join(root, rel), 'utf8')
    expect(read('src/api/health.ts')).toContain('needsAttention')
    for (const rel of [
      'uis/stock/src/views/OverviewView.vue',
      'uis/stock/src/views/GlobalOverviewView.vue',
      'uis/stock/src/views/ServersView.vue',
      'uis/noc-console/src/views/GlobalOverviewView.vue',
    ])
      expect(read(rel), rel).toContain('needsAttention')
  })

  it('reads the sources it claims to', () => {
    expect(fs.existsSync(path.join(root, 'src', 'api', 'health.ts'))).toBe(true)
    const planted = `servers.filter(server =>\n  server.status === 'crashed' || server.health === 'unhealthy')`
    const [predicate] = filterPredicates(stripComments(planted))
    expect(predicate).toBeDefined()
    expect(predicate).toContain('\'crashed\'')
    expect(predicate).toContain('\'unhealthy\'')
    const commented = stripComments('// a filter deciding status === \'crashed\' and health === \'unhealthy\' is the bug')
    expect(commented).not.toContain('\'crashed\'')
    expect(commented).not.toContain('\'unhealthy\'')
  })
})
