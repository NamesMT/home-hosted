import { describe, expect, it } from 'vitest'
import { nearestWord } from '#src/cli/nearest'

describe('nearestWord', () => {
  const real = ['up', 'down', 'restart', 'status', 'logs', 'start', 'stop']

  it('names the command a near miss meant', () => {
    expect(nearestWord('restar', real)).toBe('restart')
    expect(nearestWord('stats', real)).toBe('status')
    expect(nearestWord('dwn', real)).toBe('down')
    expect(nearestWord('logs2', real)).toBe('logs')
    expect(nearestWord('UP', real)).toBe('up')
  })

  it('says nothing when nothing is close', () => {
    for (const input of ['zebra', 'config', 'helpme', 'zzz', '', 'x'])
      expect(nearestWord(input, real), input).toBeNull()
  })

  it('only ever returns a name from the candidate list', () => {
    for (const input of ['upx', 'statsu', 'stopp', 'log', 'nonsense']) {
      const suggestion = nearestWord(input, real)
      if (suggestion !== null)
        expect(real, `${input} suggested ${suggestion}`).toContain(suggestion)
    }
    expect(['upx', 'statsu', 'stopp', 'log'].some(i => nearestWord(i, real) !== null)).toBe(true)
  })

  it('is empty-safe when there are no candidates', () => {
    expect(nearestWord('up', [])).toBeNull()
  })
})
