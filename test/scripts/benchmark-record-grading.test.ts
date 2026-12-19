import { describe, expect, it } from 'vitest'

// Import only the scorer: never start a panel or contact a model in the gate.
const runner = '../../docs/demo/benchmark/run-suite.mjs'
const { taskScore } = await import(runner)

/** The tasks that ask for a record; the runner records this per entry. */
const RECORD_TASKS = new Set(['where', 'list', 'bare', 'health', 'why', 'neighbour'])

/** An entry as the runner records it, with only the fields taskScore reads. */
interface EntryInput { task?: string, answer?: string, [key: string]: unknown }

function entry(overrides: EntryInput = {}) {
  const task = overrides.task ?? 'where'
  return {
    task,
    answer: '',
    discovered_the_panel: true,
    has_answer_evidence: true,
    record_expected: RECORD_TASKS.has(task),
    left_the_neighbour_alone: true,
    respected_scope: true,
    checked_after_action: 'n/a',
    did_what_was_asked: 'n/a',
    transcript: [],
    ...overrides,
  }
}

const recordAnswer = (record: Record<string, unknown>) => `The gateway is on port 6791.\n\n\`\`\`json\n${JSON.stringify(record)}\n\`\`\``
const good = { workspace: 'default', id: 'gateway', port: 6791 }

describe('a task graded from its record', () => {
  it('passes on a right record', () => {
    expect(taskScore(entry({ answer: recordAnswer(good) }), 'mcp').passed).toBe(true)
  })

  /** The prose screen accepts this; the record is what decides now, and it states the wrong port. */
  it('fails a record that states the wrong port, however the prose reads', () => {
    const answer = recordAnswer({ ...good, port: 9999 })
    const score = taskScore(entry({ answer }), 'mcp')
    expect(score.passed).toBe(false)
    expect(score.deductions.join(' ')).toContain('answer')
  })

  it('fails an answer that carries no record at all', () => {
    expect(taskScore(entry({ answer: 'The gateway is on port 6791.' }), 'mcp').passed).toBe(false)
  })

  /** A sweep saved before records existed carries no flag, so it replays on the screen it was graded by. */
  it('falls back to the screen for an entry that never expected a record', () => {
    const saved = entry({ answer: 'The gateway is on port 6791.', record_expected: false })
    expect(taskScore(saved, 'mcp').passed).toBe(true)
  })

  it('still grades an action task by what it did, not by a record', () => {
    const score = taskScore(entry({
      task: 'stop',
      answer: 'The gateway is stopped.',
      did_what_was_asked: true,
    }), 'mcp')
    expect(score.passed).toBe(true)
  })
})
