import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterAll, inject } from 'vitest'

/**
 * Every test file gets its own `$HHOSTED_HOME` via `setupFiles`, before it imports anything:
 * `paths.ts` resolves `dataRoot` at module load, so setting it in a test body is too late.
 *
 * The home is always a `mkdtemp` directory: the gate must behave the same whatever the shell exports,
 * so an inherited `HHOSTED_HOME` is replaced, never reused. There is deliberately no way to point the
 * suite at a home of its own — that is what made a run depend on what the caller happened to export.
 */

/** The default home, for the guard test to name: a run must never touch it. */
export const DEFAULT_HOME = path.join(os.homedir(), '.home-hosted')

/** A directory of this file's own, inside the run's, which `run-directory.ts` removes with whatever is left. */
function ownDirectory(prefix: string): string {
  return fs.mkdtempSync(path.join(inject('runDirectory'), prefix))
}

const home = ownDirectory('hh-test-home-')
process.env.HHOSTED_HOME = home
process.env.HHOSTED_DISCOVERY_DIR = path.join(home, 'panels')
afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

/** The WSL2 `%ProgramData%` location is always replaced: no test run has reason to reach the real one. */
const programData = ownDirectory('hh-test-programdata-')
process.env.HHOSTED_TEST_PROGRAMDATA = programData
afterAll(() => {
  fs.rmSync(programData, { recursive: true, force: true })
})
