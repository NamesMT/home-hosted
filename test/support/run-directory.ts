import type { TestProject } from 'vitest/node'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

declare module 'vitest' {
  export interface ProvidedContext {
    runDirectory: string
  }
}

/** One directory per run for every scratch home: a file whose tests are all skipped never runs its `afterAll`. */
export function setup(project: TestProject): () => void {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-run-'))
  project.provide('runDirectory', directory)
  return () => fs.rmSync(directory, { recursive: true, force: true, maxRetries: 3 })
}
