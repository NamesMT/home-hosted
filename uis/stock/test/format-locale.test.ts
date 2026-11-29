// @vitest-environment happy-dom
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { __resetLocaleForTests, setLocale } from '@/i18n'
import { formatAgo, formatDateTime, formatDuration, relativeFrom } from '@/lib/format'

describe('formatDuration', () => {
  afterEach(() => __resetLocaleForTests())

  it('keeps the original English wording', () => {
    expect(formatDuration(0)).toBe('0s')
    expect(formatDuration(1_000)).toBe('1s')
    expect(formatDuration(90_000)).toBe('1m 30s')
    expect(formatDuration(3_600_000)).toBe('1h')
    expect(formatDuration(90_000_000)).toBe('1d 1h')
    expect(formatDuration(Number.NaN)).toBe('—')
  })

  it('renders a span in the reader’s language', async () => {
    for (const [locale, expected] of [['ja', '1 分 30 秒'], ['ru', '1 мин 30 с'], ['zh-CN', '1分钟 30秒'], ['vi', '1 phút 30 giây']] as const) {
      await setLocale(locale)
      expect(formatDuration(90_000), locale).toBe(expected)
    }
  })
})

describe('formatAgo', () => {
  afterEach(() => __resetLocaleForTests())

  it('keeps the original English wording', () => {
    expect(formatAgo(null, 0)).toBe('never')
    expect(formatAgo(2_000, 1_000), 'a future timestamp clamps').toBe('0s ago')
    expect(formatAgo(1_000, 61_000)).toBe('1m ago')
    expect(formatAgo(1_000, 1_000 + 3_600_000)).toBe('1h ago')
    // `numeric: 'always'`: 'auto' renders `1d` as "yesterday", a calendar day rather than an age.
    expect(formatAgo(1_000, 1_000 + 86_400_000)).toBe('1d ago')
  })

  it('renders "ago" in the reader’s language', async () => {
    for (const locale of ['ja', 'ru', 'de', 'zh-CN', 'ko', 'es', 'fr', 'vi']) {
      await setLocale(locale)
      const text = formatAgo(1_000, 13_000)
      expect(text, `${locale} still says "ago"`).not.toMatch(/\bago\b/i)
      expect(text, `${locale} lost the count`).toContain('12')
    }
  })
})

describe('relativeFrom', () => {
  afterEach(() => __resetLocaleForTests())

  it('keeps the original English wording', () => {
    expect(relativeFrom(1_000, 1_000)).toBe('now')
    expect(relativeFrom(500, 1_000), 'a past moment is never negative').toBe('now')
    expect(relativeFrom(5_000, 1_000)).toBe('in 4s')
    expect(relativeFrom(121_000, 1_000)).toBe('in 2m')
  })

  it('renders a countdown in the reader’s language, and never as a past moment', async () => {
    // German's "in" is also `in`, so assert the direction rather than the spelling.
    for (const locale of ['ja', 'ru', 'de', 'zh-CN', 'ko', 'es', 'fr', 'vi']) {
      await setLocale(locale)
      const text = relativeFrom(5_000, 1_000)
      // Compared against `Intl`, not a literal: CLDR's spacing (e.g. Russian's NBSP) is not this code's.
      expect(text, `${locale} lost the count`).toContain('4')
      expect(text, `${locale} reads as the past`).not.toMatch(/ago|前|назад|hace/i)
      expect(text, `${locale} is not the formatter's forward phrasing`).toBe(new Intl.RelativeTimeFormat(
        { 'ja': 'ja-JP', 'ru': 'ru-RU', 'de': 'de-DE', 'zh-CN': 'zh-CN', 'ko': 'ko-KR', 'es': 'es-ES', 'fr': 'fr-FR', 'vi': 'vi-VN' }[locale],
        { numeric: 'always', style: 'short' },
      ).format(4, 'second'))
    }
  })

  it('names the hours on a long countdown, in the reader’s language', async () => {
    const tags: Record<string, string> = { 'ja': 'ja-JP', 'ru': 'ru-RU', 'de': 'de-DE', 'zh-CN': 'zh-CN', 'ko': 'ko-KR', 'es': 'es-ES', 'fr': 'fr-FR', 'vi': 'vi-VN' }
    for (const locale of Object.keys(tags)) {
      await setLocale(locale)
      const text = relativeFrom(1_000 + 12 * 3_600_000 + 23 * 60_000, 1_000)
      const expected = new Intl.RelativeTimeFormat(tags[locale], { numeric: 'always', style: 'short' }).format(13, 'hour')
      expect(text, `${locale} did not name the hours`).toBe(expected)
      expect(text, `${locale} still counts in minutes`).not.toMatch(/\bm\b|分|мин|min/i)
    }
  })
})

describe('formatDateTime', () => {
  afterEach(() => __resetLocaleForTests())

  it('renders an ISO timestamp that no language changes', async () => {
    // The host offset is applied, so build the expectation from the same Date, not a hardcoded zone.
    const stamp = Date.UTC(2026, 10, 17, 4, 48, 3)
    const date = new Date(stamp)
    const pad = (value: number): string => String(value).padStart(2, '0')
    const expected = `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`

    expect(formatDateTime(stamp)).toBe(expected)
    expect(formatDateTime(stamp)).toMatch(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/)

    for (const locale of ['ja', 'zh-CN', 'ko', 'ru', 'de', 'fr', 'es', 'vi']) {
      await setLocale(locale)
      expect(formatDateTime(stamp), `${locale} must not reformat a date`).toBe(expected)
    }
  })

  it('never renders a month name or a slashed date', async () => {
    const stamp = Date.UTC(2026, 10, 17, 4, 48, 3)
    for (const locale of ['en', 'ja', 'zh-CN', 'ru']) {
      await setLocale(locale)
      const text = formatDateTime(stamp)
      expect(text, `${locale} rendered a month name`).not.toMatch(/Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec|月|янв/i)
      expect(text, `${locale} rendered a slashed date`).not.toMatch(/\d\/\d/)
    }
  })

  it('renders an unparseable timestamp as a dash, never Invalid Date', () => {
    expect(formatDateTime(Number.NaN)).toBe('—')
  })
})

/** `toLocale*` on a number is allowed, so the pattern requires a date-ish expression or date options. */
describe('a date has one spelling, and only one place builds it', () => {
  const DATE_SHAPED = /new Intl\.DateTimeFormat\(|(?:new Date\([^)]*\)|ts|stamp|\.(?:createdAt|uploadedAt|lastUsedAt|startedAt|endedAt|at))\.toLocale(?:String|DateString|TimeString)\(/

  function offendersIn(ui: string): string[] {
    const srcDir = path.resolve(process.cwd(), 'uis', ui, 'src')
    const offenders: string[] = []
    for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:ts|vue)$/.test(entry.name))
        continue
      const file = path.join(entry.parentPath, entry.name)
      if (path.basename(file) === 'format.ts' && path.basename(entry.parentPath) === 'lib')
        continue
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(new RegExp(DATE_SHAPED.source, 'g'))) {
        const line = source.slice(0, match.index).split('\n').length
        offenders.push(`${ui}/${path.relative(srcDir, file)}:${line}`)
      }
    }
    return offenders
  }

  it('has no date formatter outside lib/format.ts, in either UI', () => {
    expect([...offendersIn('stock'), ...offendersIn('noc-console')]).toEqual([])
  })

  it('catches the shapes it claims to, so the scan is not vacuous', () => {
    const probe = [
      'const a = new Intl.DateTimeFormat(undefined, { dateStyle: "short" }).format(ms)',
      'const b = new Date(ts).toLocaleString(undefined, { hour12: false })',
      'const c = ts.toLocaleDateString()',
      'const d = row.createdAt.toLocaleString()',
    ]
    for (const line of probe)
      expect(line.match(DATE_SHAPED), `the scan must see: ${line}`).not.toBeNull()
    expect('ratio.toLocaleString(undefined, { style: "percent" })'.match(DATE_SHAPED)).toBeNull()
  })
})
