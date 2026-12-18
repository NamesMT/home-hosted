import type { BridgeDeps } from '#src/cli/mcp'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { mcpClient, mcpClientConfig, mcpLaunch, mcpScopes, runBridge } from '#src/cli/mcp'
import { shellQuote } from '#src/helpers/shell'

/** The stdio bridge with streams and a fake panel: what a client sees on stdout, line by line. */
async function bridge(lines: unknown[], forward: BridgeDeps['forward']): Promise<Array<Record<string, any>>> {
  const input = new PassThrough()
  const output = new PassThrough()
  const written: string[] = []
  output.on('data', (chunk: Uint8Array) => written.push(String(chunk)))
  const done = runBridge({ input, output, scopes: null, version: '1.0.0', forward, downMessage: 'home-hosted is not running' })
  for (const line of lines)
    input.write(`${typeof line === 'string' ? line : JSON.stringify(line)}\n`)
  input.end()
  await done
  return written.join('').split('\n').filter(line => line.length > 0).map(line => JSON.parse(line) as Record<string, any>)
}

describe('runBridge', () => {
  it('relays the panel\'s answer and stays silent for an accepted notification', async () => {
    const answers = await bridge([
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
    ], async message => (message as { id?: number }).id === undefined
      ? { status: 202, body: null }
      : { status: 200, body: { jsonrpc: '2.0', id: 1, result: { tools: [] } } })
    expect(answers).toEqual([{ jsonrpc: '2.0', id: 1, result: { tools: [] } }])
  })

  it('answers locally while the panel is down: discovery works, a tool call says why it cannot', async () => {
    const answers = await bridge([
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_servers', arguments: {} } },
    ], async () => null)
    const byId = new Map(answers.map(answer => [answer.id, answer]))
    expect(byId.get(1)!.result.serverInfo.version).toBe('1.0.0')
    expect(byId.get(2)!.result.tools.length).toBeGreaterThan(5)
    expect(byId.get(3)!.result).toMatchObject({ isError: true })
    expect(byId.get(3)!.result.content[0].text).toContain('not running')
  })

  it('answers in the order it was asked, even when an early call is slow', async () => {
    const answers = await bridge([
      { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'start_server', arguments: { id: 'web' } } },
      '{bad',
      { jsonrpc: '2.0', id: 2, method: 'ping' },
      { jsonrpc: '2.0', id: 3, method: 'ping' },
    ], async (message) => {
      const id = (message as { id?: number }).id
      // The start takes far longer than the pings that follow it.
      if (id === 1)
        await new Promise(resolve => setTimeout(resolve, 50))
      return { status: 200, body: { jsonrpc: '2.0', id, result: { id } } }
    })
    expect(answers.map(answer => answer.id)).toEqual([1, null, 2, 3])
  })

  it('turns a refused channel and an unparsable line into JSON-RPC errors', async () => {
    const answers = await bridge(['{not json', { jsonrpc: '2.0', id: 9, method: 'tools/list' }], async () => ({ status: 403, body: { message: 'invalid token', code: 'INVALID_TOKEN' } }))
    expect(answers).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: null, error: expect.objectContaining({ code: -32700 }) }),
      expect.objectContaining({ id: 9, error: expect.objectContaining({ message: 'invalid token' }) }),
    ]))
  })
})

describe('mcpScopes and mcpLaunch', () => {
  it('keeps every paste-ready README config read-only', () => {
    const readme = fs.readFileSync(path.join(process.cwd(), 'README.md'), 'utf8')
    const examples = readme.split('\n').filter(line => line.includes('mcp --print-config'))
    expect(examples.length).toBeGreaterThan(0)
    for (const line of examples) {
      const scopes = mcpScopes(/--scope (\S+)/.exec(line)?.[1])
      expect(scopes, line).toEqual(['read', 'logs'])
    }
  })

  it('reads --scope, refusing a scope that does not exist', () => {
    expect(mcpScopes(undefined)).toBeNull()
    for (const empty of ['', '  ', ',,'])
      expect(mcpScopes(empty)).toMatchObject({ error: expect.any(String) })
    expect(mcpScopes('read, lifecycle,read')).toEqual(['read', 'lifecycle'])
    expect(mcpScopes('read,root')).toEqual({ error: expect.stringContaining('root') })
  })

  it('launches this Node and this package by absolute path, with --home only when it is not the default', () => {
    const base = { execPath: '/usr/bin/node', packageRoot: '/opt/hh', defaultHome: '/home/me/.home-hosted', scopes: null }
    expect(mcpLaunch({ ...base, home: '/home/me/.home-hosted' })).toEqual({ command: '/usr/bin/node', args: [path.join('/opt/hh', 'bin', 'home-hosted.mjs'), 'mcp'] })
    expect(mcpLaunch({ ...base, home: '/srv/panel', scopes: ['read'] }).args).toEqual([path.join('/opt/hh', 'bin', 'home-hosted.mjs'), '--home', '/srv/panel', 'mcp', '--scope', 'read'])
  })
})

/** Each client reads its own file: a `mcpServers` JSON block, or a TOML table in Codex's config. */
describe('mcpClient and mcpClientConfig', () => {
  const launch = { command: 'C:\\Program Files\\node\\node.exe', args: ['C:\\hh\\bin\\home-hosted.mjs', '--home', 'C:\\hh state', 'mcp'] }

  it('takes json by default and refuses a client it does not write for', () => {
    expect(mcpClient(undefined)).toBe('json')
    expect(mcpClient(' Codex ')).toBe('codex')
    expect(mcpClient('cursor')).toEqual({ error: expect.stringContaining('cursor') })
  })

  it('writes the mcpServers block Claude Code takes, with the one command that adds it', () => {
    const client = mcpClient('claude') as 'claude'
    const { text, isJson } = mcpClientConfig(client, launch)
    expect(isJson).toBe(true)
    const block = text.slice(0, text.indexOf('\n#'))
    expect(JSON.parse(block)).toEqual({ mcpServers: { 'home-hosted': launch } })
    // The command quotes its argument for the platform's shell (POSIX single quotes, `cmd.exe`
    // double quotes), so the assertion undoes that quoting rather than restating one platform's.
    const one = text.slice(text.indexOf('claude mcp add-json home-hosted ')).trimEnd()
    const quoted = one.slice('claude mcp add-json home-hosted '.length)
    expect(quoted).toBe(shellQuote(JSON.stringify(launch)))
    expect(text, 'the block carries no comment inside it').toMatch(/^\{\n {2}"mcpServers"/)
  })

  it('quotes the paste command, so a home carrying a quote still pastes', () => {
    const client = mcpClient('claude') as 'claude'
    const odd = { command: '/usr/bin/node', args: ['/opt/hh/bin/home-hosted.mjs', '--home', '/home/o\'brien', 'mcp'] }
    const { text } = mcpClientConfig(client, odd)
    const quoted = text.slice(text.indexOf('claude mcp add-json home-hosted ')).slice('claude mcp add-json home-hosted '.length).trim()
    // A shell runs it as written: the embedded quote is escaped for whichever shell this is, so the
    // value a shell would pass back is exactly the JSON, apostrophe and all.
    expect(quoted).toBe(shellQuote(JSON.stringify({ command: odd.command, args: odd.args })))
    const unquoted = process.platform === 'win32' ? quoted.slice(1, -1) : quoted.slice(1, -1).replaceAll(`'\\''`, `'`)
    expect(JSON.parse(unquoted).args).toContain('/home/o\'brien')
  })

  it('writes the TOML table Codex reads, escaping a Windows path so it parses', () => {
    const client = mcpClient('codex') as 'codex'
    const { text, isJson } = mcpClientConfig(client, launch)
    expect(isJson).toBe(false)
    expect(text.startsWith('[mcp_servers.home-hosted]\ncommand = "')).toBe(true)
    const lines = text.split('\n').filter(line => line.length > 0)
    expect(lines).toHaveLength(3)
    // TOML wants its backslashes doubled; undoing exactly that must give back the paths Node was launched with.
    const [, command] = lines[1]!.match(/^command = "(.*)"$/)!
    expect(command!.replaceAll('\\\\', '\\')).toBe(launch.command)
    const [, args] = lines[2]!.match(/^args = \[(.*)\]$/)!
    expect(args!.match(/"(?:[^"\\]|\\.)*"/g)!.map(quoted => quoted.slice(1, -1).replaceAll('\\\\', '\\'))).toEqual(launch.args)
  })
})
