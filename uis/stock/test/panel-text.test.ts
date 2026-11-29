// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { __resetLocaleForTests, setLocale } from '@/i18n'
import { captureItemDetail, kindLabel, panelNote, panelText } from '@/lib/panel-text'

describe('panelText', () => {
  afterEach(() => __resetLocaleForTests())

  it('renders the panel’s label in the reader’s language', async () => {
    const entry = { label: 'Global settings', labelKey: 'settings.backup.entryGlobalSettings' }
    const expected = {
      'en': 'Global settings',
      'vi': 'Cài đặt toàn cục',
      'zh-CN': '全局设置',
      'ja': '全体設定',
      'es': 'Ajustes globales',
      'ko': '전역 설정',
      'ru': 'Общие настройки',
      'fr': 'Paramètres globaux',
      'de': 'Globale Einstellungen',
    } as const
    for (const [locale, text] of Object.entries(expected)) {
      await setLocale(locale)
      expect(panelText(entry), locale).toBe(text)
    }
  })

  it('renders a note in the reader’s language, and keeps "no note" as null', async () => {
    const missing = { note: 'not set', noteKey: 'settings.backup.noteMissing' }
    await setLocale('vi')
    expect(panelNote(missing)).toBe('chưa đặt')
    expect(panelNote({ note: null })).toBeNull()
  })

  it('falls back to the panel’s English when it named no key', async () => {
    // A UI newer than its panel: those fields did not exist, so the text is all there is.
    await setLocale('ja')
    expect(panelText({ label: 'my-workspace' })).toBe('my-workspace')
    expect(panelNote({ note: 'covered by /srv/data' })).toBe('covered by /srv/data')
  })

  it('translates the kind badge, including a workspace', async () => {
    await setLocale('de')
    expect(kindLabel('workspace')).toBe('Arbeitsbereich')
    expect(kindLabel('tls')).toBe('tls')
    expect(kindLabel('brand-new')).toBe('brand-new')
  })
})

describe('captureItemDetail', () => {
  afterEach(() => __resetLocaleForTests())

  it('adds nothing for an ordinary included item', () => {
    expect(captureItemDetail({ included: true, note: null })).toBeNull()
  })

  it('names where an included item came from', () => {
    expect(captureItemDetail({ included: true, note: null, origin: 'global:secrets' })).toBe('from global:secrets')
  })

  it('says why an item is not captured', () => {
    expect(captureItemDetail({ included: false, note: 'no such directory' })).toBe('no such directory')
    expect(captureItemDetail({ included: false, note: null })).toBe('not captured')
  })

  it('keeps the generated-directories warning a note or an origin can carry', () => {
    expect(captureItemDetail({ included: true, note: null, ignoreGenerated: true })).toBe('generated directories skipped')
    expect(captureItemDetail({ included: true, note: null, origin: 'workspace', ignoreGenerated: true }))
      .toBe('from workspace · generated directories skipped')
  })

  it('never prints the badge word again', () => {
    for (const item of [{ included: true, note: null }, { included: false, note: null }])
      expect(captureItemDetail(item)).not.toBe('included')
  })
})
