import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/** Read from the source: re-running the same `openSync` call would pass while `up.ts` lost the mode again. */
describe('the daemon console log is opened private', () => {
  const source = fs.readFileSync(path.join(import.meta.dirname, '../../src/cli/up.ts'), 'utf8')

  it('passes 0600 to the open that creates it', () => {
    const opens = [...source.matchAll(/fs\.openSync\(daemonLogPath[^)]*\)/g)].map(match => match[0])
    expect(opens, 'the daemon log is opened exactly once here').toHaveLength(1)
    expect(opens[0], 'the mode argument is what keeps the first-run password private').toContain('0o600')
  })

  it('does not open it read-write or executable', () => {
    expect(source).not.toMatch(/openSync\(daemonLogPath,\s*['"][wa]{2}/)
  })
})
