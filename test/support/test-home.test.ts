import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { dataRoot } from '#src/helpers/paths'
import { DEFAULT_HOME } from './test-home'

/**
 * Pins both halves of home isolation, the per-file `setupFiles` home and the real-home guard:
 * each fails silently if dropped from `vitest.config.ts`.
 */
describe('every test file is isolated from the real state directory', () => {
  it('resolves dataRoot into a scratch directory, not the developer’s home', () => {
    const redirection = 'the setup file must redirect HHOSTED_HOME before paths.ts is imported'
    expect(dataRoot, redirection).not.toBe(DEFAULT_HOME)
    expect(path.isAbsolute(dataRoot), 'and to an absolute path').toBe(true)
  })

  it('points at a directory the setup file created for this file alone', () => {
    expect(process.env.HHOSTED_HOME, 'the variable the paths module read').toBe(dataRoot)
    expect(dataRoot).toContain('hh-test-home-')
    expect(fs.existsSync(dataRoot), 'the scratch home exists').toBe(true)
    expect(fs.existsSync(path.join(dataRoot, '.hh')), 'and starts empty').toBe(false)
  })

  it('is registered in the vitest config, so the guard cannot be dropped by accident', () => {
    const config = fs.readFileSync(path.join(import.meta.dirname, '../../vitest.config.ts'), 'utf8')
    expect(config, 'setupFiles redirects the home').toContain('\'./test/support/test-home.ts\'')
    expect(config, 'globalSetup compares the real home before and after').toContain('\'./test/support/real-home-guard.ts\'')
  })
})
