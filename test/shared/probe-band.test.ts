import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { PROBE_DANGER_MS, PROBE_WARN_MS, probeBand } from '#src/shared/probe-latency'
import { stripComments } from '../helpers/strip-comments'

const root = fileURLToPath(new URL('../..', import.meta.url))

describe('the probe latency band', () => {
  it('calls a slow probe dangerous, at the threshold and past it', () => {
    expect(probeBand(PROBE_DANGER_MS)).toBe('danger')
    expect(probeBand(PROBE_DANGER_MS + 800)).toBe('danger')
  })

  it('calls the band between the two thresholds a warning', () => {
    expect(probeBand(PROBE_WARN_MS)).toBe('warn')
    expect(probeBand(PROBE_DANGER_MS - 1)).toBe('warn')
    expect(probeBand(PROBE_WARN_MS - 1)).toBe('ok')
  })

  it('reports the fastest reading as ok, not as a fourth state', () => {
    expect(probeBand(0)).toBe('ok')
  })

  it('reports a probe that never ran as unknown, never as a healthy zero', () => {
    expect(probeBand(null)).toBe('unknown')
    expect(probeBand(undefined)).toBe('unknown')
    expect(probeBand(Number.NaN)).toBe('unknown')
  })
})

describe('the UIs read the probe band from one module', () => {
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
            // Only code is read: a docstring discusses `300`/`1000` by name.
            text: stripComments(fs.readFileSync(full, 'utf8'), entry.name),
          })
        }
      }
    }
    walk(path.join(root, 'uis'))
    return found
  }

  /** Any literal compared with a probe latency restates the shared thresholds; matched by name, not expression. */
  const RESTATED_BAND = /responseMs\b[^;\n,]{0,24}?(?:>=?|<=?)\s*\d[\d_]*|\d[\d_]*\s*(?:>=?|<=?)\s*[^;\n,]{0,24}?responseMs\b/

  it('sees the shape it forbids, and leaves other comparisons alone', () => {
    const planted = [
      '(liveReadings(server).responseMs ?? 0) >= 1000',
      'responseMs.value >= 300',
      '1000 <= liveReadings(server).responseMs',
    ]
    for (const line of planted)
      expect(RESTATED_BAND.test(line), `the scan must see ${line}`).toBe(true)
    for (const line of ['responseMs < PROBE_WARN_MS', 'value >= PROBE_WARN_MS', 'liveReadings(server).cpuPercent >= 40'])
      expect(RESTATED_BAND.test(line), `this is not a restated probe band: ${line}`).toBe(false)
  })

  it('finds no second copy of the thresholds in any UI', () => {
    const offenders: string[] = []
    for (const source of sources()) {
      for (const match of source.text.matchAll(new RegExp(RESTATED_BAND.source, 'g')))
        offenders.push(`${source.rel}: ${match[0].trim()}`)
    }
    expect(offenders, 'a probe latency banded against a literal instead of probeBand').toEqual([])
  })
})
