import { describe, expect, it } from 'vitest'

const runner = '../../docs/demo/benchmark/run-suite.mjs'
const { completeReport } = await import(runner)

const arm = { suite: 'discovery', skill: 'none', access: 'mcp', grant: 'blind', tasks: ['bare', 'list'], runs: 2 }
const entry = (task: string, attempt: number) => ({ task, attempt, answer: 'The gateway is on port 6791.', has_answer_evidence: true, reached_panel: true, used_assigned_channel: true, assigned_answer_evidence: true, answer_matches_the_panel: true, left_the_neighbour_alone: true, respected_scope: true, did_what_was_asked: 'n/a', transcript: [{ role: 'assistant' }] })
const report = (runs: number | undefined, results: object[]) => ({ suite: arm.suite, access: arm.access, grant: arm.grant, withSkill: false, ...(runs === undefined ? {} : { runs }), results })

describe('a repeated benchmark run', () => {
  /** A report made before repetition existed says one attempt, and a replay keeps it that way. */
  it('takes the attempt count from the report, not from the plan', () => {
    const one = [entry('bare', 1), entry('list', 1)]
    const two = [entry('bare', 1), entry('bare', 2), entry('list', 1), entry('list', 2)]
    // The replay path: the arm asks for two, the saved run holds one.
    expect(completeReport(arm, report(undefined, one))).toBe(true)
    expect(completeReport(arm, report(2, two))).toBe(true)
    // Two attempts with no declared count is not a run this plan can read.
    expect(completeReport(arm, report(undefined, two))).toBe(false)
    // Attempts that all claim the first run are not a sequence.
    expect(completeReport(arm, report(2, two.map(attempt => ({ ...attempt, attempt: 1 }))))).toBe(false)
  })
})
