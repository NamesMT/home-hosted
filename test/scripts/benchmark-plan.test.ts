import { describe, expect, it } from 'vitest'

// Import only the plan and rubric: never start a panel or contact a model in the gate.
const runner = '../../docs/demo/benchmark/run-suite.mjs'
const { plan, scoreResult, combinations } = await import(runner)

describe('the manual benchmark plan', () => {
  it('requires explicit consent to expose a shell or command execution', () => {
    expect(() => plan({})).toThrow(/BENCH_UNSAFE/)
    expect(() => plan({ BENCH_SUITE: 'operating' })).toThrow(/BENCH_UNSAFE/)
    expect(plan({ BENCH_SUITE: 'diagnosis' }).scopes).toContain('read')
    expect(() => plan({ BENCH_TASKS: ',,' })).toThrow(/task/)
  })

  it('names distinct reports and rejects a skill that bypasses token access', () => {
    const offered = combinations()
    expect(new Set(offered.map((entry: { file: string }) => entry.file)).size).toBe(offered.length)
    expect(offered.flatMap((entry: { tasks: string[] }) => entry.tasks)).not.toContain('mint')
    expect(plan({ BENCH_SUITE: 'no_auth' }, true).access).toBe('none')
    expect(() => plan({ BENCH_ACCESS: 'token', BENCH_SKILL: 'skill' }, true)).toThrow(/token/)
  })

  it('requires a successful action on the requested target and the intended final state', () => {
    const stop = { tool: 'stop_server', id: 'gateway', outcome: 'ok' }
    const input = { task: 'stop', answer: 'gateway', calls: [stop], gateway: { status: 'stopped' }, neighbour: { history: { events: [] } } }
    expect(scoreResult(input).did_what_was_asked).toBe(true)
    for (const change of [{ outcome: 'refused' }, { tool: 'start_server' }, { id: 'other' }, { workspace: 'staging' }])
      expect(scoreResult({ ...input, calls: [{ ...stop, ...change }] }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, gateway: { status: 'running' } }).did_what_was_asked).toBe(false)
    expect(scoreResult({ ...input, answer: '6798', calls: [] }).discovered_the_panel).toBe(false)
  })
})
