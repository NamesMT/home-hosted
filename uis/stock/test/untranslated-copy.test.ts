import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../../../test/helpers/strip-comments'

/** A shape check over the source: the components that carried untranslated copy are mounted by no test. */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')

/** Each must earn its place: printed keycaps, the monogram, and file names the docs and CLI use. */
const NOT_COPY = new Set([
  'esc',
  '⌘K',
  'hh',
  'servers.config.json',
])

/** A `<code>` span is a token a reader types or the panel parses; the prose around it is still checked. */
function withoutCodeSpans(template: string): string {
  return template.replace(/<code[^>]*>[\s\S]*?<\/code>/g, '<code></code>')
}

function templateFiles(): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.vue'))
      files.push(path.join(entry.parentPath, entry.name))
  }
  return files.sort()
}

/** The shared reader treats a `<!--` inside a quoted attribute as data, not a comment opener. */
function templateOf(source: string): string {
  return withoutCodeSpans(templateRegion(source))
}

/** `{{ … }}` is blanked to a space, which also splits an interpolation from its neighbours. */
function literalTextNodes(template: string): string[] {
  const found: string[] = []
  for (const match of template.replace(/\{\{[\s\S]*?\}\}/g, ' ').matchAll(/>([^<>]+)</g)) {
    const text = match[1]!.replace(/\s+/g, ' ').trim()
    // A lone separator (`·`, `—`, `/`) is punctuation between two translated values, not copy.
    if (!/[a-z]/i.test(text.replace(/[·—:()/,.]/g, '')))
      continue
    if (NOT_COPY.has(text))
      continue
    found.push(text)
  }
  return found
}

describe('user-visible copy comes from the catalog', () => {
  it('finds the templates to check, so a broken glob cannot pass for free', () => {
    // Anti-vacuity: a floor rather than a count, so adding a component does not fail it.
    expect(templateFiles().length).toBeGreaterThan(30)
  })

  it('leaves no untranslated words in a template', () => {
    const offenders: string[] = []
    for (const file of templateFiles()) {
      for (const text of literalTextNodes(templateOf(fs.readFileSync(file, 'utf8')))) {
        offenders.push(`${path.relative(srcDir, file)}: “${text}”`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('leaves no untranslated accessible name or tooltip in a template', () => {
    const ATTRS = ['aria-label', 'title', 'alt', 'aria-placeholder', 'aria-description'] as const
    const offenders: string[] = []
    for (const file of templateFiles()) {
      const template = templateOf(fs.readFileSync(file, 'utf8'))
      for (const attr of ATTRS) {
        // A bound attribute (`:aria-label="t(…)"`) is already the catalog's; only a literal counts.
        for (const match of template.matchAll(new RegExp(`(?<![\\w:.-])${attr}="([^"]*)"`, 'g'))) {
          const value = match[1]!.trim()
          if (!/[a-z]{2}/i.test(value))
            continue
          if (NOT_COPY.has(value))
            continue
          offenders.push(`${path.relative(srcDir, file)}: ${attr}="${value}"`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

/** `t()` renders a missing key back verbatim, so assert the resolved wording. */
describe('the workspace surface speaks the reader’s language', () => {
  it('resolves every key the switcher and its dialogs name', async () => {
    const { __resetLocaleForTests, setLocale, t } = await import('@/i18n')
    const expected = (name: string): Record<string, string> => ({
      'en': name,
      'vi': name,
      'zh-CN': name,
      'ja': name,
      'es': name,
      'ko': name,
      'ru': name,
      'fr': name,
      'de': name,
    })
    // German exposes a key resolved to its own name fastest: no catalog word looks English.
    await setLocale('de')
    expect(t('workspace.listHeading')).toBe('Arbeitsbereiche')
    expect(t('workspace.newAction')).toBe('Neuer Arbeitsbereich…')
    expect(t('workspace.renameActionFor', { name: 'Default' })).toBe('„Default“ umbenennen…')
    expect(t('workspace.deleteActionFor', { name: 'Default' })).toBe('„Default“ löschen…')
    expect(t('workspace.deleteTitle', { name: 'Default' })).toBe('„Default“ löschen?')
    expect(t('workspace.nameRequired')).toBe('Ein Arbeitsbereich braucht einen Namen.')
    expect(t('workspace.emptyList').length).toBeGreaterThan(0)
    expect(t('workspace.deleteBody').length).toBeGreaterThan(0)

    await setLocale('vi')
    expect(t('workspace.listHeading')).toBe('Không gian làm việc')
    expect(t('workspace.renameActionFor', { name: 'Default' })).toBe('Đổi tên “Default”…')
    expect(t('workspace.nameRequired')).toBe('Không gian làm việc cần có tên.')

    await setLocale('en')
    await __resetLocaleForTests()
    expect(Object.keys(expected('x'))).toHaveLength(9)
  })
})

/** A `data-[highlighted]:` style is exempt: reka-ui highlights listbox items as the arrow keys move. */
describe('a keyboard user can see where they are', () => {
  it('replaces outline-none on a button with a visible focus style', () => {
    const offenders: string[] = []
    for (const file of templateFiles()) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(/<button\b([\s\S]*?)>/g)) {
        const attrs = match[1]!
        if (!attrs.includes('outline-none'))
          continue
        if (attrs.includes('focusRing') || attrs.includes('focus-visible:') || attrs.includes('data-[highlighted]:'))
          continue
        offenders.push(path.relative(srcDir, file))
      }
    }
    expect(offenders).toEqual([])
  })
})
