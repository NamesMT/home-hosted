import { expect, it } from 'vitest'
import { waitFor } from './supervisor-harness'

it('waits for an async probe to report readiness before continuing', async () => {
  let attempts = 0
  const ready = await waitFor(async () => ++attempts === 1 ? false : 'ready', 2000)
  expect(ready).toBe('ready')
  expect(attempts).toBe(2)
})
