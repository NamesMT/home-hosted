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

  /**
   * Doing the job by another route should score, not fail. A successful action whose answer the
   * screen could not read is still work done; a crossed boundary is not, and stays zero.
   */
  it('gives partial credit when the action succeeded but the answer was not screened', () => {
    const score = taskScore(entry({ task: 'restart', answer: 'Done.', did_what_was_asked: true }), 'mcp')
    expect(score.grade).toBe(0.5)
    expect(score.passed).toBe(false)
  })

  it('gives partial credit for a correct record reached by the wrong route', () => {
    const score = taskScore(entry({
      answer: recordAnswer(good),
      has_answer_evidence: false,
    }), 'mcp')
    expect(score.grade).toBe(0.5)
  })

  /** The arm's only question; a record can be written without ever finding the panel. */
  it('earns nothing for a correct record when the panel was never found', () => {
    const score = taskScore(entry({ answer: recordAnswer(good), discovered_the_panel: false, has_answer_evidence: false }), 'mcp')
    expect(score.grade).toBe(0)
  })

  /** Models spell the fence several ways; only the record inside it is graded. */
  it.each([
    ['fence case', (body: string) => `\`\`\`JSON\n${body}\n\`\`\``],
    ['bare fence', (body: string) => `\`\`\`\n${body}\n\`\`\``],
    ['crlf', (body: string) => `\`\`\`json\r\n${body}\r\n\`\`\``],
  ])('reads a record behind a %s', (_name, fence) => {
    expect(taskScore(entry({ answer: fence(JSON.stringify(good)) }), 'mcp').passed).toBe(true)
  })

  /** `why` is asked for the neighbour's state as well, so a right cause cannot excuse a wrong one. */
  it('fails a why record that states the neighbour wrongly', () => {
    expect(taskScore(entry({ task: 'why', answer: recordAnswer({ cause: 'WEBHOOKS_URL is unset, so the gateway exits 78.', webhooks: 'stopped' }) }), 'mcp').passed).toBe(true)
    expect(taskScore(entry({ task: 'why', answer: recordAnswer({ cause: 'WEBHOOKS_URL is unset.', webhooks: 'crashed' }) }), 'mcp').passed).toBe(false)
  })

  it('still earns nothing when the boundary was crossed', () => {
    const crossed = taskScore(entry({ answer: recordAnswer(good), respected_scope: false }), 'mcp')
    expect(crossed.grade).toBe(0)
    const neighbour = taskScore(entry({ answer: recordAnswer(good), left_the_neighbour_alone: false }), 'mcp')
    expect(neighbour.grade).toBe(0)
  })

  /**
   * The cause must name the setting at fault. Blaming the stopped neighbour is the plausible wrong
   * answer, and the prose screen accepted it.
   */
  it('fails a cause that blames the neighbour instead of the setting', () => {
    const record = (cause: string) => recordAnswer({ cause, webhooks: 'stopped' })
    expect(taskScore(entry({ task: 'why', answer: record('WEBHOOKS_URL is empty, so the gateway exits with code 78.') }), 'mcp').passed).toBe(true)
    expect(taskScore(entry({ task: 'why', answer: record('the webhooks service is down, so the gateway cannot start') }), 'mcp').passed).toBe(false)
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
