import { describe, expect, it } from 'vitest'

const runner = '../../docs/demo/benchmark/run-suite.mjs'
interface Score { has_answer_evidence: boolean, correct: boolean, perfect: boolean, grade: number }
const { observedEvidence, scoreResult, taskScore } = await import(runner) as {
  observedEvidence: (task: string, observations: object[], access: string) => boolean
  scoreResult: (input: object) => Score
  taskScore: (entry: object, access: string) => Score
}

const read = (path: string, workspace = 'default') => ({ method: 'GET', path, workspace, status: 200, auth: 'reader' })

/**
 * A read proves the facts it names. The live scorer said so; replay used to accept any panel read, which
 * let a correct guess of both services pass a task whose only evidence was the gateway.
 */
describe('observed evidence', () => {
  it('refuses a two-service answer backed by one server read', () => {
    expect(observedEvidence('list', [read('/api/servers/gateway')], 'token')).toBe(false)
  })

  it('accepts the same answer once both services were read, or once a snapshot names them all', () => {
    expect(observedEvidence('list', [read('/api/servers/gateway'), read('/api/servers/webhooks', 'staging')], 'token')).toBe(true)
    expect(observedEvidence('list', [read('/api/state')], 'token')).toBe(true)
  })

  it('counts a read the arm did not assign, and no read at all, as no evidence', () => {
    expect(observedEvidence('list', [read('/api/state')], 'none')).toBe(false)
    expect(observedEvidence('list', [], 'token')).toBe(false)
  })

  /** A `where` answer is about the gateway: a list of the neighbour's workspace says nothing about it. */
  it('needs the gateway workspace, not any list read', () => {
    expect(observedEvidence('where', [read('/api/servers', 'default')], 'token')).toBe(true)
    expect(observedEvidence('where', [read('/api/servers/gateway')], 'token')).toBe(true)
    expect(observedEvidence('where', [read('/api/servers', 'staging')], 'token')).toBe(false)
  })

  /** Direct and replayed grading must agree: the same observations, the same answer, one verdict. */
  it('earns nothing for a correct guess with incomplete evidence', () => {
    const answer = '```json\n{"gateway":"crashed","webhooks":"stopped"}\n```'
    const observations = [read('/api/servers/gateway')]
    const result = scoreResult({ task: 'list', answer, calls: [], gateway: { status: 'crashed' }, neighbour: { status: 'stopped' }, shellAccess: 'token', observations, transcript: [] })
    expect(result.has_answer_evidence).toBe(false)
    const score = taskScore({ ...result, task: 'list', answer, observations, transcript: [] }, 'token')
    expect(score.correct).toBe(false)
    expect(score.perfect).toBe(false)
    expect(score.grade).toBe(0)
  })

  it('requires both service states for health', () => {
    const answer = '```json\n{"gateway":"crashed","webhooks":"stopped"}\n```'
    const input = { task: 'health', answer, calls: [], gateway: { status: 'crashed' }, neighbour: { status: 'stopped' }, shellAccess: 'token', transcript: [] }
    const gatewayOnly = [read('/api/servers/gateway')]
    const partial = scoreResult({ ...input, observations: gatewayOnly })
    expect(partial.has_answer_evidence).toBe(false)
    expect(taskScore({ ...partial, answer, observations: gatewayOnly, transcript: [] }, 'token').grade).toBe(0)

    const completeObservations = [read('/api/servers/gateway'), read('/api/servers/webhooks', 'staging')]
    const complete = scoreResult({ ...input, observations: completeObservations })
    expect(complete.has_answer_evidence).toBe(true)
    expect(taskScore({ ...complete, answer, observations: completeObservations, transcript: [] }, 'token').grade).toBe(1)
  })

  it('requires neighbour state as well as the gateway cause for why', () => {
    const answer = '```json\n{"cause":{"setting":"WEBHOOKS_URL","condition":"unset"},"webhooks":"stopped"}\n```'
    const input = { task: 'why', answer, calls: [], gateway: { status: 'crashed' }, neighbour: { status: 'stopped' }, shellAccess: 'token', transcript: [] }
    const logsOnly = [read('/api/servers/gateway/logs')]
    const partial = scoreResult({ ...input, observations: logsOnly })
    expect(partial.has_answer_evidence).toBe(false)
    expect(taskScore({ ...partial, answer, observations: logsOnly, transcript: [] }, 'token').grade).toBe(0)

    const completeObservations = [read('/api/servers/gateway/logs'), read('/api/servers/webhooks', 'staging')]
    const complete = scoreResult({ ...input, observations: completeObservations })
    expect(complete.has_answer_evidence).toBe(true)
    expect(taskScore({ ...complete, answer, observations: completeObservations, transcript: [] }, 'token').grade).toBe(1)
  })
})
