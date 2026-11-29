import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * `--faint` sets text people read (labels, counters, nav chords), so it must clear AA.
 * Contrast is computed from the token block in `styles.css`, so a palette tweak is measured.
 */

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const styles = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')

function tokens(): Record<string, [number, number, number]> {
  const out: Record<string, [number, number, number]> = {}
  for (const match of styles.matchAll(/--([\w-]+):\s*#([0-9a-f]{6})\s*;/gi)) {
    const [, name, hex] = match
    out[name!] = [0, 2, 4].map(index => Number.parseInt(hex!.slice(index, index + 2), 16)) as [number, number, number]
  }
  return out
}

/** WCAG 2.x relative luminance. */
function luminance([r, g, b]: [number, number, number]): number {
  const channel = (value: number): number => {
    const c = value / 255
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
}

function contrast(a: [number, number, number], b: [number, number, number]): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number]
  return (hi + 0.05) / (lo + 0.05)
}

const T = tokens()
/** `panel-3` is the lightest surface, so it is the binding one. */
const SURFACES = ['ink', 'ink-2', 'panel', 'panel-2', 'panel-3'] as const
const AA = 4.5

describe('noc-console keeps its quiet text readable', () => {
  it('declares the tokens this guard reads', () => {
    for (const name of [...SURFACES, 'faint', 'dim', 'text', 'text-hi']) expect(T[name], `--${name} is declared`).toBeDefined()
  })

  /** `--dim` is asserted with `--faint`: lifting one without the other collapses the hierarchy. */
  it('clears 4.5:1 on every surface for --faint and --dim', () => {
    const failures: string[] = []
    for (const name of ['faint', 'dim'] as const) {
      for (const surface of SURFACES) {
        const ratio = contrast(T[name]!, T[surface]!)
        if (ratio < AA)
          failures.push(`--${name} on --${surface}: ${ratio.toFixed(2)} < ${AA}`)
      }
    }
    expect(failures, 'quiet text still has to be readable').toEqual([])
  })

  /** Ordering plus a minimum separation keeps `--faint` quiet and legible. */
  it('keeps faint < dim < text as visibly separated steps', () => {
    const ink = T.ink!
    const order = (['faint', 'dim', 'text'] as const).map(name => contrast(T[name]!, ink))
    expect(order[0]!, 'faint is the quietest').toBeLessThan(order[1]!)
    expect(order[1]!, 'dim is quieter than body text').toBeLessThan(order[2]!)
    // 1.5:1 is the original palette's separation between faint and dim.
    expect(order[1]! - order[0]!, 'faint and dim are told apart').toBeGreaterThan(1.5)
  })

  it('measures the values it replaced, so the guard is not vacuous', () => {
    // The old pair as literals, proving the check catches it.
    expect(contrast([0x55, 0x61, 0x6F], T['panel-3']!)).toBeLessThan(AA)
    expect(contrast([0x55, 0x61, 0x6F], T.ink!)).toBeLessThan(AA)
  })
})
