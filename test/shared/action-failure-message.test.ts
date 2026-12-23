/* eslint-disable no-template-curly-in-string -- the plants are source text, not templates: the
   `${…}` in them is the shape under test. */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'
import { stripComments } from '../helpers/strip-comments'
import { uiNames } from '../support/uis'

const root = fileURLToPath(new URL('../..', import.meta.url))

/**
 * A failed lifecycle call must show the panel's own sentence, never a status code.
 * Reads the construct (a failed Response branch that refuses), not one wording of it.
 */
describe('every UI reads a failed action through failureMessage', () => {
  /** Every `.ts`/`.vue` file under a UI's `src`, in POSIX form and with comments blanked. */
  function uiFiles(ui: string): Array<{ rel: string, body: string }> {
    const found: Array<{ rel: string, body: string }> = []
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name)
        if (entry.isDirectory()) {
          if (entry.name === 'node_modules' || entry.name === 'dist')
            continue
          walk(full)
        }
        else if (/\.(?:ts|vue)$/.test(entry.name)) {
          const rel = path.relative(root, full).replaceAll('\\', '/')
          // Comments name the defect by its old wording; only code is a call site.
          found.push({ rel, body: stripComments(fs.readFileSync(full, 'utf8'), entry.name) })
        }
      }
    }
    walk(path.join(root, 'uis', ui, 'src'))
    walk(path.join(root, 'uis', 'shared'))
    return found.sort((a, b) => a.rel.localeCompare(b.rel))
  }

  function closeOf(source: string, from: number, open: string, close: string): number {
    let depth = 1
    for (let index = from; index < source.length; index += 1) {
      const char = source[index]!
      if (char === '\'' || char === '"' || char === '`') {
        for (index += 1; index < source.length && source[index] !== char; index += 1) {
          if (source[index] === '\\')
            index += 1
        }
        continue
      }
      if (char === open)
        depth += 1
      else if (char === close && --depth === 0)
        return index + 1
    }
    return source.length
  }

  /**
   * Read from the awaited call's head, not a character class: an RPC callee such as
   * `rpc.api.servers[':id']['free-port'].$post` matches no `[\w.$]` pattern.
   */
  function responseBindings(source: string): string[] {
    const names = new Set<string>()
    for (const match of source.matchAll(/(?:const|let)\s+(\w+)\s*=\s*await\s+/g)) {
      const head = match.index + match[0].length
      let open = head
      while (open < source.length && !'(\n'.includes(source[open]!))
        open += 1
      if (source[open] !== '(')
        continue
      const callee = source.slice(head, open).trim()
      if (callee === 'fetch' || /\.\$[a-z][\w$]*$/.test(callee))
        names.add(match[1]!)
    }
    return [...names]
  }

  function branchBody(source: string, from: number): string {
    let start = from
    while (start < source.length && /\s/.test(source[start]!))
      start += 1
    if (source[start] === '{')
      return source.slice(start, closeOf(source, start + 1, '{', '}'))
    // Unbraced, the statement ends at its own line; reading to the next `)` runs into the next function.
    const end = source.indexOf('\n', start)
    return source.slice(start, end < 0 ? source.length : end)
  }

  function failedBranches(source: string, name: string): string[] {
    const condition = new RegExp(`^\\s*(?:!\\s*${name}\\s*\\.\\s*ok\\b|${name}\\s*\\.\\s*ok\\s*===\\s*false\\b|false\\s*===\\s*${name}\\s*\\.\\s*ok\\b)`)
    const found: string[] = []
    for (const match of source.matchAll(/\bif\s*\(/g)) {
      const open = match.index + match[0].length - 1
      const end = closeOf(source, open + 1, '(', ')')
      if (!condition.test(source.slice(open + 1, end - 1)))
        continue
      found.push(branchBody(source, end))
    }
    return found
  }

  function refuses(body: string): boolean {
    return /\bthrow\b|\bnew\s+(?:[A-Za-z_$][\w$]*\.)*Error\s*\(/.test(body)
  }

  function textShapes(source: string): string[] {
    const found: string[] = []
    for (const match of source.matchAll(/`(?:\\[\s\S]|[^\\`])*`/g))
      found.push(match[0])
    // Stepped by hand: a whitespace quantifier beside a greedy `[^;\n]+` backtracks badly on a source this size.
    for (let index = 0; index < source.length; index += 1) {
      const quote = source[index]!
      if (quote !== '\'' && quote !== '"')
        continue
      const close = source.indexOf(quote, index + 1)
      if (close < 0)
        break
      let at = close + 1
      while (at < source.length && (source[at] === ' ' || source[at] === '\t'))
        at += 1
      if (source[at] === '+') {
        let stop = at
        while (stop < source.length && source[stop] !== ';' && source[stop] !== '\n')
          stop += 1
        found.push(source.slice(index, stop))
      }
      index = close
    }
    return found
  }

  function offendersIn(source: string): string[] {
    const found: string[] = []
    const texts = textShapes(source)
    for (const name of responseBindings(source)) {
      for (const body of failedBranches(source, name)) {
        if (refuses(body) && !/\bfailureMessage\s*\(/.test(body))
          found.push(`a \`!${name}.ok\` refusal not answered by failureMessage`)
      }
      const status = new RegExp(`\\$\\{\\s*${name}\\s*\\.\\s*status\\b|\\b${name}\\s*\\.\\s*status\\s*(?=\\+)`)
      for (const text of texts) {
        if (status.test(text))
          found.push(`\`${name}.status\` rendered as text`)
      }
    }
    return found
  }

  it('has no refusal that answers with a status code instead of the panel sentence', () => {
    const offenders = uiNames().flatMap(ui =>
      uiFiles(ui).flatMap(file => offendersIn(file.body).map(hit => `${file.rel}: ${hit}`)),
    )
    expect(offenders).toEqual([])
  })

  it('still reaches every way a failed response is refused', () => {
    const planted: Array<[string, string]> = [
      [
        'async function restart(id: string) {\n'
        + '  const response = await fetch(`/api/servers/${id}/restart`, { method: \'POST\' })\n'
        + '  const payload = await response.json().catch(() => null) as { message?: string } | null\n'
        + '  if (!response.ok)\n'
        + '    throw new Error(payload?.message ?? `request failed with ${response.status}`)\n'
        + '}',
        'the sentence the old matcher was written for',
      ],
      [
        'async function restart(id: string) {\n'
        + '  const response = await fetch(`/api/servers/${id}/restart`, { method: \'POST\' })\n'
        + '  if (!response.ok)\n'
        + '    throw new Error(`request failed (${response.status})`)\n'
        + '}',
        'the same defect with the sentence rewritten, which the phrase-match read as clean',
      ],
      [
        'async function restart(id: string) {\n'
        + '  const response = await fetch(`/api/servers/${id}/restart`, { method: \'POST\' })\n'
        + '  const payload = await response.json().catch(() => null) as { message?: string } | null\n'
        + '  const { message } = payload ?? {}\n'
        + '  if (!response.ok)\n'
        + '    throw new Error(message ?? \'the restart failed\')\n'
        + '}',
        'a payload destructured first, so no `.message ??` sits on the error',
      ],
      [
        'async function freePort(id: string) {\n'
        + '  const response = await rpc.api.servers[\':id\'][\'free-port\'].$post(id)\n'
        + '  if (response.ok === false)\n'
        + '    throw new Error(`request failed with ${response.status}`)\n'
        + '}',
        'the RPC call, and the failure spelled `ok === false`',
      ],
      [
        'async function stop(id: string) {\n'
        + '  const response = await fetch(`/api/servers/${id}/stop`, { method: \'POST\' })\n'
        + '  const report = (payload: unknown): string => \'failed: (\' + response.status + \')\'\n'
        + '  return report(payload)\n'
        + '}',
        'a status concatenated into text outside the branch',
      ],
    ]
    for (const [source, why] of planted)
      expect(offendersIn(source), `the scan must see ${why}`).not.toHaveLength(0)
  })

  it('leaves the shared reader alone, in either shape it is written', () => {
    for (const clean of [
      'async function stop(id: string) {\n'
      + '  const response = await fetch(`/api/servers/${id}/stop`, { method: \'POST\' })\n'
      + '  const payload = await response.json().catch(() => null)\n'
      + '  if (!response.ok)\n'
      + '    throw new Error(failureMessage(payload, response.status))\n'
      + '  return payload\n'
      + '}',
      // A branch that only records the failure is not a refusal: it hands the value to a reader.
      'async function stop(id: string) {\n'
      + '  const response = await fetch(`/api/servers/${id}/stop`, { method: \'POST\' })\n'
      + '  const payload = await response.json().catch(() => null)\n'
      + '  if (!response.ok)\n'
      + '    return { ok: false, error: failureMessage(payload, response.status) }\n'
      + '  return payload\n'
      + '}',
      // An `ok` that is a delivery result, not a Response: it has no status to leak.
      'async function test(id: string) {\n'
      + '  const result = await api.sendTelegramTest(id, {})\n'
      + '  if (!result.ok)\n'
      + '    throw new Error(result.error ?? \'the test message failed\')\n'
      + '}',
    ])
      expect(offendersIn(clean), clean).toEqual([])
  })

  it('is what both UIs actually use for a lifecycle action', () => {
    // Anti-vacuity: the scan passes trivially if the shared reader or its call sites disappeared.
    const client = fs.readFileSync(path.join(root, 'src/shared/api-client.ts'), 'utf8')
    expect(client, 'the shared client owns the lifecycle action').toContain('export async function serverAction')
    const action = /export async function serverAction[\s\S]*?\n\}/.exec(client)?.[0] ?? ''
    expect(action, 'serverAction must use the shared reader').toContain('failureMessage(')
    expect(action, 'serverAction must not re-implement it').not.toContain('function failureMessage')
    for (const ui of uiNames()) {
      const api = fs.readFileSync(path.join(root, 'uis', ui, 'src', 'lib', 'api.ts'), 'utf8')
      expect(api, `${ui} must reach the shared action`).toContain('@shared/api-client')
      expect(api, `${ui} must not re-implement the reader`).not.toContain('function failureMessage')
    }
    // And the walk reaches the sources, or an empty list would pass both scans.
    for (const ui of uiNames())
      expect(uiFiles(ui).length, `${ui} sources`).toBeGreaterThan(20)
  })
})
