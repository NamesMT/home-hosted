import { describe, expect, it } from 'vitest'
import { passed, runChecks, safeText } from '#src/cli/doctor/finding'

describe('runChecks', () => {
  it('turns a throwing check into "could not check" for that check alone, in order', async () => {
    const findings = await runChecks([
      { id: 'a.first', title: 'first', run: () => [passed('a.first', 'fine')] },
      { id: 'b.broken', title: 'the broken one', run: () => { throw new Error('boom') } },
      { id: 'c.async', title: 'async', run: async () => Promise.reject(new Error('later')) },
      { id: 'd.last', title: 'last', run: async () => [passed('d.last', 'also fine')] },
    ], 1000)
    expect(findings.map(entry => [entry.id, entry.status])).toEqual([['a.first', 'ok'], ['b.broken', 'unchecked'], ['c.async', 'unchecked'], ['d.last', 'ok']])
    expect(findings[1]).toMatchObject({ title: 'the broken one', detail: 'boom' })
  })

  it('gives up on a check that does not answer', async () => {
    const findings = await runChecks([{ id: 'a.hung', title: 'hung', run: () => new Promise(() => {}) }], 50)
    expect(findings).toEqual([{ id: 'a.hung', status: 'unchecked', title: 'hung', detail: 'no answer within 0.05 s' }])
  })
})

describe('safeText', () => {
  it('drops the file a parse error quotes', () => {
    let message = ''
    try {
      JSON.parse('{"token": sk-very-secret}')
    }
    catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain('sk-very')
    expect(safeText(`settings.json: ${message}`)).not.toContain('sk-very')
    expect(safeText(`settings.json: ${message}`)).toContain('not valid JSON')
  })

  it('drops the value a schema error quotes, and URL credentials', () => {
    expect(safeText('url must be a URL (was "https://hook.test/abc")')).toBe('url must be a URL')
    expect(safeText('failed for https://user:pw@host.test/x?sig=abc')).toBe('failed for https://***@host.test/x?***')
  })
})
