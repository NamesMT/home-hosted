import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll } from 'vitest'
import { runCli } from './run-cli'

/**
 * Each `backup-args*` file runs the CLI against its own throwaway home.
 * Call `backupArgsCli()` once, at top level.
 */

export function backupArgsCli(): {
  home: string
  run: (args: string[]) => { status: number | null, output: string }
  runSplit: (args: string[]) => { status: number | null, stdout: string, stderr: string }
} {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-backup-args-'))

  /** A leaked temp dir fails no assertion, so it is swept here. */
  afterAll(() => {
    fs.rmSync(home, { recursive: true, force: true })
  })

  const options = { home, timeout: 60000, env: { NO_COLOR: '1' } }
  const run = (args: string[]) => runCli(args, options)
  return { home, run, runSplit: run }
}
