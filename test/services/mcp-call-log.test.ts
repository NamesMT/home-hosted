import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatCall, McpCallLog } from '#src/services/mcp-call-log'

const files: string[] = []
afterEach(() => {
  for (const file of files.splice(0))
    fs.rmSync(path.dirname(file), { recursive: true, force: true })
})

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(process.env.HHOSTED_HOME!, 'mcp-calls-'))
  files.push(path.join(dir, 'mcp-calls.ndjson'))
  return path.join(dir, 'mcp-calls.ndjson')
}

describe('the MCP call log', () => {
  it('appends one JSON line per call, in a fixed key order', () => {
    const file = scratch()
    const log = new McpCallLog({ file })
    log.append({ via: 'token', account: 'agent', tool: 'get_server', workspace: 'default', id: 'web', outcome: 'ok', durationMs: 3, at: '2026-01-01T00:00:00.000Z' })
    log.append({ via: 'local', tool: 'list_servers', outcome: 'refused', code: 'TOKEN_SCOPE', durationMs: 0, at: '2026-01-01T00:00:01.000Z' })

    const [first, second] = fs.readFileSync(file, 'utf8').trim().split('\n')
    expect(JSON.parse(first!)).toEqual({ at: '2026-01-01T00:00:00.000Z', via: 'token', account: 'agent', tool: 'get_server', workspace: 'default', id: 'web', outcome: 'ok', durationMs: 3 })
    expect(second).toContain('"code":"TOKEN_SCOPE"')
    expect(Object.keys(JSON.parse(second!))).toEqual(['at', 'via', 'tool', 'outcome', 'code', 'durationMs'])
  })

  it('keeps the file to its owner', () => {
    const file = scratch()
    new McpCallLog({ file }).append({ via: 'local', tool: 'list_servers', outcome: 'ok', durationMs: 1 })
    if (process.platform !== 'win32')
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)
  })

  it('refuses to write an identifier that is not one', () => {
    const file = scratch()
    new McpCallLog({ file }).append({ via: 'token', account: 'agent\nforged: true', tool: 'get_server', id: 'web; rm -rf /', outcome: 'ok', durationMs: 1 })
    const line = JSON.parse(fs.readFileSync(file, 'utf8').trim()) as Record<string, unknown>
    expect(line).not.toHaveProperty('account')
    expect(line).not.toHaveProperty('id')
  })

  it('never writes a credential that was passed where an id belongs', () => {
    const file = scratch()
    const secret = `hh_${'A'.repeat(43)}`
    new McpCallLog({ file }).append({ via: 'token', account: secret, tool: 'get_server', id: secret, workspace: secret, outcome: 'refused', durationMs: 1 })
    const line = JSON.parse(fs.readFileSync(file, 'utf8').trim()) as Record<string, unknown>
    for (const key of ['account', 'id', 'workspace'])
      expect(line, key).not.toHaveProperty(key)
    expect(fs.readFileSync(file, 'utf8')).not.toContain('hh_')
  })

  it('never fails the call it records: a write error is reported, not thrown', () => {
    const onError = vi.fn()
    // A file where a directory must be: creating the log's directory fails, on every platform.
    const blocker = path.join(process.env.HHOSTED_HOME!, `mcp-blocked-${Math.random().toString(36).slice(2, 8)}`)
    fs.writeFileSync(blocker, 'not a directory')
    const log = new McpCallLog({ file: path.join(blocker, 'mcp-calls.ndjson'), onError })
    expect(() => log.append({ via: 'local', tool: 'list_servers', outcome: 'ok', durationMs: 1 })).not.toThrow()
    expect(onError).toHaveBeenCalled()
    fs.rmSync(blocker, { force: true })
  })

  it('formats a record as one line without a trailing blank', () => {
    const line = formatCall({ at: '2026-01-01T00:00:00.000Z', via: 'unarmed', tool: 'list_jobs', outcome: 'ok', durationMs: 2 })
    expect(line.endsWith('\n')).toBe(true)
    expect(line.trim().split('\n')).toHaveLength(1)
  })
})
