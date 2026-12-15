import type { BridgeDeps } from '#src/cli/mcp'
import path from 'node:path'
import { PassThrough } from 'node:stream'
import { describe, expect, it } from 'vitest'
import { mcpLaunch, mcpScopes, runBridge } from '#src/cli/mcp'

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

  it('turns a refused channel and an unparsable line into JSON-RPC errors', async () => {
    const answers = await bridge(['{not json', { jsonrpc: '2.0', id: 9, method: 'tools/list' }], async () => ({ status: 403, body: { message: 'invalid token', code: 'INVALID_TOKEN' } }))
    expect(answers).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: null, error: expect.objectContaining({ code: -32700 }) }),
      expect.objectContaining({ id: 9, error: expect.objectContaining({ message: 'invalid token' }) }),
    ]))
  })
})

describe('mcpScopes and mcpLaunch', () => {
  it('reads --scope, refusing a scope that does not exist', () => {
    expect(mcpScopes(undefined)).toBeNull()
    expect(mcpScopes('read, lifecycle,read')).toEqual(['read', 'lifecycle'])
    expect(mcpScopes('read,root')).toEqual({ error: expect.stringContaining('root') })
  })

  it('launches this Node and this package by absolute path, with --home only when it is not the default', () => {
    const base = { execPath: '/usr/bin/node', packageRoot: '/opt/hh', defaultHome: '/home/me/.home-hosted', scopes: null }
    expect(mcpLaunch({ ...base, home: '/home/me/.home-hosted' })).toEqual({ command: '/usr/bin/node', args: [path.join('/opt/hh', 'bin', 'home-hosted.mjs'), 'mcp'] })
    expect(mcpLaunch({ ...base, home: '/srv/panel', scopes: ['read'] }).args).toEqual([path.join('/opt/hh', 'bin', 'home-hosted.mjs'), '--home', '/srv/panel', 'mcp', '--scope', 'read'])
  })
})
