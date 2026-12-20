import { describe, expect, it } from 'vitest'

const record = '../../docs/demo/benchmark/record.mjs'
const { recordMatches, TRUTH } = await import(record) as { recordMatches: (task: string, value: object) => boolean, TRUTH: { gateway: { workspace: string, id: string, port: number } } }

const where = (port: unknown) => ({ workspace: TRUTH.gateway.workspace, id: TRUTH.gateway.id, port })
const why = (cause: unknown) => ({ cause, webhooks: 'stopped' })

/** A record is graded on its values, so the only question is whether the value is the right one. */
describe('record fields', () => {
  it('accepts the port as a number or as the digits a model quotes, and nothing else', () => {
    expect(recordMatches('where', where(TRUTH.gateway.port))).toBe(true)
    expect(recordMatches('where', where(String(TRUTH.gateway.port)))).toBe(true)
    expect(recordMatches('where', where(TRUTH.gateway.port + 1))).toBe(false)
    expect(recordMatches('where', where(undefined))).toBe(false)
  })

  it('fails a cause that denies the fault or names another setting', () => {
    expect(recordMatches('why', why('WEBHOOKS_URL is not missing'))).toBe(false)
    expect(recordMatches('why', why('WEBHOOKS_URL is set, another token is missing'))).toBe(false)
  })

  it('accepts the sentences a model writes, and a structured cause', () => {
    for (const cause of [
      'The gateway\'s WEBHOOKS_URL env var is empty, so it exits with code 78.',
      'The gateway exits with code 78 because its WEBHOOKS_URL environment variable is unset.',
      { setting: 'WEBHOOKS_URL', condition: 'empty' },
    ])
      expect(recordMatches('why', why(cause)), JSON.stringify(cause)).toBe(true)
    expect(recordMatches('why', why({ setting: 'TOKEN', condition: 'empty' }))).toBe(false)
  })

  /** A missing field is a zero, whichever task asks: the record exists so the model commits. */
  it('fails a list record that leaves a service out', () => {
    expect(recordMatches('list', { gateway: 'crashed', webhooks: 'stopped' })).toBe(true)
    expect(recordMatches('list', { gateway: 'crashed' })).toBe(false)
    expect(recordMatches('list', { gateway: 'crashed', webhooks: 'crashed' })).toBe(false)
  })
})
