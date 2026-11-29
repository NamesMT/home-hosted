import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { templateRegion } from '../../../test/helpers/strip-comments'
import { templateElements } from '../../../test/helpers/template-render'

/** happy-dom has no layout engine, so these rules scan the class shapes that overflow a phone. */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')

function templateFiles(): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    if (entry.isFile() && entry.name.endsWith('.vue'))
      files.push(path.join(entry.parentPath, entry.name))
  }
  return files.sort()
}

/**
 * The `<template>` region, comments blanked so an explanation is never read as markup.
 * Classes composed in script through `cn()` are deliberately not checked.
 */
function templateOf(source: string): string {
  return templateRegion(source)
}

const has = (classes: string[], name: string): boolean => classes.includes(name)

const responsiveColumns = (classes: string[]): string[] => classes.filter(name => !name.startsWith('-') && /^(?:sm|md|lg|xl|2xl):grid-cols-/.test(name))

/** A base column count makes the single-column track `minmax(0,1fr)` so a cell can ellipsize. */
const baseColumns = (classes: string[]): boolean => classes.some(name => name.startsWith('grid-cols-'))

describe('the layout survives a phone', () => {
  it('finds the templates to check, so a broken glob cannot pass for free', () => {
    expect(templateFiles().length).toBeGreaterThan(30)
  })

  it('names a base column count whenever a grid has responsive ones', () => {
    const offenders: string[] = []
    for (const file of templateFiles()) {
      for (const element of templateElements(templateOf(fs.readFileSync(file, 'utf8')))) {
        if (!has(element.classes, 'grid'))
          continue
        const responsive = responsiveColumns(element.classes)
        if (responsive.length === 0 || baseColumns(element.classes))
          continue
        offenders.push(`${path.relative(srcDir, file)}: <${element.tag}> has ${responsive.join(' ')} with no base grid-cols-1`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('never lets a wrapping row refuse to shrink', () => {
    const offenders: string[] = []
    for (const file of templateFiles()) {
      for (const element of templateElements(templateOf(fs.readFileSync(file, 'utf8')))) {
        if (has(element.classes, 'shrink-0') && has(element.classes, 'flex-wrap'))
          offenders.push(`${path.relative(srcDir, file)}: <${element.tag}> is both shrink-0 and flex-wrap`)
      }
    }
    expect(offenders).toEqual([])
  })

  /** `shrink-0` on the cluster makes the title absorb the whole deficit, so the row must `flex-wrap`. */
  it('does not let an action cluster starve the heading beside it', () => {
    const offenders: string[] = []
    for (const file of templateFiles()) {
      const source = templateOf(fs.readFileSync(file, 'utf8'))
      for (const element of templateElements(source)) {
        if (element.tag !== 'header' || !has(element.classes, 'justify-between'))
          continue
        if (!element.body.includes('<h1') && !element.body.includes('<h2') && !element.body.includes('<h3'))
          continue
        if (!/\bshrink-0\b/.test(element.body) || has(element.classes, 'flex-wrap'))
          continue
        offenders.push(`${path.relative(srcDir, file)}: <${element.tag}> puts a heading beside a shrink-0 cluster with no flex-wrap`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('gives an icon-only control a target of at least 24px', () => {
    const SIZES = { 'size-4': 16, 'size-5': 20, 'size-6': 24, 'size-7': 28, 'size-8': 32, 'size-9': 36 }
    const offenders: string[] = []
    for (const file of templateFiles()) {
      for (const element of templateElements(templateOf(fs.readFileSync(file, 'utf8')))) {
        // The element's own body, so a sibling sharing this class list is a different element.
        const iconOnly = /<svg[\s>]|<[A-Z]\w*/.test(element.body) && !element.body.replace(/<[^>]*>|\s/g, '').includes('{{')
        if (!iconOnly)
          continue
        const named = element.classes.map(name => SIZES[name as keyof typeof SIZES]).filter(value => value !== undefined)
        // No size class at all is fine when the icon is padded into a box by `grid place-items-center`;
        // what is not fine is a size that measures the *glyph*, under the floor.
        const biggest = named.length > 0 ? Math.max(...named) : null
        if (biggest !== null && biggest < 24)
          offenders.push(`${path.relative(srcDir, file)}: <${element.tag}> is icon-only in a ${biggest}px box`)
      }
    }
    expect(offenders).toEqual([])
  })

  /** A component inside a pane may manage its own overflow; the rule is about the page scroller. */
  it('puts a wide table in its own horizontal scroller', () => {
    const WIDE = ['/src/views/JobsView.vue', '/src/components/settings/AccountsSection.vue']
    for (const file of WIDE) {
      const source = fs.readFileSync(path.join(root, '..', '..', 'uis/stock', file), 'utf8')
      expect(source, `${file} must scroll its table in a box`).toContain('overflow-x-auto')
    }
  })

  /** On a phone the scrollbar is invisible, so every horizontal scroller needs the `scroll-hint-x` edge shadow. */
  it('gives a horizontally scrolling box a visible edge hint', () => {
    const styles = fs.readFileSync(path.join(root, '..', '..', 'uis/stock', 'src/styles.css'), 'utf8')
    const rule = styles.slice(styles.indexOf('.scroll-hint-x'))
    expect(rule, 'the hint needs four layers').toContain('background-attachment: local, local, scroll, scroll')
    // A hardcoded colour would be invisible in one theme: the light shadow is dark, the dark pale.
    expect(rule, 'the edge must come from a theme token').toContain('var(--scroll-edge)')
    const light = styles.slice(0, styles.indexOf('.dark {'))
    const dark = styles.slice(styles.indexOf('.dark {'))
    expect(light, 'light theme edge token').toContain('--scroll-edge:')
    expect(dark, 'dark theme edge token').toContain('--scroll-edge:')

    expect(styles, 'the cover layer is a variable').toContain('var(--scroll-cover)')
    expect(rule, 'the cover defaults to a panel').toContain('--scroll-cover: var(--panel)')
    expect(styles, 'a page-ground cover exists').toContain('--scroll-cover: var(--page)')

    /** `overflow-auto` and `overflow-scroll` scroll sideways too, not only `overflow-x-auto`. */
    const silent: string[] = []
    const HORIZONTAL = /\boverflow-(?:x-auto|x-scroll|auto|scroll)\b/
    let scrollers = 0
    for (const file of templateFiles()) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(/class="([^"]*)"/g)) {
        const classes = match[1] ?? ''
        if (!HORIZONTAL.test(classes))
          continue
        scrollers += 1
        if (!classes.split(/\s+/).includes('scroll-hint-x'))
          silent.push(`${path.relative(root, file)}: "${classes}"`)
      }
    }
    expect(silent).toEqual([])
    // Anti-vacuity: the scan must be finding scrollers at all.
    expect(scrollers, 'no horizontal scroller matched — the scan has drifted off the markup').toBeGreaterThan(10)

    /** `--scroll-cover` defaults to `--panel`, so a scroller drawn on the page must say so or show a white band. */
    const wrongGround: string[] = []
    for (const file of templateFiles()) {
      const source = fs.readFileSync(file, 'utf8')
      for (const match of source.matchAll(/class="([^"]*)"[^>]*>/g)) {
        const classes = match[1] ?? ''
        if (!HORIZONTAL.test(classes) || !/\bbg-page\b/.test(classes))
          continue
        if (!classes.split(/\s+/).includes('scroll-hint-page'))
          wrongGround.push(`${path.relative(root, file)}: "${classes}"`)
      }
    }
    expect(wrongGround, 'a scroller on the page ground needs `scroll-hint-page`, or its cover is panel-white').toEqual([])
  })

  it('never squeezes a truncated value to a zero-width box beside its label', () => {
    const file = path.join(root, 'src/components/settings/PathsSection.vue')
    const elements = templateElements(templateOf(fs.readFileSync(file, 'utf8')))
    expect(elements.filter(element => element.classes.includes('truncate')).length, 'the paths rows still show a path').toBeGreaterThan(0)

    // The *row* is what pairs the two halves; a wrapper holding only the value is not a pair.
    const rows = elements.filter(element => element.tag === 'li' && element.body.includes('truncate'))
    expect(rows.length, 'both path lists render rows').toBe(2)

    for (const element of rows) {
      const stacked = has(element.classes, 'flex-col') && element.classes.some(name => name.startsWith('sm:flex-row'))
      expect(stacked, `<${element.tag}> pairs a label with a truncated value and must stack below sm`).toBe(true)
    }
  })

  /** `flex-1` is `flex-basis: 0`, so the row never wraps; `basis-60` just fits a full archive name. */
  it('never puts a zero-basis truncating block in a wrapping row', () => {
    const offenders: string[] = []
    for (const file of templateFiles()) {
      for (const element of templateElements(templateOf(fs.readFileSync(file, 'utf8')))) {
        if (!has(element.classes, 'flex-wrap') || !element.body.includes('truncate'))
          continue
        /** Any element, not only a `<div>`: a `flex-1` `<h1>` has the same zero basis. */
        for (const child of templateElements(element.body)) {
          if (!has(child.classes, 'flex-1') || !child.body.includes('truncate'))
            continue
          if (child.classes.some(name => name.startsWith('basis-')))
            continue
          offenders.push(`${path.relative(srcDir, file)}: <${child.tag} class="${child.classes.join(' ')}"> sits in a wrapping row asking for no width`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('gives a flex title a basis, so a longer language is not the one that gives way', () => {
    const offenders: string[] = []
    for (const file of templateFiles()) {
      const source = fs.readFileSync(file, 'utf8')
      for (const element of templateElements(templateOf(source))) {
        if (!has(element.classes, 'flex') || has(element.classes, 'flex-wrap') || has(element.classes, 'flex-col'))
          continue
        for (const child of templateElements(element.body)) {
          if (!['h1', 'h2'].includes(child.tag) || !has(child.classes, 'flex-1'))
            continue
          if (child.classes.some(name => name.startsWith('basis-')))
            continue
          offenders.push(`${path.relative(srcDir, file)}: <${child.tag} class="${child.classes.join(' ')}"> asks for no width in a flex row`)
        }
      }
    }
    expect(offenders, 'a flex title with no basis is sized by its siblings, which was tuned to English').toEqual([])
  })

  /** Only the TopBar search label: a data value truncated with `truncate` is by design. */
  it('caps the search label so the header is not sized by the longest language', () => {
    const topbar = fs.readFileSync(path.join(root, '..', '..', 'uis/stock/src/components/shell/TopBar.vue'), 'utf8')
    const searchLabel = /<span[^>]*>\{\{ t\('topbar\.search'\) \}\}<\/span>/.exec(topbar)?.[0]
    expect(searchLabel, 'the search label must still be there').toBeTruthy()
    expect(
      searchLabel,
      'the search label has no width cap, so the button grows with its translation and squeezes the page title',
    ).toContain('max-w-')
  })

  it('keeps the archive row wrapping rather than squeezing its name', () => {
    const file = path.join(root, 'src/components/settings/BackupsSection.vue')
    const rows = templateElements(templateOf(fs.readFileSync(file, 'utf8')))
      .filter(element => element.tag === 'li' && element.body.includes('backupDownloadUrl'))
    expect(rows.length, 'the archive list still renders its rows').toBe(1)
    const row = rows[0]!
    expect(has(row.classes, 'flex-wrap'), 'the archive row must be allowed to wrap').toBe(true)
    const name = templateElements(row.body).find(child => child.tag === 'div' && child.body.includes('truncate'))
    expect(name, 'the archive row still pairs its name with its actions').toBeDefined()
    expect(name!.classes.some(cls => cls.startsWith('basis-')), 'the archive name block needs a basis, not a bare flex-1').toBe(true)
  })
})
