import { spawn } from 'node:child_process'
import fs from 'node:fs'
import process from 'node:process'
import { expect, it } from 'vitest'
import { isAlive, onCleanup, scratchDir, trackChild, waitFor, withSupervisorScope } from './supervisor-harness'

it('waits for an async probe to report readiness before continuing', async () => {
  let attempts = 0
  const ready = await waitFor(async () => ++attempts === 1 ? false : 'ready', 2000)
  expect(ready).toBe('ready')
  expect(attempts).toBe(2)
})

it('keeps the other supervisor workspace alive when an overlapping case fails', async () => {
  let first = ''
  let second = ''
  await withSupervisorScope(async () => {
    first = await scratchDir('hh-first-')
    await expect(withSupervisorScope(async () => {
      second = await scratchDir('hh-second-')
      throw new Error('case failed')
    })).rejects.toThrow('case failed')
    expect(fs.existsSync(second)).toBe(false)
    expect(fs.existsSync(first)).toBe(true)
  })
  expect(fs.existsSync(first)).toBe(false)
})

it('reaps its child and removes its directory even if another cleanup fails', async () => {
  let dir = ''
  let pid: number | undefined
  await expect(withSupervisorScope(async () => {
    dir = await scratchDir('hh-cleanup-')
    pid = trackChild(spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' }))
    onCleanup(() => {
      throw new Error('cleanup failed')
    })
  })).rejects.toThrow('cleanup failed')
  expect(isAlive(pid!)).toBe(false)
  expect(fs.existsSync(dir)).toBe(false)
})
