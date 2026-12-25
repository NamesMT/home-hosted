import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../helpers/strip-comments'
import { uiNames } from '../support/uis'

const root = fileURLToPath(new URL('../..', import.meta.url))

describe('the UIs share one proxy form', () => {
  const uiProxy = (ui: string): string => fs.readFileSync(path.join(root, 'uis', ui, 'src', 'lib', 'proxy.ts'), 'utf8')

  it('keeps the form logic in one module', () => {
    const shared = fs.readFileSync(path.join(root, 'src', 'shared', 'proxy-form.ts'), 'utf8')
    expect(shared).toContain('export function validateRouteDraft')
    expect(shared).toContain('export function parseUpstream')
    expect(shared).toContain('ROUTE_ID_PATTERN')

    for (const ui of uiNames()) {
      const source = uiProxy(ui)
      expect(source, `${ui} must not re-declare validateRouteDraft`).not.toMatch(/^export function validateRouteDraft/m)
      expect(source, `${ui} must not re-declare parseUpstream`).not.toMatch(/^export function parseUpstream/m)
      expect(source, `${ui} must not re-declare ROUTE_ID_PATTERN`).not.toMatch(/^export const ROUTE_ID_PATTERN/m)
      expect(source, `${ui} should import the shared form`).toContain('from \'@shared/proxy-form\'')
    }
  })

  /** A function of the same name elsewhere is not checked: a name-only scan cannot tell it from duplication. */
  it('declares no shared type name twice', () => {
    /** Recursive, because `src/shared` grows subdirectories. */
    const shared = new Map<string, string>()
    const gather = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          gather(full)
          continue
        }
        if (!entry.name.endsWith('.ts'))
          continue
        const rel = path.relative(root, full).replaceAll('\\', '/')
        const text = stripComments(fs.readFileSync(full, 'utf8'), entry.name)
        for (const m of text.matchAll(/^export (?:type|interface) (\w+)/gm))
          shared.set(m[1]!, rel)
      }
    }
    gather(path.join(root, 'src', 'shared'))

    expect(shared.size, 'the shared modules must be read').toBeGreaterThan(150)
    expect(shared.get('UiStatus'), 'a known shared type must be found').toBe('src/shared/contracts/views.ts')

    // A local walk rather than the shared `sources()` helper, which is declared in another describe.
    const files: Array<{ rel: string, body: string }> = []
    const collect = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist')
            continue
          collect(full)
        }
        else if (/\.(?:ts|vue)$/.test(entry.name)) {
          files.push({
            rel: path.relative(root, full).replaceAll('\\', '/'),
            body: stripComments(fs.readFileSync(full, 'utf8'), entry.name),
          })
        }
      }
    }
    collect(path.join(root, 'src'))
    for (const ui of uiNames())
      collect(path.join(root, 'uis', ui, 'src'))
    collect(path.join(root, 'uis', 'shared'))

    const offenders: string[] = []
    for (const file of files) {
      if (file.rel.startsWith('src/shared/'))
        continue
      for (const m of file.body.matchAll(/^(?:export )?(?:type|interface|const) (\w+)/gm)) {
        const owner = shared.get(m[1]!)
        if (owner !== undefined)
          offenders.push(`${file.rel} re-declares ${m[1]} (shared in ${owner})`)
      }
    }
    expect(files.length, 'the walk must see both trees').toBeGreaterThan(200)
    expect(offenders).toEqual([])
  })

  it('keeps the panel from re-declaring a shared member', () => {
    const source = fs.readFileSync(path.join(root, 'src', 'services', 'proxy.ts'), 'utf8')
    expect(source, 'the panel must not re-declare isPublicHost').not.toMatch(/^export function isPublicHost/m)
    expect(source, 'the panel must not re-declare LOCAL_TLDS').not.toMatch(/^const LOCAL_TLDS/m)
    expect(source, 'the panel should read the shared form').toContain('from \'#src/shared/proxy-form\'')
  })

  it('keeps the route draft helpers in the shared module', () => {
    const shared = fs.readFileSync(path.join(root, 'src', 'shared', 'proxy-form.ts'), 'utf8')
    expect(shared, 'src/shared must not import Vue').not.toMatch(/from 'vue'/)
    expect(shared, 'the detach must go through clonePlain').toContain('clonePlain(')
    expect(shared).toContain('export function cloneRoutes')
    expect(shared).toContain('export function applyRouteDraft')

    for (const ui of uiNames()) {
      const source = uiProxy(ui)
      expect(source, `${ui} must not re-declare cloneRoutes`).not.toMatch(/^export function cloneRoutes/m)
      expect(source, `${ui} must not re-declare applyRouteDraft`).not.toMatch(/^export function applyRouteDraft/m)
      expect(source, `${ui} should re-export the shared cloneRoutes`).toContain('cloneRoutes')
    }
  })
})

describe('the UIs share one DDNS form', () => {
  it('keeps the form logic in the shared module', () => {
    const shared = fs.readFileSync(path.join(root, 'src', 'shared', 'ddns-form.ts'), 'utf8')
    expect(shared).toContain('export function cloneDdnsConfig')
    expect(shared).toContain('export function ddnsConfigPatch')
    expect(shared, 'src/shared must not import Vue').not.toMatch(/from 'vue'/)

    for (const ui of uiNames()) {
      const dir = path.join(root, 'uis', ui, 'src', 'lib')
      expect(fs.existsSync(path.join(dir, 'ddns.ts')), `${ui} must not keep its own lib/ddns.ts`).toBe(false)
    }
  })

  /** The DDNS block is replaced whole on the wire, so counting its leaves counts untouched fields. */
  it('counts the DDNS diff on both pages, not the whole block', () => {
    for (const page of ['SettingsView.vue']) {
      for (const ui of uiNames()) {
        const source = fs.readFileSync(path.join(root, 'uis', ui, 'src', 'views', page), 'utf8')
        expect(source, `${ui} must reach the shared DDNS form`).toContain('from \'@shared/ddns-form\'')
        expect(source, `${ui} must diff the DDNS block for its count`).toContain('ddnsConfigPatch(')
        // The count line itself, not a comment about it.
        expect(source, `${ui} counts the raw block`).not.toMatch(/countLeaves\(ddnsPatch\.value/)
      }
    }
  })

  it('never clones a form value with `structuredClone`', () => {
    const offenders: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist')
            continue
          walk(full)
        }
        else if (/\.(?:ts|vue)$/.test(entry.name) && /structuredClone/.test(stripComments(fs.readFileSync(full, 'utf8'), entry.name))) {
          offenders.push(path.relative(root, full).replaceAll('\\', '/'))
        }
      }
    }
    for (const ui of uiNames())
      walk(path.join(root, 'uis', ui, 'src'))
    walk(path.join(root, 'uis', 'shared'))

    expect(fs.existsSync(path.join(root, 'uis', 'stock', 'src', 'lib', 'proxy.ts'))).toBe(true)
    expect(stripComments('// structuredClone(toRaw(x)) is the bug'), 'a comment is stripped').not.toContain('structuredClone')
    expect(stripComments('const g = import.meta.glob(\'../**/*.json\')\nconst c = structuredClone(x)'), 'a glob star is not a comment').toContain('structuredClone')
    expect(stripComments('const url = \'http://h:6181\'\nstructuredClone(x)'), 'a // in a URL is not a comment').toContain('structuredClone')
    expect(offenders).toEqual([])
  })
})

describe('the UIs share one restore-from-file helper', () => {
  it('keeps the upload helper and its options in the shared client', () => {
    const shared = fs.readFileSync(path.join(root, 'src', 'shared', 'api-client.ts'), 'utf8')
    expect(shared).toContain('export async function restoreUploadedBackup')
    expect(shared).toContain('export interface RestoreOptions')

    for (const ui of uiNames()) {
      const source = fs.readFileSync(path.join(root, 'uis', ui, 'src', 'lib', 'api.ts'), 'utf8')
      expect(source, `${ui} must not re-declare restoreUploadedBackup`).not.toMatch(/^export async function restoreUploadedBackup/m)
      expect(source, `${ui} must not re-declare RestoreOptions`).not.toMatch(/^export interface RestoreOptions/m)
      expect(source, `${ui} should re-export the shared upload helper`).toContain('restoreUploadedBackup')
    }
  })
})

/** Matches the body, not the identifier: copies were named `isRecordValue`, `isPlainObject` or inlined. */
describe('the plain-object predicate has one definition', () => {
  /**
   * The pattern is built per call: a module-level `/g` regex keeps `lastIndex` across `.test()` calls
   * and skips a copy early in the next file.
   */
  function holdsPredicate(body: string): boolean {
    return /typeof \w+ === 'object' && \w+ !== null && !Array\.isArray\(\w+\)/.test(body)
  }

  const sources = (): Array<{ rel: string, body: string }> => {
    const found: Array<{ rel: string, body: string }> = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist')
            continue
          walk(full)
        }
        // `.vue` too: a copy can sit in a component's `<script setup>`.
        else if (/\.(?:tsx?|vue)$/.test(entry.name)) {
          // POSIX form, so the comparison holds on Windows.
          const rel = path.relative(root, full).replaceAll('\\', '/')
          found.push({ rel, body: fs.readFileSync(full, 'utf8') })
        }
      }
    }
    walk(path.join(root, 'src'))
    walk(path.join(root, 'uis'))
    return found
  }

  /** Every `@shared/*` import specifier one UI makes, across all of its source files. */
  function uiImports(ui: string): string[] {
    const base = path.join(root, 'uis', ui, 'src')
    const out: string[] = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          walk(full)
        }
        else if (/\.(?:ts|vue)$/.test(entry.name)) {
          // Split rather than regex: `from '@shared/x'` is a plain substring, and a pattern here
          // tripped `regexp/no-unused-capturing-group` whichever way the group was written.
          for (const part of fs.readFileSync(full, 'utf8').split(`from '`).slice(1)) {
            const spec = part.slice(0, part.indexOf(`'`))
            if (spec.startsWith('@shared/'))
              out.push(spec)
          }
        }
      }
    }
    walk(base)
    return out
  }

  it('lives only in the shared module', () => {
    const files = sources()
    expect(files.length).toBeGreaterThan(100)

    const holders = files
      .filter(file => holdsPredicate(file.body))
      .map(file => file.rel)
      .sort()

    expect(holders).toEqual(['src/shared/shape.ts'])
  })

  it('finds a planted copy in any scanned file, not just the one it already knows', () => {
    const files = sources()
    // A copy of the shape, deliberately not named `isRecord`: the guard matches the body.
    const PLANT = [
      'export function looksLikeRecord(value: unknown): boolean {',
      `  return typeof value === 'object' && value !== null && !Array.isArray(value)`,
      '}',
      '',
      '',
    ].join('\n')

    // The two blind spots: the file right after the definition in walk order, and any `.vue`.
    const holderIndex = files.findIndex(file => file.rel === 'src/shared/shape.ts')
    expect(holderIndex, 'the real definition must be in the corpus for this to mean anything').toBeGreaterThan(-1)
    const neighbour = files[holderIndex + 1]
    expect(neighbour, 'a file must follow the definition, or the lastIndex case cannot be tested').toBeTruthy()

    const vue = files.find(file => file.rel.endsWith('.vue'))
    expect(vue, 'the corpus must contain a .vue file, and the walk must not skip it').toBeTruthy()

    const missed = [neighbour!, vue!]
      .filter(target => !files.some(file => file.rel === target.rel && holdsPredicate(PLANT + file.body)))
      .map(target => target.rel)
    expect(missed, 'the scan must find a copy planted in every file it claims to read').toEqual([])

    const realShape = files.find(file => file.rel === 'src/shared/shape.ts')!.body
    expect(holdsPredicate(realShape), 'the real definition matches').toBe(true)
    expect(holdsPredicate(PLANT), 'and a copy still matches after it').toBe(true)
  })

  it('is reached through `@shared` from a UI and `#src` from the core', () => {
    const shape = fs.readFileSync(path.join(root, 'src', 'shared', 'shape.ts'), 'utf8')
    expect(shape).toContain('export function isRecord')
    expect(shape).toContain('!Array.isArray(value)')

    // Counted per UI: one surviving import in a joined text would satisfy a single match.
    for (const ui of uiNames())
      expect(uiImports(ui).length, `${ui} must reach shared code through the alias`).toBeGreaterThan(0)
    expect(uiImports('noc-console').some(spec => spec !== '@shared/contracts')).toBe(true)
  })
})
