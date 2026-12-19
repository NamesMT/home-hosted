import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'

/** A source scan, because a spawn of a missing command fails with only a printed status. */
const root = process.cwd()
const SCRIPTS = path.join(root, 'scripts')

function knownCommands(): Set<string> {
  const source = fs.readFileSync(path.join(root, 'src', 'cli.ts'), 'utf8')
  // `SYNOPSIS` is the reference table: one entry per top-level command, which is what a script names.
  const block = /const SYNOPSIS: Record<string, string> = \{([\s\S]*?)\n\}/.exec(source)?.[1] ?? ''
  const names = [...block.matchAll(/^\s{2}'?([a-z][a-z-]*)'?:/gm)].map(match => match[1]!)
  expect(names.length, 'the SYNOPSIS table must be readable, or this scan proves nothing').toBeGreaterThan(10)

  /** Plus `help`/`version`, which the dispatcher answers before `SYNOPSIS`; read from `args.ts` to stay in step. */
  const args = fs.readFileSync(path.join(root, 'src', 'cli', 'args.ts'), 'utf8')
  for (const match of args.matchAll(/const (?:HELP|VERSION)_TOKENS = new Set\(\[([^\]]+)\]\)/g)) {
    for (const token of [...(match[1] ?? '').matchAll(/'([a-z][a-z-]*)'/g)])
      names.push(token[1]!)
  }

  return new Set(names)
}

describe('scripts/ only names CLI commands that exist', () => {
  it('does not spawn a removed command', () => {
    const known = knownCommands()
    // The command is the first bare word after `src/cli.ts`; flags are skipped by their `--`.
    const offenders: string[] = []
    for (const file of fs.readdirSync(SCRIPTS).filter(name => /\.(?:mjs|js|ts)$/.test(name))) {
      const source = fs.readFileSync(path.join(SCRIPTS, file), 'utf8')
      for (const line of source.split('\n')) {
        if (!/src\/cli\.ts/.test(line) || line.trimStart().startsWith('*') || line.trimStart().startsWith('//'))
          continue
        // The argv array on this line, e.g. `['exec','tsx','src/cli.ts','set-password']`.
        const words = [...line.matchAll(/'([^']+)'/g)].map(match => match[1]!)
        const at = words.indexOf('src/cli.ts')
        if (at === -1)
          continue
        const command = words.slice(at + 1).find(word => !word.startsWith('-'))
        if (command === undefined)
          continue
        if (!known.has(command))
          offenders.push(`${file}: \`${command}\` is passed to src/cli.ts but is not a command this release has`)
      }
    }
    expect(offenders).toEqual([])
  })

  it('catches the removed command it was written for', () => {
    const known = knownCommands()
    const line = '  const result = spawnSync(pnpm, [\'exec\', \'tsx\', \'src/cli.ts\', \'set-password\'], {'
    const words = [...line.matchAll(/'([^']+)'/g)].map(match => match[1]!)
    const at = words.indexOf('src/cli.ts')
    const command = words.slice(at + 1).find(word => !word.startsWith('-'))!
    expect(command).toBe('set-password')
    expect(known.has(command), 'set-password is gone, so this script would fail silently').toBe(false)
  })
})

describe('no user-facing message names a command this release does not have', () => {
  /** Backticks are required: without them the pattern matches prose like "is another home-hosted running?". */
  const HINT = /`home-hosted\s+([a-z][a-z-]*)/g

  it('only names live commands in src/', () => {
    const known = knownCommands()
    const offenders: string[] = []
    for (const entry of fs.readdirSync(path.join(root, 'src'), { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !entry.name.endsWith('.ts'))
        continue
      const file = path.join(entry.parentPath, entry.name)
      const relative = path.relative(root, file)
      const lines = fs.readFileSync(file, 'utf8').split('\n')
      for (const [index, line] of lines.entries()) {
        for (const match of line.matchAll(HINT)) {
          const command = match[1]
          if (command === undefined || known.has(command))
            continue
          // `--version` and friends are flags the regex cannot see; a single-letter capture is not a
          // command name either.
          if (command.length < 3)
            continue
          offenders.push(`${relative}:${index + 1} names \`home-hosted ${command}\`, which is not a command`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('only names live commands in the shipped docs', () => {
    const known = knownCommands()
    const offenders: string[] = []
    for (const file of ['README.md', ...fs.readdirSync(path.join(root, 'docs')).filter(name => name.endsWith('.md')).map(name => path.join('docs', name))]) {
      const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n')
      for (const [index, line] of lines.entries()) {
        for (const match of line.matchAll(HINT)) {
          const command = match[1]
          if (command !== undefined && command.length >= 3 && !known.has(command))
            offenders.push(`${file}:${index + 1} names \`home-hosted ${command}\`, which is not a command`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('catches the message it was written for', () => {
    // The string that shipped, so the regex is proven against real prose.
    const shipped = 'authentication is off — set a password (`home-hosted set-password`) to reach it'
    const known = knownCommands()
    const named = [...shipped.matchAll(HINT)].map(match => match[1])
    expect(named).toEqual(['set-password'])
    expect(known.has('set-password'), 'set-password is gone, so this hint sends a reader nowhere').toBe(false)
  })
})

/** Ports are read from `dev.mjs`, not restated: a guard that hardcodes the answer agrees with itself. */
describe('the docs name the dev ports the script really binds', () => {
  function devPorts(): { panel: string, ui: string } {
    const source = fs.readFileSync(path.join(root, 'scripts', 'dev.mjs'), 'utf8')
    const panel = /const DEFAULT_PANEL_PORT = (\d+)/.exec(source)?.[1]
    const ui = /const DEFAULT_UI_PORT = (\d+)/.exec(source)?.[1]
    expect(panel, 'DEFAULT_PANEL_PORT must be readable, or this scan proves nothing').toBeDefined()
    expect(ui, 'DEFAULT_UI_PORT must be readable, or this scan proves nothing').toBeDefined()
    return { panel: panel!, ui: ui! }
  }

  it('names the panel and UI dev ports correctly wherever a doc mentions them', () => {
    const { panel, ui } = devPorts()
    const offenders: string[] = []
    const docs = [
      'README.md',
      'CONTRIBUTING.md',
      // AGENTS.md states the dev command, so it is one of the docs that can drift from the script.
      'AGENTS.md',
      ...fs.readdirSync(path.join(root, 'docs')).filter(name => name.endsWith('.md')).map(name => `docs/${name}`),
    ]
    for (const file of docs) {
      for (const [index, line] of fs.readFileSync(path.join(root, file), 'utf8').split('\n').entries()) {
        /** Only lines about the dev server are checked; a bare port elsewhere is a measured example, not an instruction. */
        if (!/\b(?:pnpm dev|dev server|dev-server)\b/.test(line))
          continue
        for (const match of line.matchAll(/:(\d{4})\b/g)) {
          const port = match[1]
          if (port !== panel && port !== ui)
            offenders.push(`${file}:${index + 1} names :${port}, but dev.mjs binds :${panel}/:${ui}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  it('catches the line it was written for', () => {
    const { panel, ui } = devPorts()
    // The line that shipped, with the wrong ports.
    const shipped = 'pnpm dev            # panel :6000 + stock UI dev server :6001, state in .dev-state/'
    const named = [...shipped.matchAll(/:(\d{4})\b/g)].map(match => match[1]!)
    expect(named).toEqual(['6000', '6001'])
    expect(named.some(port => port === panel || port === ui), 'neither wrong port is a real dev port').toBe(false)
  })
})

/**
 * The server id rule is stated in help text and in docs/SERVERS.md. The schema is the authority, so
 * both must mention its start rule: without it "-web" reads as legal and is refused.
 */
describe('every statement of the server id rule matches the schema', () => {
  it('names the same rule in help, docs and the schema', () => {
    const schema = fs.readFileSync(path.join(root, 'src', 'shared', 'contracts.ts'), 'utf8')
    // The server entry's own id, not the workspace's: anchored on the property so a second schema cannot win.
    const pattern = /^ {2}id: '\/(\^\[[^/]+)\/',$/m.exec(schema)?.[1]
    expect(pattern, 'the server id pattern must be readable, or this scan proves nothing').toBeDefined()
    // The pattern demands a leading alphanumeric; every statement of the rule must say so.
    expect(pattern!.replace(/^\^/, '').startsWith('[a-z0-9]'), 'the schema still starts ids with a letter or digit').toBe(true)

    const statements: Array<[string, string]> = [
      ['src/cli.ts', fs.readFileSync(path.join(root, 'src', 'cli.ts'), 'utf8')],
      ['src/cli/add.ts', fs.readFileSync(path.join(root, 'src', 'cli', 'add.ts'), 'utf8')],
      ['docs/SERVERS.md', fs.readFileSync(path.join(root, 'docs', 'SERVERS.md'), 'utf8')],
    ]
    const offenders = statements
      .flatMap(([file, source]) => source.split('\n')
        .map((line, index) => ({ file, line, index }))
        .filter(({ line }) => /lowercase letters, digits|a-z, 0-9/.test(line) && !/starting with a letter or digit/.test(line))
        .map(({ file, index }) => `${file}:${index + 1} states the id rule without its start rule`))
    expect(offenders).toEqual([])
  })
})

describe('a documented sample entry uses fields the schema has', () => {
  function entryFields(): Set<string> {
    const source = fs.readFileSync(path.join(root, 'src', 'shared', 'contracts.ts'), 'utf8')
    const start = source.indexOf('export const serverSchema = lazy(')
    expect(start, 'serverSchema must be readable, or this scan proves nothing').toBeGreaterThan(-1)
    // Up to the closing of this `lazy(...)` — the next top-level `export` after it.
    const next = source.indexOf('\nexport ', start + 10)
    const body = source.slice(start, next === -1 ? undefined : next)
    const fields = [...body.matchAll(/^\s{2}'?([a-z][A-Za-z]*)'?\??:/gm)].map(match => match[1]!)
    expect(fields.length, 'the field scan must find the entry schema, not an empty block').toBeGreaterThan(10)
    return new Set(fields)
  }

  it('uses only real entry fields in the README example', () => {
    const known = entryFields()
    /** Normalise line endings first: a `core.autocrlf` checkout gives CRLF. */
    const readme = fs.readFileSync(path.join(root, 'README.md'), 'utf8').split(/\r\n|\r|\n/).join('\n')
    /** Found by shape, not line number, so an edit above it does not break the scan. */
    const blocks = [...readme.matchAll(/```json\n([\s\S]*?)```/g)].map(match => match[1] ?? '')
    const samples = blocks.filter(block => /"id"\s*:/.test(block) && /"command"\s*:/.test(block))
    expect(samples.length, 'no entry sample found — the README example moved or changed shape').toBeGreaterThan(0)

    const offenders: string[] = []
    for (const sample of samples) {
      for (const match of sample.matchAll(/"([a-z]+)"\s*:/gi)) {
        const key = match[1]!
        if (!known.has(key))
          offenders.push(`README.md sample uses "${key}", which serverSchema does not declare`)
      }
    }
    expect(offenders).toEqual([])
  })
})
