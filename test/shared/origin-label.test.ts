import { expect, it } from 'vitest'
import { originLabel } from '#src/shared/origin-label'

it('names the proven account plainly and quotes the claimed name', () => {
  expect(originLabel({ actor: 'agent', via: 'api', account: 'agents', client: 'dsh' })).toBe('agents · “dsh” · API')
  expect(originLabel({ actor: 'agent', via: 'cli', client: 'admin' })).toBe('“admin” · CLI')
  expect(originLabel({ actor: 'policy' })).toBe('')
})
