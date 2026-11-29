import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../../../test/helpers/strip-comments'

/** Toast copy lives in `.ts` composables, which the template scan cannot see; the stack is mounted by no test. */
const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))
const srcDir = path.join(root, 'src')

/** The receiver is found from the `useToasts()` binding, never from a fixed list of names. */
const TOAST_METHODS = ['push', 'success', 'failure', 'info', 'warn'] as const
/** The `{ title, success }` pair `run()` takes, the shape the control plane actually uses. */
const RUN_OPTION = /\b(?:title|success)\s*:\s*/g

/** A literal, read by its own delimiter so an apostrophe inside `"…"` is text, not the end. */
const LITERAL = /(['"`])((?:\\[\s\S]|(?!\1)[^\\])*)\1/g

const QUOTES = new Set(['"', '\'', '`'])

function endOfLiteral(source: string, from: number): number {
  const quote = source[from]
  for (let index = from + 1; index < source.length; index += 1) {
    if (source[index] === '\\') {
      index += 1
      continue
    }
    if (source[index] === quote)
      return index
  }
  return -1
}

/** `untilComma`: a toast call's arguments continue past `,`, while `title:`/`success:` stop at one. */
function expressionFrom(source: string, from: number, untilComma: boolean): string {
  let depth = 0
  for (let index = from; index < source.length; index += 1) {
    const char = source[index]!
    if (QUOTES.has(char)) {
      const close = endOfLiteral(source, index)
      if (close < 0)
        return source.slice(from, index)
      index = close
      continue
    }
    if ('([{'.includes(char)) {
      depth += 1
      continue
    }
    if (')]}'.includes(char)) {
      if (depth === 0)
        return source.slice(from, index)
      depth -= 1
      continue
    }
    if (depth === 0 && (char === '\n' || (untilComma && char === ',')))
      return source.slice(from, index)
  }
  return source.slice(from)
}

function literalsIn(text: string): string[] {
  return [...text.matchAll(LITERAL)].map(match => match[2]!)
}

function withoutComments(source: string, file: string): string {
  // The shared stripper tracks strings, so a URL's `//` or a glob star is not read as a comment.
  return stripComments(source, file)
}

function sourceFiles(): string[] {
  const files: string[] = []
  for (const entry of fs.readdirSync(srcDir, { recursive: true, withFileTypes: true })) {
    // `.vue` is here too: a `<script setup>` hands toasts to the same functions, and the template
    // scan beside this one only reads the markup.
    if (!entry.isFile() || !/\.(?:ts|vue)$/.test(entry.name))
      continue
    const file = path.join(entry.parentPath, entry.name)
    if (path.relative(srcDir, file).startsWith('i18n/'))
      continue
    files.push(file)
  }
  return files.sort()
}

/** A literal is copy when it reads as a sentence: two words or more, or an interpolation. */
function isCopy(text: string): boolean {
  return /[A-Z]/i.test(text) && (/\s/.test(text.trim()) || text.includes('${'))
}

function toastBindings(source: string): { receivers: string[], methods: string[] } {
  const receivers: string[] = []
  const methods: string[] = []
  const isMethod = (name: string): boolean => (TOAST_METHODS as readonly string[]).includes(name)
  for (const match of source.matchAll(/\b(?:const|let)\s+(\w+)\s*=\s*useToasts\(\)/g))
    receivers.push(match[1]!)
  // `const { toasts, dismiss } = useToasts()` — `dismiss` closes a toast, it carries no copy.
  for (const match of source.matchAll(/\b(?:const|let)\s*\{([^}]*)\}\s*=\s*useToasts\(\)/g)) {
    for (const part of (match[1] ?? '').split(',')) {
      // `success: ok` binds `ok`; a bare `success` binds itself.
      const [key, alias] = part.split(':').map(piece => piece.trim())
      if (key === undefined || !isMethod(key))
        continue
      const bound = alias !== undefined && alias.length > 0 ? alias : key
      if (/^\w+$/.test(bound))
        methods.push(bound)
    }
  }
  return { receivers, methods }
}

function copiedToasts(source: string): string[] {
  const found: string[] = []
  const read = (index: number, from: number, untilComma: boolean): void => {
    for (const text of literalsIn(expressionFrom(source, from, untilComma))) {
      if (!isCopy(text))
        continue
      const line = source.slice(0, index).split('\n').length
      const hit = `${line}: "${text.trim()}"`
      if (!found.includes(hit)) {
        found.push(hit)
      }
    }
  }
  const { receivers, methods } = toastBindings(source)
  for (const receiver of receivers) {
    for (const method of TOAST_METHODS) {
      // The whole argument list: `push({ tone, description })` carries copy in any field.
      for (const match of source.matchAll(new RegExp(`\\b${receiver}\\.${method}\\(`, 'g')))
        read(match.index, match.index + match[0].length, false)
    }
  }
  for (const method of methods) {
    // A bare method name, never one reached through a receiver: `x.success(` is the shape above.
    for (const match of source.matchAll(new RegExp(`(?<![\\w.])${method}\\(`, 'g')))
      read(match.index, match.index + match[0].length, false)
  }
  for (const match of source.matchAll(RUN_OPTION))
    read(match.index, match.index + match[0].length, true)
  return found
}

describe('toast copy comes from the catalog', () => {
  it('finds the sources to check, so a broken glob cannot pass for free', () => {
    // Anti-vacuity: every assertion below is a "no offenders" list.
    expect(sourceFiles().length).toBeGreaterThan(20)
  })

  /** An empty offender list means clean only while this count is non-zero. */
  it('resolves the toast bindings the corpus actually writes', () => {
    let receivers = 0
    let calls = 0
    for (const file of sourceFiles()) {
      const source = withoutComments(fs.readFileSync(file, 'utf8'), file)
      const bound = toastBindings(source)
      receivers += bound.receivers.length
      for (const receiver of bound.receivers) {
        for (const method of TOAST_METHODS)
          calls += [...source.matchAll(new RegExp(`\\b${receiver}\\.${method}\\(`, 'g'))].length
      }
    }
    expect(receivers, 'files binding `useToasts()` to a receiver').toBeGreaterThan(4)
    expect(calls, 'toast calls reached through a resolved receiver').toBeGreaterThan(8)
  })

  it('still reaches every shape an English sentence is written in', () => {
    const planted: Array<[string, string]> = [
      ['const notifier = useToasts()\nnotifier.success("Couldn\'t add the server")', 'an apostrophe inside a double-quoted sentence'],
      ['const toasts = useToasts()\ntoasts.failure(\'Could not rename the workspace\')', 'a single-quoted sentence'],
      // eslint-disable-next-line no-template-curly-in-string -- a template literal is the shape under test
      ['const toasts = useToasts()\ntoasts.info(`Could not save ${id}`)', 'a template literal'],
      ['const toasts = useToasts()\ntoasts.success(ok ? \'Server started\' : t(\'x.y\'))', 'a sentence behind a ternary'],
      ['const notice = useToasts()\nnotice.success(\'Settings saved successfully\')', 'a receiver the composable was bound to under another name'],
      ['const { success } = useToasts()\nsuccess(\'Settings saved successfully\')', 'a destructured method'],
      ['const { failure: fail } = useToasts()\nfail(\'Could not save the settings\')', 'a destructured method under another name'],
      ['const toasts = useToasts()\ntoasts.push({ tone: \'ok\', description: \'Could not save the proxy settings\' })', 'a `push` whose copy is in the description, not the title'],
      ['run(action, { title: t(\'a.b\'), success: "Server started" })', 'the `success` option'],
    ]
    for (const [source, why] of planted)
      expect(copiedToasts(source).length, `the scan must see ${why}`).toBe(1)
    for (const clean of [
      'const toasts = useToasts()\ntoasts.success(t(\'toast.workspaceRenamed\'))',
      'const toasts = useToasts()\ntoasts.success(status ?? t(\'a.b\'))',
      'const notifier = useToasts()\nnotifier.failure(options.title, message)',
      'const notice = useToasts()\nnotice.success(t(\'views.settings.savedToast\'))',
      // `router.push` and `rows.push` are the same method name on a different receiver.
      'const toasts = useToasts()\nvoid router.push(workspacePath(id, \'servers\', serverId))',
    ])
      expect(copiedToasts(clean), clean).toHaveLength(0)
  })

  it('leaves no English sentence handed straight to a toast', () => {
    const offenders: string[] = []
    for (const file of sourceFiles()) {
      const source = withoutComments(fs.readFileSync(file, 'utf8'), file)
      for (const hit of copiedToasts(source))
        offenders.push(`${path.relative(srcDir, file)}:${hit}`)
    }
    expect(offenders).toEqual([])
  })
})
