import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

/**
 * Every modal surface must call `useModalLayer` or be a ref the shell registers in `App.vue`.
 * Modals are derived from their own markup, so an overlay added later is covered.
 */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))

/** The one non-modal overlay: it sits beside the page and blocks no shortcut. */
const NON_MODAL = new Map([
  ['LogDrawer.vue', 'a drawer beside the page, not a modal: the shell deliberately leaves `j`/`s` live'],
])

function walk(dir: string): string[] {
  const out: string[] = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory())
      out.push(...walk(full))
    else if (entry.name.endsWith('.vue'))
      out.push(full)
  }
  return out
}

/** A file is a modal when it renders an overlay panel as a dialog. */
function isModal(text: string): boolean {
  return /class="overlay"/.test(text) && /role="dialog"/.test(text)
}

const files = walk(path.join(root, 'src'))
const texts = files.map(file => fs.readFileSync(file, 'utf8'))
const shell = fs.readFileSync(path.join(root, 'src/App.vue'), 'utf8')

/** The state refs the shell hands to the registry: one `useModalLayer(() => <flag>.value, …)` per line. */
const shellOwned = new Set(
  [...shell.matchAll(/useModalLayer\(\(\)\s*=>\s*([A-Za-z_$][\w$]*)\.value/g)].map(match => match[1]!),
)

/** The whole open tag is read: `v-if` precedes the class, so a class-anchored scan misses it. */
function gatedFlags(text: string): string[] {
  // `open` is the dialog's own prop; its owner is the mount flag, read by `mountFlags`.
  const localProps = new Set(['open'])
  return [...text.matchAll(/<div\s[^>]*class="overlay"[^>]*>/g)]
    .flatMap(([tag]) => [...tag.matchAll(/v-if="([A-Za-z_$][\w$]*)/g)].map(match => match[1]!))
    .filter(flag => !localProps.has(flag))
}

/** A dialog taking an `open` prop is owned only if its mount site passes a shell-registered flag. */
function mountFlags(name: string, all: string[]): string[] {
  const out: string[] = []
  for (const text of all) {
    for (const [tag] of text.matchAll(new RegExp(`<${name.replace(/\.vue$/, '')}\\b[^>]*>`, 'g'))) {
      for (const [, flag] of tag.matchAll(/:open="([A-Za-z_$][\w$]*)/g))
        out.push(flag!)
    }
  }
  return out
}

describe('every modal overlay owns the keyboard', () => {
  it('finds the modal surfaces at all, so the scan cannot pass by finding nothing', () => {
    const modals = files.filter(file => isModal(fs.readFileSync(file, 'utf8')))
    // A floor, not an exact count: it catches a scan that stopped reading without a bump per dialog.
    expect(modals.length).toBeGreaterThanOrEqual(10)
  })

  it('registers one layer and no second keydown listener', () => {
    const failures: string[] = []
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.basename(file)
      if (!isModal(text) || NON_MODAL.has(name))
        continue

      const owns = text.includes('useModalLayer(')
      const flags = [...gatedFlags(text), ...mountFlags(name, texts)]
      const shellKnows = flags.length > 0 && flags.every(flag => shellOwned.has(flag))
      if (!owns && !shellKnows) {
        const named = flags.length === 0 ? 'no open flag the shell registers' : flags.join(', ')
        failures.push(`${name}: renders a role="dialog" overlay, registers no layer (${named})`)
      }
      /** One shell listener decides Escape, so a dialog must not add its own `keydown` listener. */
      if (/addEventListener\(\s*'keydown'/.test(text))
        failures.push(`${name}: adds its own keydown listener instead of the shared modal layer`)
    }
    expect(failures).toEqual([])
  })

  /** `aria-modal` marks the page behind as inert; `v-focus-trap` keeps Tab inside and restores focus on close. */
  it('marks every dialog panel modal and traps focus in it', () => {
    const failures: string[] = []
    let panels = 0
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.basename(file)
      if (!isModal(text) || NON_MODAL.has(name))
        continue
      for (const [tag] of text.matchAll(/<div\s[^>]*role="dialog"[^>]*>/g)) {
        panels += 1
        if (!tag.includes('aria-modal="true"'))
          failures.push(`${name}: a dialog panel without aria-modal="true"`)
        if (!tag.includes('v-focus-trap'))
          failures.push(`${name}: a dialog panel without v-focus-trap`)
      }
    }
    expect(panels).toBeGreaterThanOrEqual(10)
    expect(failures).toEqual([])
  })

  it('closes one layer per Escape in the shell', () => {
    const escape = shell.slice(shell.indexOf('if (key === \'Escape\')'), shell.indexOf('if (key === \'Escape\')') + 400)
    expect(escape).toContain('closeTopLayer(')
    expect(escape, 'the drawer must not close beside a modal').not.toMatch(/^\s*if \(drawerOpen\.value\)/m)
  })

  it('never advertises an esc keycap on a surface nothing closes', () => {
    const failures: string[] = []
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8')
      const name = path.basename(file)
      if (!isModal(text) || NON_MODAL.has(name) || !/kbd class="kbd">esc</.test(text))
        continue
      const flags = [...gatedFlags(text), ...mountFlags(name, texts)]
      const owned = text.includes('useModalLayer(') || (flags.length > 0 && flags.every(flag => shellOwned.has(flag)))
      if (!owned)
        failures.push(`${name}: shows an esc keycap but nothing closes it on Escape`)
    }
    expect(failures).toEqual([])
  })
})
