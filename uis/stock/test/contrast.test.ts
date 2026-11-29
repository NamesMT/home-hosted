import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const styles = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')

function block(selector: string): Record<string, [number, number, number]> {
  // The last declaration of each token wins, which is how the cascade reads these files.
  const start = styles.indexOf(`${selector} {`)
  if (start === -1)
    throw new Error(`no ${selector} block in styles.css`)
  const end = styles.indexOf('\n}', start)
  const body = styles.slice(start, end)
  const out: Record<string, [number, number, number]> = {}
  for (const match of body.matchAll(/--([\w-]+):\s*#([0-9a-f]{6})\s*;/gi)) {
    const [, name, hex] = match
    out[name!] = [0, 2, 4].map(index => Number.parseInt(hex!.slice(index, index + 2), 16)) as [number, number, number]
  }
  return out
}

/** `block` reads `#rrggbb` only; a tint is `rgb(R G B / a)` and needs its own reader. */
function softTints(selector: string): Record<string, { rgb: [number, number, number], alpha: number }> {
  const start = styles.indexOf(`${selector} {`)
  if (start === -1)
    throw new Error(`no ${selector} block in styles.css`)
  const body = styles.slice(start, styles.indexOf('\n}', start))
  const out: Record<string, { rgb: [number, number, number], alpha: number }> = {}
  for (const match of body.matchAll(/--([\w-]+)-soft:\s*rgb\((\d+\s+\d+\s+\d+)\s*\/\s*([\d.]+)\)/gi)) {
    const [, name, channels, alpha] = match
    const [r, g, b] = channels!.trim().split(/\s+/).map(Number)
    out[name!] = { rgb: [r!, g!, b!], alpha: Number(alpha) }
  }
  return out
}

function composite(fg: [number, number, number], alpha: number, bg: [number, number, number]): [number, number, number] {
  return [0, 1, 2].map(i => Math.round(fg[i]! * alpha + bg[i]! * (1 - alpha))) as [number, number, number]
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

const SURFACES = ['page', 'panel', 'panel-2', 'raise', 'hover', 'line-soft'] as const

/** `--line-soft` is excluded: it is a border hairline, not an area text is drawn on. */
const TINT_SURFACES = ['page', 'panel', 'panel-2', 'raise', 'hover'] as const
const AA = 4.5

describe('stock keeps its faint text above AA', () => {
  for (const [theme, selector] of [['light', ':root'], ['dark', '.dark']] as const) {
    const T = block(selector)

    it(`${theme}: --faint is declared`, () => {
      expect(T.faint, `--faint in the ${theme} block`).toBeDefined()
      for (const name of SURFACES) expect(T[name], `--${name} in the ${theme} block`).toBeDefined()
    })

    it(`${theme}: --faint clears 4.5:1 on every surface, not just --panel`, () => {
      const failures: string[] = []
      for (const surface of SURFACES) {
        const ratio = contrast(T.faint!, T[surface]!)
        if (ratio < AA)
          failures.push(`${theme} --faint on --${surface}: ${ratio.toFixed(2)} < ${AA}`)
      }
      expect(failures, 'a token used on five surfaces is validated on five').toEqual([])
    })

    it(`${theme}: --faint still sits below --muted`, () => {
      // Quiet is the point; the fix must not promote the tone into the next one up.
      const panel = T.panel!
      expect(contrast(T.faint!, panel)).toBeLessThan(contrast(T.muted!, panel))
    })
  }

  it('measures the value it replaced, so the guard is not vacuous', () => {
    const T = block(':root')
    expect(contrast([0x64, 0x74, 0x8B], T.page!)).toBeLessThan(AA)
    expect(contrast([0x64, 0x74, 0x8B], T.panel!), 'it passed on --panel, which is why it survived').toBeGreaterThan(AA)
  })

  it('light: --ok / --warn / --danger clear 4.5:1 where status text is drawn', () => {
    const T = block(':root')
    const failures: string[] = []
    for (const name of ['ok', 'warn', 'danger'] as const) {
      for (const surface of ['page', 'panel'] as const) {
        const ratio = contrast(T[name]!, T[surface]!)
        if (ratio < AA)
          failures.push(`--${name} on --${surface}: ${ratio.toFixed(2)} < ${AA}`)
      }
    }
    expect(failures, 'a status word in a sentence is body text').toEqual([])
  })

  for (const [theme, selector] of [['light', ':root'], ['dark', '.dark']] as const) {
    it(`${theme}: every status tone clears 4.5:1 on its own tint, on every surface`, () => {
      const T = block(selector)
      const soft = softTints(selector)
      const failures: string[] = []
      for (const name of ['accent', 'ok', 'warn', 'danger', 'info'] as const) {
        const tint = soft[name]
        if (tint === undefined) {
          failures.push(`${theme} has no --${name}-soft tint`)
          continue
        }
        for (const surface of TINT_SURFACES) {
          const base = T[surface]!
          const painted = composite(tint.rgb, tint.alpha, base)
          const onTint = contrast(T[name]!, painted)
          const onPlain = contrast(T[name]!, base)
          if (onTint < AA)
            failures.push(`${theme} --${name} on --${name}-soft/--${surface}: ${onTint.toFixed(2)} < ${AA}`)
          if (onPlain < AA)
            failures.push(`${theme} --${name} on --${surface}: ${onPlain.toFixed(2)} < ${AA}`)
        }
      }
      expect(failures, 'a notice title is the one line in its box that must be read').toEqual([])
    })
  }

  it('measures the tint it replaced, so the guard is not vacuous', () => {
    const page = block(':root').page!
    for (const [tone, rgb] of [['accent', [0x2F, 0x5F, 0xE0]], ['ok', [0x15, 0x7D, 0x3B]], ['warn', [0xA0, 0x5C, 0x09]], ['danger', [0xCD, 0x2F, 0x22]]] as const) {
      const painted = composite(rgb as [number, number, number], 0.1, page)
      expect(contrast(rgb as [number, number, number], painted), `${tone} on its own tint`).toBeLessThan(AA)
    }
  })
})
