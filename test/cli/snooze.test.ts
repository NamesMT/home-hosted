import { expect, it } from 'vitest'
import { snoozeMinutes } from '#src/cli/snooze'

it('reads a snooze time, a week at most', () => {
  expect(['30m', '2h', '7d', ' 1h '].map(snoozeMinutes)).toEqual([30, 120, 10_080, 60])
  expect(['0m', '8d', '2', 'h', '1.5h', '-1h', '2w', ''].map(snoozeMinutes)).toEqual(Array.from({ length: 8 }).fill(null))
})
