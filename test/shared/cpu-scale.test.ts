import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cpuBand, cpuCapacity } from '#src/shared/cpu-scale'
import { stripComments } from '../helpers/strip-comments'
import { uiNames } from '../support/uis'

/** `cpuPercent` sums cores, so the ceiling and every band are `cpus × 100`, never `100`. */
const root = fileURLToPath(new URL('../..', import.meta.url))

describe('the cpu scale', () => {
  it('is the whole machine, so four busy cores are not the top of the chart', () => {
    expect(cpuCapacity(24)).toBe(2400)
    expect(cpuCapacity(1)).toBe(100)
  })

  it('never shrinks below one core, however the core count reads', () => {
    expect(cpuCapacity(0)).toBe(100)
    expect(cpuCapacity(null)).toBe(100)
    expect(cpuCapacity(undefined)).toBe(100)
  })

  it('bands a value as a share of that capacity', () => {
    expect(cpuBand(400, 24)).toBe('ok')
    expect(cpuBand(1000, 24)).toBe('warn')
    expect(cpuBand(2000, 24)).toBe('danger')
    expect(cpuBand(40, 1)).toBe('warn')
    expect(cpuBand(80, 1)).toBe('danger')
    expect(cpuBand(39, 1)).toBe('ok')
    expect(cpuBand(2400, 24)).toBe('danger')
  })

  it('reports an absent reading as unknown, never as a healthy zero', () => {
    expect(cpuBand(null, 24)).toBe('unknown')
    expect(cpuBand(Number.NaN, 24)).toBe('unknown')
  })
})

describe('the UIs read the cpu scale from one module', () => {
  const sources = (): Array<{ rel: string, text: string }> => {
    const found: Array<{ rel: string, text: string }> = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist')
            continue
          walk(full)
        }
        else if (/\.(?:ts|vue)$/.test(entry.name)) {
          found.push({
            rel: path.relative(root, full).replaceAll('\\', '/'),
            // Only code is read; the stripper tracks strings, since a `/**/*.json` glob is not a comment.
            text: stripComments(fs.readFileSync(full, 'utf8'), entry.name),
          })
        }
      }
    }
    for (const ui of uiNames())
      walk(path.join(root, 'uis', ui, 'src'))
    return found
  }

  it('finds the UI sources, so a broken walk cannot pass for free', () => {
    const rels = sources().map(source => source.rel)
    expect(rels).toContain('uis/stock/src/components/server/ServerCard.vue')
    expect(rels).toContain('uis/noc-console/src/components/ServerDetail.vue')
  })

  const RESTATED_CAPACITY = [
    /\b(?:cpus?|cores?)\b[^;,{}\n]{0,48}?\*\s*100\b/gi,
    /\b100\s*\*[^;,\n]{0,24}?\b(?:cpus?|cores?)\b/gi,
    /Math\.max\(\s*100\s*,/g,
  ]

  it('sees a capacity written by hand in either spelling', () => {
    const planted = [
      'const cpuCeiling = computed(() => (control.host.value?.cpus ?? 1) * 100)',
      'const cpuCeiling = computed(() => Math.max(1, cores.value) * 100)',
      '<MetricSpark :max="(control.host.value?.cpus ?? 1) * 100" />',
      'const capacity = Math.max(100, (control.host.value?.cpus ?? 1) * 100)',
      'const ceiling = control.host.value!.cpus * 100',
    ]
    for (const line of planted)
      expect(restatedCapacity(line), `the scan must see ${line}`).not.toEqual([])
    expect(/Math\.max\(\s*100\s*,/.test('const cpuCeiling = computed(() => (control.host.value?.cpus ?? 1) * 100)')).toBe(false)
    expect(restatedCapacity('const width = clamp((value / max) * 100, 0, 100)')).toEqual([])
    expect(restatedCapacity('cpuCapacity(control.host.value?.cpus)')).toEqual([])
  })

  it('declares no second copy of the capacity', () => {
    const offenders: string[] = []
    for (const source of sources()) {
      for (const found of restatedCapacity(source.text))
        offenders.push(`${source.rel}: ${found}`)
    }
    expect(offenders, 'a UI recalculating the machine capacity instead of importing cpuCapacity').toEqual([])
  })

  function restatedCapacity(text: string): string[] {
    return [...new Set(RESTATED_CAPACITY.flatMap(shape => [...text.matchAll(shape)].map(match => match[0].trim())))]
  }

  const RETIRED_TWO_LITERAL = /\w*cpu\w*\.?\(?\s*,\s*\d{1,3}\s*,\s*\d{1,4}\b/i

  it('still reaches the shape it forbids, and names the hole the old one had', () => {
    const planted = [
      'toneClass(cpuPercent, 40, 80)',
      'band(cpu, 40, 80)',
      'cpuColor(cpuPercent, 80, 95)',
      'cpuBand(cpuPercent.value, 100)',
      'CPU_STROKE[cpuBand(liveReadings(server).cpuPercent, 100)]',
      'cpuCapacity(100)',
      'ceiling = cpuCapacity(2400)',
    ]
    for (const line of planted)
      expect(restatedScaleCalls(line).length, `the scan must see ${line}`).toBe(1)
    // Kept as evidence of the hole, not a guard: it must stay blind to the one-number shape.
    expect(RETIRED_TWO_LITERAL.test('cpuBand(cpuPercent.value, 100)')).toBe(false)
    expect(RETIRED_TWO_LITERAL.test('cpuCapacity(100)')).toBe(false)
    expect(restatedScaleCalls('toneClass(responseMs, 300, 1000)')).toHaveLength(0)
    expect(restatedScaleCalls('cpuCapacity(control.host.value?.cpus)')).toHaveLength(0)
    expect(restatedScaleCalls('briefBytes(rssBytes, 2)')).toHaveLength(0)
  })

  it('does not measure a cpu band or ceiling against a number written here', () => {
    const offenders: string[] = []
    for (const source of sources()) {
      for (const call of restatedScaleCalls(source.text))
        offenders.push(`${source.rel}: ${call}`)
    }
    expect(offenders, 'a cpu band measured against a fixed number, not the machine').toEqual([])
  })
})

interface SourceCall {
  callee: string
  args: string[]
}

const LITERAL_QUOTES = new Set(['"', '\'', '`'])

function endOfLiteral(text: string, from: number): number {
  const quote = text[from]
  for (let index = from + 1; index < text.length; index += 1) {
    if (text[index] === '\\') {
      index += 1
      continue
    }
    if (text[index] === quote)
      return index
  }
  return -1
}

function closeOf(text: string, open: number): number {
  let depth = 0
  for (let index = open; index < text.length; index += 1) {
    const char = text[index]!
    if (LITERAL_QUOTES.has(char)) {
      const close = endOfLiteral(text, index)
      if (close < 0)
        return -1
      index = close
      continue
    }
    if (char === '(') {
      depth += 1
      continue
    }
    if (char === ')') {
      depth -= 1
      if (depth === 0)
        return index
    }
  }
  return -1
}

function splitArgs(inner: string): string[] {
  const args: string[] = []
  let depth = 0
  let from = 0
  for (let index = 0; index < inner.length; index += 1) {
    const char = inner[index]!
    if (LITERAL_QUOTES.has(char)) {
      const close = endOfLiteral(inner, index)
      if (close < 0)
        break
      index = close
      continue
    }
    if ('([{'.includes(char)) {
      depth += 1
      continue
    }
    if (')]}'.includes(char)) {
      depth -= 1
      continue
    }
    if (char === ',' && depth === 0) {
      args.push(inner.slice(from, index))
      from = index + 1
    }
  }
  args.push(inner.slice(from))
  return args.map(arg => arg.trim()).filter(arg => arg.length > 0)
}

function callsIn(text: string): SourceCall[] {
  const found: SourceCall[] = []
  for (const match of text.matchAll(/\b([A-Z_$][\w$]*)\s*\(/gi)) {
    const open = match.index + match[0].length - 1
    const close = closeOf(text, open)
    if (close < 0)
      continue
    found.push({ callee: match[1]!, args: splitArgs(text.slice(open + 1, close)) })
  }
  return found
}

const BARE_NUMBER = /^[-+]?\d+(?:\.\d+)?$/

/**
 * Matched anywhere in the name: `toneClass` painted the stale band. `clamp`/`numberModel` stay out:
 * a host share and `loadPerCpu` are not banded against a capacity.
 */
const SCALE_CALLEE = /band|capacity|ceiling|scale|tone|colou?r/i

function isCpuScaleCall(call: SourceCall): boolean {
  return SCALE_CALLEE.test(call.callee) && (/(?:^|[_a-z])cpu/i.test(call.callee) || /cpu/i.test(call.args[0] ?? ''))
}

function restatedScaleCalls(text: string): string[] {
  return callsIn(text)
    .filter(isCpuScaleCall)
    .filter(call => call.args.some(arg => BARE_NUMBER.test(arg)))
    .map(call => `${call.callee}(${call.args.join(', ')})`)
}
