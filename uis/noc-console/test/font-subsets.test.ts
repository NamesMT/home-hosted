import type { Buffer } from 'node:buffer'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { brotliDecompressSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'

// Every @font-face in both UIs must point at the subset its unicode-range names. A file from the
// neighbouring subset (latin-ext served as latin) still loads, and the browser then has no glyph for
// "A" or "0" in the face it picked, so the text falls back to a system font with no error anywhere.

const uisRoot = fileURLToPath(new URL('../../', import.meta.url))

// The WOFF2 known-table index (spec §5.1), enough to name the tables these subsets carry.
const knownTags = ['cmap', 'head', 'hhea', 'hmtx', 'maxp', 'name', 'OS/2', 'post', 'cvt ', 'fpgm', 'glyf', 'loca', 'prep', 'CFF ', 'VORG', 'EBDT', 'EBLC', 'gasp', 'hdmx', 'kern', 'LTSH', 'PCLT', 'VDMX', 'vhea', 'vmtx', 'BASE', 'GDEF', 'GPOS', 'GSUB', 'EBSC', 'JSTF', 'MATH', 'CBDT', 'CBLC', 'COLR', 'CPAL', 'SVG ', 'sbix', 'acnt', 'avar', 'bdat', 'bloc', 'bsln', 'cvar', 'fdsc', 'feat', 'fmtx', 'fvar', 'gvar', 'hsty', 'just', 'lcar', 'mort', 'morx', 'opbd', 'prop', 'trak', 'Zapf', 'Silf', 'Glat', 'Gloc', 'Feat', 'Sill']

function woff2CodePoints(file: string): Set<number> {
  const buf = readFileSync(file)
  let pos = 48
  const base128 = (): number => {
    let value = 0
    for (let i = 0; i < 5; i++) {
      const byte = buf[pos++]!
      value = value * 128 + (byte & 0x7F)
      if ((byte & 0x80) === 0)
        return value
    }
    throw new Error('bad UIntBase128')
  }
  const tables: { tag: string, length: number }[] = []
  for (let i = 0, n = buf.readUInt16BE(12); i < n; i++) {
    const flags = buf[pos++]!
    let tag = knownTags[flags & 0x3F]!
    if ((flags & 0x3F) === 0x3F) {
      tag = buf.toString('latin1', pos, pos + 4)
      pos += 4
    }
    let length = base128()
    const transform = (flags >> 6) & 3
    const transformed = tag === 'glyf' || tag === 'loca' ? transform === 0 : transform !== 0
    if (transformed)
      length = base128()
    tables.push({ tag, length })
  }
  const data = brotliDecompressSync(buf.subarray(pos))
  let offset = 0
  let cmap: Buffer | undefined
  for (const table of tables) {
    if (table.tag === 'cmap')
      cmap = data.subarray(offset, offset + table.length)
    offset += table.length
  }
  if (cmap === undefined)
    throw new Error(`${file}: no cmap`)
  const points = new Set<number>()
  for (let i = 0, n = cmap.readUInt16BE(2); i < n; i++) {
    const at = cmap.readUInt32BE(4 + i * 8 + 4)
    const format = cmap.readUInt16BE(at)
    if (format === 4) {
      const segments = cmap.readUInt16BE(at + 6) / 2
      for (let s = 0; s < segments; s++) {
        const end = cmap.readUInt16BE(at + 14 + s * 2)
        const start = cmap.readUInt16BE(at + 16 + segments * 2 + s * 2)
        for (let c = start; c <= end && c < 0xFFFF; c++) points.add(c)
      }
    }
    else if (format === 12) {
      for (let g = 0, groups = cmap.readUInt32BE(at + 12); g < groups; g++) {
        const start = cmap.readUInt32BE(at + 16 + g * 12)
        const end = cmap.readUInt32BE(at + 20 + g * 12)
        for (let c = start; c <= end; c++) points.add(c)
      }
    }
  }
  return points
}

function parseRanges(value: string): [number, number][] {
  return value.split(',').map((part) => {
    const [from, to] = part.trim().replace(/^U\+/i, '').split('-')
    const start = Number.parseInt(from!, 16)
    return [start, to === undefined ? start : Number.parseInt(to, 16)]
  })
}

function fontFaces(ui: string): { src: string, ranges: [number, number][] }[] {
  const css = readFileSync(path.join(uisRoot, ui, 'src/styles.css'), 'utf8')
  return [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
    src: /url\(['"]?([^'")]+)['"]?\)/.exec(body!)![1]!,
    ranges: parseRanges(/unicode-range:([^;]+);/.exec(body!)![1]!),
  }))
}

describe.each(['stock', 'noc-console'])('%s font subsets', (ui) => {
  const faces = fontFaces(ui)

  it('declares its faces', () => {
    expect(faces.length).toBeGreaterThan(0)
  })

  it.each(faces.map(face => [face.src, face] as const))('%s carries the glyphs its unicode-range promises', (_src, face) => {
    const points = woff2CodePoints(path.join(uisRoot, ui, 'src', face.src))
    const inRange = (c: number): boolean => face.ranges.some(([a, b]) => c >= a && c <= b)
    const inside = [...points].filter(inRange).length
    // A subset maps a handful of shared code points (space, NBSP) outside its own range.
    expect(inside / points.size).toBeGreaterThan(0.8)
    // Basic Latin is what every label is made of: a face declaring it must have all of it.
    if (inRange(0x41)) {
      const alnum = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789'].map(ch => ch.codePointAt(0)!)
      expect(alnum.filter(c => !points.has(c)).map(c => String.fromCodePoint(c)).join('')).toBe('')
    }
  })
})
