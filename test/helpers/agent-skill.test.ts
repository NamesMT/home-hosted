import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { AGENT_SKILL_NAME, frontmatterOf, renderAgentSkill, skillMetadata } from '#src/helpers/agent-skill'
import { MCP_TOOLS } from '#src/mcp/tools'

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

  it('defines the invocation once as a shell function and preserves literal shell words', () => {
    expect(body).not.toContain('{{')
    expect(body).toContain('```sh\nhh() {\n  command HHCMD "$@"\n}\n```')
    expect(body.match(/HHCMD/g)).toHaveLength(1)
    // Every local example calls the function, not a binary or an absolute prefix.
    expect(body.match(/`hh /g)!.length).toBeGreaterThan(15)
    expect(body).not.toMatch(/(?<![\w-])HH [a-z]/)
    const command = `node /opt/hh --home '/tmp/$&'`
    expect(renderAgentSkill({ ...input, command })).toContain(`command ${command} "$@"`)
    // A fallback that starts with hh must bypass the function rather than recurse.
    expect(renderAgentSkill({ ...input, command: 'hh --home /srv/panel' })).toContain('command hh --home /srv/panel "$@"')
  })

  it('routes to real MCP tools and rules out self-enrollment before giving a local command', () => {
    const opening = body.slice(0, body.indexOf('## On this machine'))
    expect(opening).toMatch(/requested channel/i)
    expect(opening).toContain('HHOSTED_TOKEN')
    expect(opening).toMatch(/anonymous.*loopback/i)
    expect(opening).toMatch(/status.*does not/i)
    expect(opening).toMatch(/never create.*account/i)
    expect(opening).toContain('list_workspaces')
    expect(opening).toContain('workspaces[].servers[]')
    expect(opening).toContain('curl -q')
    expect(opening).toMatch(/owner.*`ls`.*`show`/)
    const names = new Set(MCP_TOOLS.map(tool => tool.name))
    for (const [, name] of body.matchAll(/`([a-z]+_[a-z]+)`/g))
      expect(names.has(name!), name).toBe(true)
  })

  it('has the user create the shared account, and pipes its credential to loopback only', () => {
    const shared = body.slice(body.indexOf('## The shared account'), body.indexOf('## On this machine'))
    expect(shared).toMatch(/ask the user/i)
    expect(shared).toMatch(/only after an explicit yes/i)
    // An agent that copies a `--yes` line has not asked: no runnable example may carry it.
    expect(shared.match(/(?<![\w-])hh[^`\n]*--yes/g)).toBeNull()
    expect(shared).toContain('hh account shared --json')
    // Every use of the secret goes straight into curl's stdin, past any proxy.
    const uses = shared.split('\n').filter(line => /(?<![\w-])hh .*--header/.test(line))
    expect(uses).toHaveLength(1)
    expect(uses[0]).toMatch(/hh account shared --header "\$\{LOCAL:\?\}" \| curl -q --noproxy '\*' .*-H @- .*\$\{LOCAL:\?\}/)
    expect(body.slice(0, body.indexOf('## The shared account'))).toContain('(#the-shared-account)')
  })

  it('leads with status, then searches the log before reading more of it', () => {
    const look = body.slice(body.indexOf('### Look first'), body.indexOf('### Act through it'))
    const order = ['status --json', 'ls --workspace', 'show <id>', 'logs <id> --search'].map(command => look.indexOf(`hh ${command}`))
    expect(order).not.toContain(-1)
    expect(order).toEqual([...order].sort((a, b) => a - b))
    expect(body).toMatch(/means running, not healthy/)
  })

  it('names only commands and flags this release has', () => {
    const cli = fs.readFileSync(path.join(process.cwd(), 'src', 'cli.ts'), 'utf8')
    const synopsis = /const SYNOPSIS: Record<string, string> = \{([\s\S]*?)\n\}/.exec(cli)?.[1] ?? ''
    const commands = new Set([...synopsis.matchAll(/^\s{2}'?([a-z][a-z-]*)'?:/gm)].map(match => match[1]!))
    expect(commands.size).toBeGreaterThan(10)

    const named = [...body.matchAll(/(?<![\w-])hh ([a-z][a-z-]*)/g)].map(match => match[1]!)
    expect(named.length).toBeGreaterThan(10)
    expect(named.filter(command => !commands.has(command))).toEqual([])
    // Only the local commands' flags are this CLI's: the remote section's `curl` is another program.
    const local = body.slice(0, body.indexOf('## Over HTTP')).split('\n').filter(line => !/\| curl /.test(line)).join('\n')
    const flags = [...new Set([...local.matchAll(/(?<![\w-])--[a-z][a-z-]*/g)].map(match => match[0]))]
    expect(flags.length).toBeGreaterThan(5)
    expect(flags.filter(flag => !cli.includes(flag))).toEqual([])
  })

  it('pairs operational advice with supported API reads and failure checks', () => {
    const api = ['API.md', 'API_REFERENCE.md'].map(name => fs.readFileSync(path.join(process.cwd(), 'docs', name), 'utf8')).join('\n')
    for (const route of ['/api/jobs', '/api/jobs/<id>/runs', '/api/ddns', '/api/proxy', '/api/backups']) {
      expect(body).toContain(`GET ${route}`)
      expect(api).toContain(route.replace('<id>', ':id'))
    }
    expect(body).toContain('/api/servers/<id>/logs?limit=')
    expect(api).toContain('/api/servers/:id/logs?limit=')
    expect(body).toContain('applyError')
    expect(body).toContain('Docker container')
  })

  it('has the user agree to what the shared account grants, and to making a service public', () => {
    expect(body).toMatch(/run any command on this machine \(`config`\) and publish\s+services \(`proxy`\)\. Only after an explicit yes/)
    expect(body).toMatch(/reachable from the LAN or the internet\*\*, tell the user\s+the address[^.]+get a yes/)
  })

  /**
   * The skill is installed on a machine, but the panel it names need not be on that machine: an agent
   * may be told to manage a panel on another host with no shell there at all. That reader needs an
   * endpoint, a safe way to present a credential, and to be told what the API cannot do.
   */
  it('teaches the remote case: a panel reached over HTTPS, with no shell on its machine', () => {
    const remote = body.slice(body.indexOf('## Over HTTP'))
    // When the local commands do not apply, and what the API cannot do.
    expect(body, 'says the local commands need the panel\'s machine').toMatch(/same machine|on this machine/i)
    const opening = remote.slice(0, remote.indexOf('```'))
    // The sentence wraps across lines, so the phrase is matched with the newline it may hold.
    expect(opening, 'says the API does not manage the panel process').toMatch(/not\s+the panel process/i)

    // A complete remote path: an HTTPS origin, and a read that needs the credential.
    expect(remote, 'names the origin as a variable').toContain('PANEL=https://')
    expect(remote, 'sends a bearer credential').toContain('Bearer')
    expect(remote, 'reads the servers').toContain('/api/servers')

    // The credential must never be put where `ps`, history or a transcript can keep it.
    expect(remote, 'the credential comes from the environment').toContain('$HHOSTED_TOKEN')
    expect(remote, 'sent on stdin, not in argv').toContain('-H @-')
    expect(remote, 'never a literal token assignment').not.toMatch(/TOKEN=['"][^'"]+['"]/)
    // The header is built from the variable, never `-H 'Authorization: Bearer hh_…'` with a value in it.
    const headers = remote.split('\n').filter(line => line.includes('Authorization: Bearer'))
    expect(headers.filter(line => /Bearer\s+(?!%s)[^'"\s]/.test(line))).toEqual([])

    // Transport: HTTPS only, and no flag that would accept an untrusted certificate.
    expect(remote, 'pins the protocol').toContain('--proto \'=https\'')
    expect(remote, 'no plain-http example').not.toMatch(/PANEL=http:/)
    // Naming the flags to forbid them is the point; an actual `curl` carrying one is the violation.
    const invocations = remote.split('\n').filter(line => /(?:^|\|\s*)curl\s/.test(line))
    expect(invocations, 'one complete pipeline, no dangling pipe or duplicate request').toHaveLength(1)
    expect(invocations[0]).toMatch(/printf .*\| curl -q .* -H @- /)
    expect(remote).not.toContain('workspace=default')
    expect(remote).not.toMatch(/^hh_api POST/m)
    expect(remote).not.toMatch(/^PANEL=https:/m)
    expect(invocations.filter(line => /--insecure|(?:^|\s)-k(?:\s|$)/.test(line))).toEqual([])

    // A health check is not an identity.
    expect(remote, 'healthz is a liveness check').toMatch(/liveness check, not proof of identity/)

    // The remote reader must not be handed the local invocation: that only works on the panel's machine.
    expect(remote).not.toContain('HHCMD')
    expect(remote).not.toMatch(/--home/)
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
