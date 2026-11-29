import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { cliArgv } from '../support/run-cli'

/** Pinned by argv: `.bin/tsx` is a shell script that starts nothing on Windows, which a Linux runner cannot see. */
describe('the CLI launcher', () => {
  it('spawns node with the loader, never the POSIX `.bin` shim', () => {
    const argv = cliArgv(['status'], '/tmp/hh-home')

    expect(argv[0]).toBe(process.execPath)
    expect(argv).toContain('--import=tsx')
    expect(argv.join(' ')).not.toContain('node_modules/.bin')
    expect(argv.slice(argv.indexOf('--home') + 1, argv.indexOf('--home') + 2)).toEqual(['/tmp/hh-home'])
  })
})
