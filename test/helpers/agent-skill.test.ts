import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { AGENT_SKILL_NAME, frontmatterOf, renderAgentSkill, skillMetadata } from '#src/helpers/agent-skill'

/**
 * The frontmatter is the contract with every client that reads skills, and a parse failure is
 * silent: the client skips the skill and nothing in the panel notices. The body is a doc fact that
 * also lives in code, so its commands and flags are compared with `src/cli.ts`.
 */
const input = { version: '1.2.3', command: 'HHCMD', home: '/srv/panel' }
const content = renderAgentSkill(input)
const frontmatter = frontmatterOf(content)!
const body = content.slice(content.indexOf('\n---', 3) + 4)

function field(name: string): string {
  const line = frontmatter.split('\n').find(entry => entry.startsWith(`${name}: `))
  expect(line, name).toBeDefined()
  return line!.slice(name.length + 2)
}

describe('renderAgentSkill', () => {
  it('names the folder and the frontmatter identically, within the spec\'s name rules', () => {
    expect(field('name')).toBe(AGENT_SKILL_NAME)
    expect(AGENT_SKILL_NAME).toMatch(/^[a-z0-9](?:[a-z0-9]|-(?!-))*[a-z0-9]$/)
    expect(AGENT_SKILL_NAME.length).toBeLessThanOrEqual(64)
  })

  it('quotes the description, which carries `: `, and keeps it under the 1024-character ceiling', () => {
    const raw = field('description')
    expect(raw).toMatch(/^".*"$/)
    const value = JSON.parse(raw) as string
    expect(value).toContain('home-hosted')
    expect(value.length).toBeLessThanOrEqual(1024)
  })

  it('grants no tools: a third-party skill must not widen what an agent may run unasked', () => {
    expect(frontmatter).not.toMatch(/^allowed-tools:/m)
  })

  it('records the release and the panel home, and reads both back', () => {
    expect(skillMetadata(content, 'version')).toBe('1.2.3')
    expect(skillMetadata(content, 'home')).toBe('/srv/panel')
    // A Windows home round-trips through the JSON escape of its backslashes.
    const windows = renderAgentSkill({ ...input, home: 'C:\\Users\\me\\.home-hosted' })
    expect(skillMetadata(windows, 'home')).toBe('C:\\Users\\me\\.home-hosted')
  })

  it('writes every command with the invocation that reaches this panel', () => {
    expect(body).not.toContain('{{')
    expect(body).toContain('```sh\nHHCMD\n```')
    expect(body).not.toMatch(/`hh /)
    expect(body.match(/HHCMD \w/g)!.length).toBeGreaterThan(10)
  })

  it('names only commands and flags this release has', () => {
    const cli = fs.readFileSync(path.join(process.cwd(), 'src', 'cli.ts'), 'utf8')
    const synopsis = /const SYNOPSIS: Record<string, string> = \{([\s\S]*?)\n\}/.exec(cli)?.[1] ?? ''
    const commands = new Set([...synopsis.matchAll(/^\s{2}'?([a-z][a-z-]*)'?:/gm)].map(match => match[1]!))
    expect(commands.size).toBeGreaterThan(10)

    const named = [...body.matchAll(/HHCMD ([a-z][a-z-]*)/g)].map(match => match[1]!)
    expect(named.filter(command => !commands.has(command))).toEqual([])
    const flags = [...new Set([...body.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map(match => match[0]))]
    expect(flags.length).toBeGreaterThan(5)
    expect(flags.filter(flag => !cli.includes(flag))).toEqual([])
  })

  it('pairs operational advice with supported API reads and failure checks', () => {
    const api = fs.readFileSync(path.join(process.cwd(), 'docs', 'API.md'), 'utf8')
    for (const route of ['/api/jobs', '/api/jobs/<id>/runs', '/api/ddns', '/api/proxy', '/api/backups']) {
      expect(body).toContain(`GET ${route}`)
      expect(api).toContain(route.replace('<id>', ':id'))
    }
    expect(body).toContain('applyError')
    expect(body).toContain('Docker container')
  })

  it('is one deterministic document ending in a single newline', () => {
    expect(content.endsWith('\n')).toBe(true)
    expect(content.endsWith('\n\n')).toBe(false)
    expect(renderAgentSkill(input)).toBe(content)
  })
})

describe('skillMetadata', () => {
  it('tolerates the shapes a hand edit leaves behind', () => {
    for (const text of [
      '---\nname: x\nmetadata:\n  version: 9.9.9\n---\n',
      '---\nname: x\nmetadata:\n  version: "9.9.9"\n---\n',
      '---\nname: x\nmetadata:\n  version: \'9.9.9\'\n---\n',
      '---\nname: x\nmetadata:\n\tversion: 9.9.9\n---\n',
      '---\nname: x\nmetadata:\n    version: "9.9.9\n---\n',
      '\uFEFF---\r\nname: x\r\nmetadata:\r\n  version: 9.9.9\r\n---\r\n',
    ])
      expect(skillMetadata(text, 'version'), JSON.stringify(text)).toBe('9.9.9')
  })

  it('returns null rather than guessing', () => {
    for (const text of [
      '',
      '# just markdown\n',
      '---\nname: x\n---\n',
      '---\nname: x\nversion: 1.2.3\n---\n', // top level, not metadata
      '---\nname: x\n---\nmetadata:\n  version: 1.0.0\n', // in the body
      '---\nname: x\nmetadata:\n  version: ""\n---\n',
      '---\nname: x\nmetadata:\n  version:\n---\n',
    ])
      expect(skillMetadata(text, 'version'), JSON.stringify(text)).toBeNull()
  })

  it('stays linear on a hostile frontmatter', () => {
    const hostile = `---\nname: x\nmetadata:\n  version:${' '.repeat(50_000)}"unterminated\n---\n`
    const started = performance.now()
    expect(skillMetadata(hostile, 'version')).toBe('unterminated')
    expect(performance.now() - started).toBeLessThan(250)
  })
})
