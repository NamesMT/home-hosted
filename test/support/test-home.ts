import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterAll } from 'vitest'

/**
 * Every test file gets its own `$HHOSTED_HOME` via `setupFiles`, before it imports anything:
 * `paths.ts` resolves `dataRoot` at module load, so setting it in a test body is too late.
 */

/** The default home, recorded before the variable is replaced, for the guard test to name. */
export const DEFAULT_HOME = path.join(os.homedir(), '.home-hosted')

const override = process.env.HHOSTED_HOME?.trim()
// An explicit absolute override wins: a CI job or developer may point the whole run elsewhere.
if (override === undefined || override.length === 0 || !path.isAbsolute(override)) {
  const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-test-home-'))
  process.env.HHOSTED_HOME = scratch
  afterAll(() => {
    fs.rmSync(scratch, { recursive: true, force: true })
  })
}

/** The WSL2 `%ProgramData%` location is always replaced: no test run has reason to reach the real one. */
const programData = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-test-programdata-'))
process.env.HHOSTED_TEST_PROGRAMDATA = programData
afterAll(() => {
  fs.rmSync(programData, { recursive: true, force: true })
})
