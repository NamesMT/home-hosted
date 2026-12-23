import { stripVTControlCharacters } from 'node:util'
import { expect, it } from 'vitest'
import { usageLines } from '#src/cli/usage'

it('lines the columns up by what is seen, not by the colour codes', () => {
  const red = (text: string): string => `\x1B[31m${text}\x1B[0m`
  const dim = (text: string): string => `\x1B[2m${text}\x1B[0m`
  const lines = usageLines([
    ['web', 'running', '1.0%', '80.0 MB', '1', '2', red('3'), '99%'],
    ['worker-two', 'stopped', dim('—'), dim('—'), dim('—'), dim('0'), dim('0'), '4%'],
  ])
  const plain = lines.map(line => stripVTControlCharacters(line))
  expect(plain).toEqual([
    'SERVER      STATUS   CPU   MEMORY   PROCS  STARTS  CRASH  UP',
    'web         running  1.0%  80.0 MB  1      2       3      99%',
    'worker-two  stopped  —     —        —      0       0      4%',
  ])
  expect(lines[1], 'the colour is kept').toContain(red('3'))
})
