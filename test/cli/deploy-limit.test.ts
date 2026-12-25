import { describe, expect, it } from 'vitest'
import { deployedByMcp, deployRequestTimeoutMs } from '#src/cli/deploy-limit'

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
