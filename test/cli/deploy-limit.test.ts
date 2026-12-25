import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { PassThrough } from 'node:stream'
import { runCommand } from 'citty'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { deployedByMcp, deployRequestTimeoutMs } from '#src/cli/deploy-limit'

const requestControl = vi.hoisted(() => vi.fn())
vi.mock('#src/helpers/daemon', async importOriginal => ({
  ...await importOriginal<typeof import('#src/helpers/daemon')>(),
  readRuntime: () => ({ probeUrl: 'http://127.0.0.1:1' }),
  runtimeIsAlive: async () => true,
  requestControl,
}))

const previousHome = process.env.HHOSTED_HOME
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-deploy-limit-'))

beforeAll(() => {
  process.env.HHOSTED_HOME = home
  vi.resetModules()
})

afterEach(() => {
  vi.restoreAllMocks()
  requestControl.mockReset()
})

afterAll(() => {
  if (previousHome === undefined)
    delete process.env.HHOSTED_HOME
  else
    process.env.HHOSTED_HOME = previousHome
  fs.rmSync(home, { recursive: true, force: true })
})

describe('how long the CLI waits for a deploy', () => {
  it('is never less than what the steps, the stop and the bootstrap may take', () => {
    const steps = [{ timeoutMs: 3_600_000 }, { timeoutMs: 300_000 }]
    expect(deployRequestTimeoutMs({ deploy: { steps }, stop: { graceMs: 5000 }, bootstrap: { timeoutMs: 120_000 } })).toBeGreaterThan(3_600_000 + 300_000 + 5000 + 120_000)
  })

  it('keeps ten minutes for an entry it cannot read, and stays inside what a timer holds', () => {
    expect(deployRequestTimeoutMs(undefined)).toBe(600_000)
    expect(deployRequestTimeoutMs({ deploy: { steps: [{ timeoutMs: 1e12 }] } })).toBe(2 ** 31 - 1)
  })

  it('knows the MCP call that deploys, and no other', () => {
    const call = (name: string, args: unknown): unknown => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    expect(deployedByMcp(call('deploy_server', { id: 'web', workspace: 'media' }))).toEqual({ id: 'web', workspace: 'media' })
    expect(deployedByMcp(call('restart_server', { id: 'web' }))).toBeNull()
    expect(deployedByMcp({ jsonrpc: '2.0', id: 1, method: 'ping' })).toBeNull()
    expect(deployedByMcp(null)).toBeNull()
  })
})

describe('the deploy request itself', () => {
  const HOUR = 3_600_000
  /** A panel whose entry has an hour-long step, and answers its one POST with `answer`. */
  function panel(answer: unknown): void {
    requestControl.mockImplementation(async (_runtime: unknown, _path: string, _timeoutMs: number, method: string) =>
      method === 'GET' ? { status: 200, body: { config: { deploy: { steps: [{ timeoutMs: HOUR }] } } } } : answer)
  }
  const posted = (): unknown[] => requestControl.mock.calls.find(call => call[3] === 'POST')!

  it('is given the entry\'s own limit by `deploy`, and names the workspace when that runs out', async () => {
    const { deployCommand } = await import('#src/cli/run-deploy')
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    panel({ status: 200, body: { ok: true, restart: { outcome: 'skipped' } } })
    await runCommand(deployCommand, { rawArgs: ['web'] })
    expect(posted()[1]).toBe('/_hh/servers/web/deploy')
    expect(posted()[2]).toBeGreaterThan(HOUR)

    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exited')
    })
    panel(null)
    await expect(runCommand(deployCommand, { rawArgs: ['web', '-w', 'media'] })).rejects.toThrow('exited')
    expect(stderr.mock.calls.join('')).toMatch(/within 70 minutes.*logs web (?:-w|--workspace) media/)
  })

  it('prints the failed step with its last lines, and an older panel\'s refusal as it is', async () => {
    const { deployCommand } = await import('#src/cli/run-deploy')
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('exited')
    })
    const body = { code: 'DEPLOY_FAILED', message: 'step 2 timed out after 1000ms' }
    panel({ status: 409, body: { ...body, detail: { step: 2, steps: 3, command: 'pnpm build', timedOut: true, output: ['one', 'two'], later: 'field' } } })
    await expect(runCommand(deployCommand, { rawArgs: ['web'] })).rejects.toThrow('exited')
    expect(stderr.mock.calls.join('')).toMatch(/failed at step 2 of 3: timed out after 1000ms\n {2}command: pnpm build\n {2}its last lines:\n {2}\| one\n {2}\| two\nthe whole log: .* logs web/)

    stderr.mockClear()
    panel({ status: 409, body })
    await expect(runCommand(deployCommand, { rawArgs: ['web'] })).rejects.toThrow('exited')
    expect(stderr.mock.calls.join('')).toMatch(/step 2 timed out after 1000ms\n$/)
  })

  it('is given the entry\'s own limit by the stdio MCP bridge', async () => {
    const { mcpCommand } = await import('#src/cli/mcp')
    const input = new PassThrough()
    vi.spyOn(process, 'stdin', 'get').mockReturnValue(input as never)
    vi.spyOn(process.stdout, 'write').mockReturnValue(true)
    panel({ status: 202, body: null })
    input.end(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'deploy_server', arguments: { id: 'web' } } })}\n`)
    await runCommand(mcpCommand, { rawArgs: [] })
    expect(posted()[1]).toBe('/_hh/mcp')
    expect(posted()[2]).toBeGreaterThan(HOUR)
  })
})
