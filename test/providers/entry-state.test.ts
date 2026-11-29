import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { logger } from '#src/helpers/logger'
import { entryStatePath, readEntryState, writeEntryState } from '#src/providers/entry-state'

const dirs: string[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const state = { restarts: 1, healthRestarts: 0, bootstrapDone: true, pendingLoad: null, lastPid: null, lastStartedAt: null }

describe('writeEntryState', () => {
  it('says whether it saved, and warns once per file and cause', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-entry-state-'))
    dirs.push(dir)
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {})

    const file = entryStatePath(dir, 'web')
    expect(writeEntryState(file, state)).toBe(true)
    expect(readEntryState(file)?.restarts).toBe(1)

    // Its parent is a file, so every write fails the same way.
    const missing = entryStatePath(file, 'web')
    expect(writeEntryState(missing, state)).toBe(false)
    expect(writeEntryState(missing, state)).toBe(false)
    expect(warn).toHaveBeenCalledTimes(1)
    expect(String(warn.mock.calls[0]![0])).toContain('web.run.json')
  })
})
