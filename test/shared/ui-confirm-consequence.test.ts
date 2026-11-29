import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../helpers/strip-comments'
import { openingTags } from '../helpers/template-render'
import { uiNames } from '../support/uis'

/** A tag ends at its own `>`, and a paired call site is the same call site as a self-closing one. */
const root = fileURLToPath(new URL('../..', import.meta.url))

function vueFiles(): Array<{ ui: string, file: string, rel: string }> {
  const found: Array<{ ui: string, file: string, rel: string }> = []
  for (const ui of uiNames()) {
    const srcDir = path.join(root, 'uis', ui, 'src')
    for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
      // The component itself declares the fallback; it is not a call site.
      if (!entry.isFile() || !entry.name.endsWith('.vue') || entry.name === 'ConfirmButton.vue')
        continue
      const file = path.join(entry.parentPath, entry.name)
      found.push({ ui, file, rel: path.relative(root, file).replaceAll('\\', '/') })
    }
  }
  return found.sort((a, b) => a.rel.localeCompare(b.rel))
}

function attribute(tag: string, name: string): string | null {
  return new RegExp(`(?:^|\\s):?${name}\\s*=\\s*"([^"]*)"`).exec(tag)?.[1] ?? null
}

const labelOf = (tag: string): string => attribute(tag, 'label') ?? '?'

/**
 * These rows already show the backup's name, size and date; keyed by label so a second button
 * in the same file does not inherit the exemption.
 */
const CONTEXTUAL = new Map([
  ['stock#t(\'common.delete\')', 'the backup row shows the archive name, size and date beside the button'],
  ['noc-console#delete', 'the backup row shows the archive name, size and date beside the button'],
])

/** What a control renders: its interpolations unwrapped, its tags and quotes gone. */
function renderedText(body: string): string {
  return body
    .replace(/<[^>]*>/g, ' ')
    .replace(/\{\{|\}\}/g, ' ')
    .replace(/['"`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const DESTRUCTIVE_WORD = /\b(?:remove|removes|delete|deletes|forget|revoke|clear|disable)\b/i

/** Assignments are stripped first: a click that only raises state cannot destroy anything. */
function actsOnClick(handler: string): boolean {
  const rest = handler.replace(/\w+(?:\.\w+)*\s*=[^,;]+/g, '').trim()
  return /\w\s*\(/.test(rest) || /^[\w$.]+$/.test(rest)
}

/**
 * A control inside one of these is a confirmation's second click. Counted by depth, not sliced,
 * so a `>` in a bound attribute or an unclosed ancestor cannot swallow the file.
 */
const CONFIRMING = new Set(['ConfirmButton', 'Modal', 'Dialog', 'PopoverContent'])

interface Span { start: number, end: number }

function confirmingRegions(template: string): Span[] {
  interface Open { start: number, confirming: boolean }
  const spans: Span[] = []
  const stack: Open[] = []
  for (const match of template.matchAll(/<(\/?)([A-Z][\w.-]*)/gi)) {
    let end = match.index + match[0].length
    for (; end < template.length; end += 1) {
      const char = template[end]!
      if (char === '"' || char === '\'') {
        const close = template.indexOf(char, end + 1)
        if (close < 0) {
          end = -1
          break
        }
        end = close
        continue
      }
      if (char === '>')
        break
    }
    if (end < 0)
      break
    const tag = template.slice(match.index, end + 1)
    const confirming = CONFIRMING.has(match[2]!) || /role\s*=\s*"dialog"/.test(tag)
    if (match[1] === '/') {
      const open = stack.pop()
      if (open?.confirming)
        spans.push({ start: open.start, end: end + 1 })
      continue
    }
    if (tag.endsWith('/>')) {
      if (confirming)
        spans.push({ start: match.index, end: end + 1 })
      continue
    }
    stack.push({ start: match.index, confirming })
  }
  for (const open of stack) {
    if (open.confirming)
      spans.push({ start: open.start, end: template.length })
  }
  return spans
}

/** Plain controls outside a confirmation with a destructive label and a click that acts. */
function unconfirmedDestructive(file: string): Array<{ label: string, handler: string }> {
  const template = templateRegion(fs.readFileSync(file, 'utf8'))
  const confirmed = confirmingRegions(template)
  const found: Array<{ label: string, handler: string }> = []
  for (const match of template.matchAll(/<(button|AppButton)\b/g)) {
    // The opening tag, to its own `>` — a `:title` ternary contains one.
    let openEnd = match.index + match[0].length
    for (; openEnd < template.length; openEnd += 1) {
      const char = template[openEnd]!
      if (char === '"' || char === '\'') {
        const close = template.indexOf(char, openEnd + 1)
        if (close < 0) {
          openEnd = -1
          break
        }
        openEnd = close
        continue
      }
      if (char === '>')
        break
    }
    if (openEnd < 0)
      break
    const open = template.slice(match.index, openEnd + 1)
    if (open.endsWith('/>'))
      continue
    const close = template.indexOf(`</${match[1]}>`, openEnd)
    if (close < 0)
      continue
    if (confirmed.some(span => match.index >= span.start && match.index < span.end))
      continue
    const handler = attribute(open, 'click') ?? /@click\s*=\s*"([^"]*)"/.exec(open)?.[1]
    if (handler === null || handler === undefined || !actsOnClick(handler))
      continue
    const text = renderedText(template.slice(openEnd + 1, close))
    if (!DESTRUCTIVE_WORD.test(text))
      continue
    found.push({ label: text, handler })
  }
  return found
}

/**
 * Both DDNS sections edit a local draft nothing leaves until save; `clear buffer` empties this client's ring.
 * Keyed by handler as well as label, because two rows in one section carry one word.
 */
const NO_POPOVER = new Map([
  ['uis/stock/src/components/settings/DdnsSection.vue#t( common.remove )#removeAccount(account)', 'a draft account row: `reset` restores it, and nothing leaves the panel until save'],
  ['uis/stock/src/components/settings/DdnsSection.vue#t( common.remove )#removeDomain(domain)', 'a draft hostname row: `reset` restores it, and nothing leaves the panel until save'],
  ['uis/noc-console/src/components/ServerDetail.vue#clear buffer#clearBuffer', 'it empties this UI\'s log ring, not a stored file; the stored-log delete confirms'],
])

describe('a destructive action confirms in a popover that names its cost', () => {
  it('finds both UIs and their confirmations, so a broken walk cannot pass for free', () => {
    const files = vueFiles()
    expect(new Set(files.map(file => file.ui)).size, 'both UIs must be read').toBe(2)
    expect(files.length, 'both UIs are Vue apps with dozens of components').toBeGreaterThan(60)
    const total = files.reduce((sum, file) => sum + openingTags(templateRegion(fs.readFileSync(file.file, 'utf8')), 'ConfirmButton').length, 0)
    expect(total, 'the two UIs hold many destructive confirmations').toBeGreaterThanOrEqual(15)
  })

  it('states what the action costs, unless the row beside it does', () => {
    const silent: string[] = []
    for (const { ui, file, rel } of vueFiles()) {
      for (const tag of openingTags(templateRegion(fs.readFileSync(file, 'utf8')), 'ConfirmButton')) {
        // A `ConfirmButton` with no `confirm-label` confirms nothing; it is a plain button.
        if (attribute(tag, 'confirm-label') === null)
          continue
        if (attribute(tag, 'title') !== null)
          continue
        if (CONTEXTUAL.has(`${ui}#${labelOf(tag)}`))
          continue
        silent.push(`${rel}: ${labelOf(tag)}`)
      }
    }
    expect(silent, 'a confirmation that states no consequence reads as "confirm remove?"').toEqual([])
  })

  it('keeps each exemption to the label it was written for', () => {
    expect([...CONTEXTUAL.keys()]).toEqual(['stock#t(\'common.delete\')', 'noc-console#delete'])
  })

  it('has no destructive control that acts without a confirmation around it', () => {
    const offenders: string[] = []
    for (const { file, rel } of vueFiles()) {
      for (const { label, handler } of unconfirmedDestructive(file)) {
        if (NO_POPOVER.has(`${rel}#${label}#${handler}`))
          continue
        offenders.push(`${rel}: ${label.slice(0, 60)} -> ${handler}`)
      }
    }
    expect(offenders, 'a destructive action one click away must confirm in a popover').toEqual([])
  })

  it('keeps each recorded exception to the control it was written for', () => {
    expect([...NO_POPOVER.keys()]).toEqual([
      'uis/stock/src/components/settings/DdnsSection.vue#t( common.remove )#removeAccount(account)',
      'uis/stock/src/components/settings/DdnsSection.vue#t( common.remove )#removeDomain(domain)',
      'uis/noc-console/src/components/ServerDetail.vue#clear buffer#clearBuffer',
    ])
  })

  it('reads a call site to its own `>`, a label as rendered, and a handler by what it calls', () => {
    const paired = '<ConfirmButton label="remove" confirm-label="confirm" @confirm="x"></ConfirmButton>'
    expect(openingTags(`<template>${paired}</template>`, 'ConfirmButton')).toHaveLength(1)
    const [ternary] = openingTags('<template><ConfirmButton label="a" :title="a > b ? \'x\' : \'y\'" /></template>', 'ConfirmButton')
    expect(attribute(ternary!, 'title')).toBe('a > b ? \'x\' : \'y\'')
    const [plain] = openingTags(`<template><ConfirmButton label="remove" confirm-label="confirm" />
      <ToneBadge :title="t('x')" /></template>`, 'ConfirmButton')
    expect(attribute(plain!, 'title')).toBeNull()

    expect(renderedText('<Trash2 class="size-3" />{{ t(\'common.remove\') }}')).toContain('common.remove')
    expect(actsOnClick('confirmClear = true')).toBe(false)
    expect(actsOnClick('mode = \'remove\'; targetId = selected.id')).toBe(false)
    expect(actsOnClick('clearBuffer')).toBe(true)
    expect(actsOnClick('removeAccount(account)')).toBe(true)
  })

  it('sees a title-less confirmation planted in a file no per-UI scan read', () => {
    const read = vueFiles().map(file => file.rel)
    expect(read).toContain('uis/stock/src/views/OverviewView.vue')
    expect(read).toContain('uis/noc-console/src/components/DdnsPanel.vue')
    expect(read.every(rel => rel.startsWith('uis/'))).toBe(true)
    expect(new Set(read).size, 'no file is read twice').toBe(read.length)
  })
})
