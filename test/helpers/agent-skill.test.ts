import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { AGENT_SKILL_NAME, frontmatterOf, renderAgentSkill, skillMetadata } from '#src/helpers/agent-skill'
import { MCP_TOOLS } from '#src/mcp/tools'

/**
 * The frontmatter is the contract with every client that reads skills, and a parse failure is
 * silent: the client skips the skill and nothing in the panel notices. The body names commands, flags,
 * tools and routes, so each is compared with the code or its generated reference.
 */
const input = { version: '1.2.3', command: 'HHCMD', home: '/srv/panel', docs: '/opt/hh/docs' }
const content = renderAgentSkill(input)
const frontmatter = frontmatterOf(content)!
const body = content.slice(content.indexOf('\n---', 3) + 4)

function field(name: string): string {
  const line = frontmatter.split('\n').find(entry => entry.startsWith(`${name}: `))
  expect(line, name).toBeDefined()
  return line!.slice(name.length + 2)
}

describe('renderAgentSkill', () => {
  it('points at the docs of this install, and names only files that are there', () => {
    expect(body).toContain('`/opt/hh/docs`')
    const named = [...body.matchAll(/`([A-Z_]+\.md)`/g)].map(match => match[1]!)
    expect(named.length).toBeGreaterThan(8)
    expect(named.filter(name => !fs.existsSync(path.join(import.meta.dirname, '../../docs', name)))).toEqual([])
  })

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

  it('defines `hh` once with the exact invocation, and not at all when `hh` alone is enough', () => {
    expect(body).not.toContain('{{')
    expect(body).toContain('```sh\nhh() { command HHCMD "$@"; }\n```')
    expect(body.match(/HHCMD/g)).toHaveLength(1)
    // `$&` is a replacement pattern to `String.replace`: the path must survive it.
    const command = `node /opt/hh --home '/tmp/$&'`
    expect(renderAgentSkill({ ...input, command })).toContain(`command ${command} "$@"`)
    // `command` keeps a program that is itself called `hh` from calling the function again.
    expect(renderAgentSkill({ ...input, command: 'hh --home /srv/panel' })).toContain('command hh --home /srv/panel "$@"')
    expect(renderAgentSkill({ ...input, command: 'hh' })).not.toContain('hh()')
  })

  it('names only MCP tools this release has', () => {
    const names = new Set(MCP_TOOLS.map(tool => tool.name))
    const named = [...body.matchAll(/`([a-z]+_[a-z]+)`/g)].map(match => match[1]!)
    expect(named.length).toBeGreaterThan(0)
    expect(named.filter(name => !names.has(name))).toEqual([])
  })

  it('names only commands and flags this release has', () => {
    const cli = fs.readFileSync(path.join(process.cwd(), 'src', 'cli.ts'), 'utf8')
    const synopsis = /const SYNOPSIS: Record<string, string> = \{([\s\S]*?)\n\}/.exec(cli)?.[1] ?? ''
    const commands = new Set([...synopsis.matchAll(/^\s{2}'?([a-z][a-z-]*)'?:/gm)].map(match => match[1]!))
    expect(commands.size).toBeGreaterThan(10)

    const named = [...body.matchAll(/(?<![\w-])hh ([a-z][a-z-]*)/g)].map(match => match[1]!)
    expect(named.length).toBeGreaterThan(10)
    expect(named.filter(command => !commands.has(command))).toEqual([])
    // After `## Over HTTP`, the flags are curl's.
    const flags = [...new Set([...body.slice(0, body.indexOf('## Over HTTP')).matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map(match => match[0]))]
    expect(flags.length).toBeGreaterThan(5)
    expect(flags.filter(flag => !cli.includes(flag))).toEqual([])
  })

  it('names only API routes this release has, with their methods', () => {
    const reference = fs.readFileSync(path.join(process.cwd(), 'docs', 'API_REFERENCE.md'), 'utf8')
    const named = [...body.matchAll(/`(GET|POST|PATCH|DELETE) (\/api\/[^`?]*)/g)].map(match => `${match[1]} ${match[2]!.replaceAll('<id>', ':id')}`)
    expect(named.length).toBeGreaterThan(10)
    expect(named.filter(route => !reference.includes(`\`${route}\``))).toEqual([])
    for (const action of ['start', 'stop', 'restart', 'deploy'])
      expect(reference).toContain(`\`POST /api/servers/:id/${action}\``)
  })

  it('shows request bodies the API accepts', async () => {
    const { jobCreateSchema, serverCreateSchema, serverPatchSchema } = await import('#src/shared/contracts')
    const examples = [...body.matchAll(/`(PATCH|POST) (\/api\/\S+)` with `(\{.*?\})` \|/g)]
    const schemas = { 'PATCH /api/servers/<id>': serverPatchSchema, 'POST /api/servers': serverCreateSchema, 'POST /api/jobs': jobCreateSchema }
    expect(examples.map(match => `${match[1]} ${match[2]}`).sort()).toEqual(Object.keys(schemas).sort())
    for (const [, method, route, json] of examples)
      expect(schemas[`${method} ${route}` as keyof typeof schemas](JSON.parse(json!)), route).not.toBeInstanceOf(type.errors)
  })

  it('keeps every credential out of argv, on HTTPS, and shows no example that skips a question', () => {
    const helper = body.split('\n').filter(line => /\| curl\s/.test(line))
    expect(helper).toHaveLength(1)
    expect(helper[0]).toMatch(/^\s*printf 'Authorization: Bearer %s\\n' "\$\{HHOSTED_TOKEN:\?\}" \| curl -q --proto '=https' .*-H @- /)
    expect(helper[0]).not.toMatch(/--insecure|\s-k\s/)
    expect(body).not.toMatch(/account shared[^`\n]*--(?:yes|create|rotate)/)
    expect(body).not.toMatch(/account create/)
  })

  it('is one deterministic document ending in a single newline', () => {
    expect(content.endsWith('\n')).toBe(true)
    expect(content.endsWith('\n\n')).toBe(false)
    expect(renderAgentSkill(input)).toBe(content)
  })

  it('renders a valid compact DSH profile whose referenced CLI commands exist', () => {
    const dsh = renderAgentSkill(input, true)
    expect(skillMetadata(dsh, 'profile')).toBe('dsh')
    expect(skillMetadata(dsh, 'version')).toBe('1.2.3')
    expect(dsh).toContain('home_hosted_cli')
    const cli = fs.readFileSync(path.join(process.cwd(), 'src', 'cli.ts'), 'utf8')
    const synopsis = /const SYNOPSIS: Record<string, string> = \{([\s\S]*?)\n\}/.exec(cli)?.[1] ?? ''
    const commands = new Set([...synopsis.matchAll(/^\s{2}'?([a-z][a-z-]*)'?:/gm)].map(match => match[1]!))
    // `panels` is DSH's own virtual subcommand over its panel inventory.
    commands.add('panels')
    const dshCommands = [...dsh.matchAll(/\["([a-z][a-z-]*)"/g)].map(match => match[1]!)
    expect(dshCommands.length).toBeGreaterThan(5)
    expect(dshCommands.filter(command => !commands.has(command))).toEqual([])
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
