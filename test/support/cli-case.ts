import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { test } from 'vitest'
import { runCliAsync } from './run-cli'

/** No process.env writes or shared teardown. Commands within a case share only that case's home. */
export const cliTest = test
  .extend('home', async ({ onTestFinished }) => {
    const home = await fs.mkdtemp(path.join(os.tmpdir(), 'hh-cli-case-'))
    onTestFinished(() => fs.rm(home, { recursive: true, force: true }))
    return home
  })
  .extend('runCli', ({ home }) => (args: string[], input?: string) =>
    runCliAsync(args, { home, input, timeout: 60_000, env: { HHOSTED_PROJECT: home } }))
