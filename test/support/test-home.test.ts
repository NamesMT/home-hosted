import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it, vi } from 'vitest'
import { dataRoot } from '#src/helpers/paths'
import { setup } from './real-home-guard'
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

  it('points at a directory the setup file made for this file alone, whatever the shell exported', () => {
    // The gate must behave the same in every environment, so an inherited home is replaced, never
    // reused: a live panel watching its own home would make this suite depend on who is running.
    expect(process.env.HHOSTED_HOME, 'the variable the paths module read').toBe(dataRoot)
    expect(dataRoot, 'a scratch home, made by the run').toContain('hh-test-home-')
    expect(fs.existsSync(path.join(dataRoot, '.hh')), 'and one created fresh, not a real panel’s').toBe(false)
  })

  it('never sweeps another run’s temporary directories', async () => {
    const other = fs.mkdtempSync(path.join(dataRoot, 'hh-test-home-'))
    const tmpdir = vi.spyOn(os, 'tmpdir').mockReturnValue(dataRoot)
    try {
      const teardown = await setup()
      expect(fs.existsSync(other)).toBe(true)
      await teardown()
    }
    finally {
      tmpdir.mockRestore()
    }
  })

  it('is registered in the vitest config, so the guard cannot be dropped by accident', () => {
    const config = fs.readFileSync(path.join(import.meta.dirname, '../../vitest.config.ts'), 'utf8')
    expect(config, 'setupFiles redirects the home').toContain('\'./test/support/test-home.ts\'')
    expect(config, 'globalSetup compares the real home before and after').toContain('\'./test/support/real-home-guard.ts\'')
  })
})
