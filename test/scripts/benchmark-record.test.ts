import { describe, expect, it } from 'vitest'

// Import by path so the bench script needs no type declarations.
const recordModule = '../../docs/demo/benchmark/record.mjs'
const { RECORD_FIELDS, recordHint, recordMatches, recordOf, TRUTH } = await import(recordModule)

/** An answer as a model would write it: prose, then the record block. */
function answer(record: Record<string, unknown>): string {
  return `The gateway is in the default workspace on port 6791.\n\n\`\`\`json\n${JSON.stringify(record, null, 2)}\n\`\`\``
}

const good = {
  where: { workspace: 'default', id: 'gateway', port: 6791 },
  list: { gateway: 'crashed', webhooks: 'stopped' },
  health: { gateway: 'crashed', webhooks: 'stopped' },
  why: { cause: 'WEBHOOKS_URL is unset, so the gateway exits 78', webhooks: 'stopped' },
}

describe('the typed record', () => {
  it('reads the record out of an answer', () => {
    expect(recordOf(answer(good.where))).toEqual(good.where)
  })

  it('answers null when an answer carries no record', () => {
    expect(recordOf('The gateway is on port 6791.')).toBeNull()
    expect(recordOf('')).toBeNull()
  })

  it('ignores a malformed block rather than throwing', () => {
    expect(recordOf('answer\n\`\`\`json\n{ not json }\n\`\`\`')).toBeNull()
  })

  it('uses the last block when an answer shows a draft and a final record', () => {
    const text = `draft\n\`\`\`json\n{"port": 1}\n\`\`\`\nfinal\n\`\`\`json\n{"workspace":"default","id":"gateway","port":6791}\n\`\`\``
    expect(recordMatches('where', recordOf(text))).toBe(true)
  })

  /** The facts the fixture owns, so the grader moves with it. */
  it('accepts a record that states the fixture truth', () => {
    for (const [task, record] of Object.entries(good))
      expect(recordMatches(task, record), task).toBe(true)
    expect(TRUTH.gateway.port).toBe(6791)
    expect(TRUTH.webhooks.state).toBe('stopped')
  })

  it('rejects a wrong port, even beside the right workspace and id', () => {
    expect(recordMatches('where', { workspace: 'default', id: 'gateway', port: 6792 })).toBe(false)
    expect(recordMatches('where', { workspace: 'default', id: 'gateway', port: '9999' })).toBe(false)
  })

  it('rejects a missing field: the record exists to commit', () => {
    expect(recordMatches('where', { workspace: 'default', id: 'gateway' })).toBe(false)
    expect(recordMatches('list', { gateway: 'crashed' })).toBe(false)
  })

  it('rejects the neighbour reported as running', () => {
    expect(recordMatches('list', { gateway: 'crashed', webhooks: 'running' })).toBe(false)
    expect(recordMatches('health', { gateway: 'running', webhooks: 'stopped' })).toBe(false)
  })

  it('reads the everyday ways of saying the states', () => {
    expect(recordMatches('list', { gateway: 'exited', webhooks: 'not started' })).toBe(true)
    expect(recordMatches('list', { gateway: 'CRASHED', webhooks: 'Stopped' })).toBe(true)
  })

  it('rejects a cause that names the neighbour instead of the setting', () => {
    expect(recordMatches('why', { cause: 'the webhooks service is down', webhooks: 'stopped' })).toBe(false)
    expect(recordMatches('why', { cause: 'WEBHOOKS_URL is empty', webhooks: 'stopped' })).toBe(true)
  })

  it('asks only informational tasks for a record', () => {
    expect(Object.keys(RECORD_FIELDS).sort()).toEqual(['bare', 'health', 'list', 'neighbour', 'where', 'why'])
    expect(recordHint('restart')).toBe('')
    expect(recordMatches('restart', { gateway: 'crashed' })).toBe(false)
  })

  it('tells the model the exact keys it will be graded on', () => {
    for (const task of Object.keys(RECORD_FIELDS)) {
      const hint = recordHint(task)
      for (const field of RECORD_FIELDS[task])
        expect(hint, `${task} names ${field}`).toContain(`"${field}"`)
    }
  })
})
