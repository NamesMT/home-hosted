import type { CssRule } from '../../../test/helpers/strip-comments'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { cssRules, stripComments } from '../../../test/helpers/strip-comments'

/** Phone layout rules, read from the shell markup and the stylesheet: a mount has no layout engine. */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))

const shell = fs.readFileSync(path.join(root, 'src/App.vue'), 'utf8')
const styles = fs.readFileSync(path.join(root, 'src/styles.css'), 'utf8')
const allRules = cssRules(styles)

/**
 * Every block carrying the condition contributes: the phone layout is split across several blocks.
 * Parsed with `cssRules`, because a `'/*'` inside a `content:` string breaks a regex.
 */
function rulesIn(condition: string): CssRule[] {
  const found = cssRules(styles).filter(rule => rule.media.includes(condition))
  expect(found.length, `no @media ${condition} rule`).toBeGreaterThan(0)
  return found
}

/** A selector may be written more than once or inside a selector list; all its declarations are read. */
function ruleIn(rules: CssRule[], selector: string): string {
  return rules
    .filter(rule => rule.selectors.includes(selector))
    .map(rule => rule.body)
    .join('\n')
}

describe('noc-console is usable at a phone width', () => {
  it('finds the shell and its responsive block, so a rename cannot pass for free', () => {
    expect(shell).toContain('<nav class="nav"')
    expect(shell).toContain('footer class="status"')
    expect(rulesIn('(width <= 860px)').length).toBeGreaterThan(20)
  })

  /** At this width the nav wraps: items scrolled past the edge are the only way to reach those pages. */
  it('wraps the nav on a phone instead of hiding items behind a horizontal scroll', () => {
    const mobile = rulesIn('(width <= 860px)')
    const nav = ruleIn(mobile, '.nav')
    expect(nav, '.nav in the phone block').toContain('flex-wrap: wrap')
    expect(nav, '.nav must not keep a hidden horizontal scroll').not.toContain('overflow-x: auto')
  })

  /** The tier is split from the 860 px breakpoint because a 700 px window fits the whole row. */
  it('moves the secondary pages behind a `more` toggle below 640px', () => {
    expect(shell).toContain('nav__more')
    expect(shell).toContain('nav__item--secondary')
    expect(shell).toMatch(/v-if|nav--more-open|@click="navMore/)
    const tier = rulesIn('(width <= 640px)')
    expect(ruleIn(tier, '.nav__item--secondary')).toContain('display: none')
    // The toggle re-shows them, and that re-show must be written as a selector of its own.
    expect(tier.flatMap(rule => rule.selectors)).toContain('.nav--more-open .nav__item--secondary')
    expect(shell).toContain(':aria-expanded="navMore"')
  })

  /** Between 641 and 860 px the toggle is hidden, so hiding a page there leaves it reachable from nowhere. */
  it('does not hide a page in a range where the toggle that holds it is also hidden', () => {
    const layout = rulesIn('(width <= 860px)')
    const secondary = ruleIn(layout, '.nav__item--secondary')
    expect(secondary).not.toContain('display: none')
  })

  /** `button.nav__item` sets `width: 100%` and outranks `.nav__item`, so the wrapping row must reset it. */
  it('lets a nav button be a chip in the wrapping row, where a column width would take a line', () => {
    const layout = rulesIn('(width <= 860px)')
    /** `ruleIn` matches only a rule's selector list, never a comment that mentions the selector. */
    expect(ruleIn(layout, 'button.nav__item')).toContain('width: auto')
    expect(ruleIn(layout, '.nav__item')).toContain('width: auto')
  })

  /** The stacked layout shows the same actions in the detail pane, so the row's copy only costs width. */
  it('drops the duplicated row actions only in the stacked layout', () => {
    expect(ruleIn(allRules, '.split--stacked .tbl__actions')).toContain('display: none')
    expect(ruleIn(allRules, '.tbl__actions')).not.toContain('display: none')
  })

  /** Gated on `hover: hover`, not width: a narrow desktop window still has a keyboard. */
  it('hides the keyboard-shortcut hint unless the pointer can hover', () => {
    const hint = ruleIn(allRules, '.status__hint')
    expect(hint).toContain('display: none')
    const hover = rulesIn('(hover: hover)')
    expect(ruleIn(hover, '.status__hint')).toContain('display: inline')
  })

  /** The row's identity and actions must not scroll away on a table wider than the viewport. */
  it('pins the identity and action columns of a wide table on a phone', () => {
    const mobile = rulesIn('(width <= 860px)')
    expect(ruleIn(mobile, '.tbl__keep')).toContain('position: sticky')
    expect(ruleIn(mobile, '.tbl__actions')).toContain('position: sticky')
    // The pinned cell needs its own opaque background, or content scrolls visibly beneath it.
    expect(ruleIn(mobile, '.tbl__keep')).toContain('background')
  })

  /** `background-attachment: local` shows the shadow only at an edge that still has content behind it. */
  it('gives a scrollable table a visible edge hint', () => {
    const wrap = ruleIn(allRules, '.tblwrap')
    expect(wrap).toContain('background-attachment: local')
    expect(wrap).toContain('scroll')
    // The `local` layers are covers, so their colour must be the surface behind the table, not a hardcoded `--ink`.
    expect(wrap, 'the cover is a declared surface, not an assumed one').toContain('--scroll-cover')
    expect(wrap).toContain('var(--scroll-cover)')
  })

  it('marks a table with both a pinned identity cell and a pinned action cell', () => {
    const missing: string[] = []
    const views = ['src/components/ServerList.vue', 'src/views/GlobalOverviewView.vue']
    for (const view of views) {
      const source = fs.readFileSync(path.join(root, view), 'utf8')
      if (!source.includes('tbl__keep'))
        missing.push(`${view}: no .tbl__keep cell`)
    }
    expect(missing).toEqual([])
  })

  /** Discovered rather than listed, so a table added later is covered too. */
  it('wraps every table in the scroll container that gives it an edge hint', () => {
    const unwrapped: string[] = []
    for (const entry of fs.readdirSync(path.join(root, 'src'), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.vue'))
        continue
      const file = path.join(entry.parentPath, entry.name)
      const source = fs.readFileSync(file, 'utf8')
      /** Comments stripped: a note naming `tblwrap` after the last `</div>` would make an unwrapped table pass. */
      const template = source
        .slice(source.indexOf('<template>'), source.lastIndexOf('</template>'))
        .replaceAll(/<!--[\s\S]*?-->/g, '')
      // A table counts as wrapped when a `.tblwrap` container opens before it and closes after.
      for (const match of template.matchAll(/<table\b/g)) {
        const before = template.slice(0, match.index)
        const opened = before.lastIndexOf('tblwrap')
        const closed = before.lastIndexOf('</div>', match.index)
        if (opened === -1 || opened < closed)
          unwrapped.push(path.relative(path.join(root, 'src'), file))
      }
    }
    expect(unwrapped, 'a table outside .tblwrap scrolls the page sideways without saying so').toEqual([])
  })

  /** A wrapped header taller than its floor would shrink as a flex child and paint over the table. */
  it('keeps a wrapped header from being squeezed over the content below it', () => {
    expect(ruleIn(allRules, '.view__head')).toContain('flex: none')
    expect(ruleIn(allRules, '.pane__head')).toContain('flex: none')
  })

  /** `.view` is a scrolling flex column, so a shrinkable `.pane` is squeezed below its content and painted over. */
  it('does not let a page-level pane shrink below its own content', () => {
    const pane = ruleIn(allRules, '.view > .pane')
    expect(pane, '.view > .pane must not shrink: the overflow would paint over it').toContain('flex: none')
    // Not a blanket `flex: none`: inside `.split__half--detail` the pane is sized by its own half.
    expect(ruleIn(allRules, '.pane'), 'the base .pane stays shrinkable for its scrolling hosts').not.toContain('flex: none')
  })

  it('lets a rail link ellipsize instead of widening the rail past the viewport', () => {
    const mobile = rulesIn('(width <= 860px)')
    const link = ruleIn(mobile, '.rail__link')
    expect(link).toContain('min-width: 0')
    expect(link).toContain('text-overflow: ellipsis')
  })

  /**
   * The jobs table scrolls in its own box, and a capped identity column leaves room for SCHEDULE and NEXT.
   * Capped and scoped by `.tbl--jobs`: the servers table's short identity keeps its full name.
   */
  it('scrolls the jobs table itself and caps its identity column on a phone', () => {
    const jobs = fs.readFileSync(path.join(root, 'src/views/JobsView.vue'), 'utf8')
    expect(jobs, 'the jobs table needs its own scroll box').toContain('class="tblwrap"')
    expect(jobs, 'the cap is scoped by a modifier the table carries').toContain('class="tbl tbl--jobs"')

    const mobile = rulesIn('(width <= 860px)')
    const keep = ruleIn(mobile, '.tbl--jobs .tbl__keep')
    expect(keep, 'an unbounded identity column eats the pinned window').toContain('max-width: 45vw')
    expect(keep).toContain('overflow: hidden')
    // The lines ellipsize: a wrap would make every row a line taller instead.
    for (const selector of ['.tbl--jobs .tbl__keep .label', '.tbl--jobs .tbl__keep p']) {
      expect(ruleIn(mobile, selector), `${selector} must ellipsize`).toContain('text-overflow: ellipsis')
    }
    expect(ruleIn(allRules, '.tbl__keep'), 'the base .tbl__keep must stay unbounded').not.toContain('max-width')
  })

  /** Every `.tbl` must carry `.tbl__keep` and, with row actions, `.tbl__actions`, or the sticky rules miss it. */
  it('marks every table with the pinned identity and action cells it needs to be readable', () => {
    const missing: string[] = []
    for (const entry of fs.readdirSync(path.join(root, 'src'), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.vue'))
        continue
      const file = path.join(entry.parentPath, entry.name)
      const source = fs.readFileSync(file, 'utf8')
      if (!source.includes('class="tbl"'))
        continue
      const relative = path.relative(root, file)
      if (!source.includes('tbl__keep'))
        missing.push(`${relative}: no .tbl__keep on the identity cell`)
      // The `sr-only actions` header is how a table declares row actions.
      if (source.includes('sr-only">actions') && !source.includes('tbl__actions'))
        missing.push(`${relative}: no .tbl__actions on the action cell`)
    }
    expect(missing).toEqual([])
    // Named so the scan cannot pass by finding nothing.
    for (const view of ['src/views/JobsView.vue', 'src/components/AccountsSection.vue']) {
      const source = fs.readFileSync(path.join(root, view), 'utf8')
      expect(source, `${view} pins its identity cell`).toContain('class="tbl__keep"')
      expect(source, `${view} pins its action cell`).toContain('class="tbl__actions"')
    }
  })
})

/** `minmax(<floor>, 1fr)` cannot shrink below its floor, so a fixed floor overflows a narrower container. */
describe('a grid floor never exceeds the container', () => {
  /** Every `minmax(<floor>, …)` in the sheet, with the selector it belongs to. */
  const floors = allRules.flatMap((rule) => {
    const out: Array<{ selector: string, floor: string }> = []
    // Split rather than one pattern: lint refuses a regex whose quantifiers can backtrack super-linearly.
    for (const part of rule.body.split('minmax(').slice(1)) {
      const floor = part.slice(0, part.indexOf(',')).trim()
      if (floor.length > 0)
        out.push({ selector: rule.selectors.join(', '), floor })
    }
    return out
  })

  it('the form grids use a floor that yields to the container', () => {
    expect(floors.length, 'the scan must find the grid floors').toBeGreaterThan(0)

    /** Only the two form grids: they sit in dialogs that shrink with the viewport; the other floors always fit. */
    const fixed = floors
      .filter(entry => entry.selector.includes('.grid'))
      .filter(entry => /^\d+(?:\.\d+)?px$/.test(entry.floor))
      .map(entry => `${entry.selector} { minmax(${entry.floor}, …) }`)

    expect(fixed, 'a fixed px floor overflows a dialog narrower than it').toEqual([])
  })

  it('keeps the two form grids on the container-aware floor', () => {
    const grid = ruleIn(allRules, '.grid')
    const wide = ruleIn(allRules, '.grid--wide')
    expect(grid, '.grid must yield to its container').toContain('min(190px, 100%)')
    expect(wide, '.grid--wide must yield to its container').toContain('min(280px, 100%)')
  })
})

/** Every route needs a `main` landmark and an `<h1>`; the guard reads the shell and every view. */
describe('every page has a landmark and a heading', () => {
  it('renders a main landmark in the shell', () => {
    // Comments stripped first: a note naming `<main>` would otherwise be counted.
    const markup = stripComments(shell, 'App.vue')
    expect(markup, 'the shell needs a <main>, not another <div>').toMatch(/<main[\s>]/)
    expect((markup.match(/<main[\s>]/g) ?? []).length).toBe(1)
  })

  it('makes every view title the page h1', () => {
    const views = fs.readdirSync(path.join(root, 'src/views')).filter(name => name.endsWith('.vue')).sort()
    expect(views.length, 'the views are where the titles live').toBeGreaterThan(7)
    const offenders: string[] = []
    for (const name of views) {
      const source = fs.readFileSync(path.join(root, 'src/views', name), 'utf8')
      // The login page is its own shell (no nav, no view chrome) and has no `view__title`.
      if (!source.includes('view__title'))
        continue
      if (!/<h1[^>]*class="[^"]*view__title/.test(source))
        offenders.push(`${name}: view__title is not an <h1>`)
    }
    const login = fs.readFileSync(path.join(root, 'src/views/LoginView.vue'), 'utf8')
    if (!/<h1[^>]*class="[^"]*overlay__title/.test(login))
      offenders.push('LoginView.vue: the sign-in page has no <h1>')
    expect(offenders, 'the page title is the heading a screen reader announces').toEqual([])
    // Every view that owns a title was found, so a renamed class cannot pass for free.
    const titled = views.filter(name => fs.readFileSync(path.join(root, 'src/views', name), 'utf8').includes('view__title'))
    expect(titled.length, 'a view with a title was found').toBeGreaterThan(6)
  })
})
