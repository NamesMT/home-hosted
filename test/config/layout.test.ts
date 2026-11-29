import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { smokeRunner } from '../support/cli-smoke'

/** `paths.ts` resolves `dataRoot` at import time, so each case sets its own HHOSTED_HOME and re-imports. */
const originalHome = process.env.HHOSTED_HOME
const dirs: string[] = []

beforeEach(() => {
  vi.resetModules()
})

afterEach(async () => {
  if (originalHome === undefined)
    delete process.env.HHOSTED_HOME
  else
    process.env.HHOSTED_HOME = originalHome
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function freshHome(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-layout-'))
  dirs.push(dir)
  process.env.HHOSTED_HOME = dir
  return dir
}

async function makeLegacyHome(): Promise<string> {
  const home = await freshHome()
  fs.writeFileSync(path.join(home, 'servers.config.json'), JSON.stringify({ servers: [] }, null, 2))
  fs.writeFileSync(path.join(home, '.control-secrets.json'), JSON.stringify({ password: null }, null, 2))
  return home
}

describe('ensureLayout', () => {
  it('does nothing when there is no state at all', async () => {
    await freshHome()
    const { ensureLayout } = await import('#src/config/layout')

    expect(() => ensureLayout()).not.toThrow()
  })

  it('refuses a pre-workspace home, naming the files and the fix', async () => {
    const home = await makeLegacyHome()
    const { ensureLayout } = await import('#src/config/layout')
    const { appVersion } = await import('#src/helpers/version')

    expect(() => ensureLayout()).toThrowError(/0\.6\.x/)
    try {
      ensureLayout()
    }
    catch (error) {
      const message = (error as Error).message
      expect(message).toContain(path.join(home, 'servers.config.json'))
      expect(message).toContain(appVersion())
      expect(message).toContain('0.7.x')
      expect(message).toContain('Nothing has been changed or deleted')
    }

    expect(fs.existsSync(path.join(home, 'servers.config.json'))).toBe(true)
    expect(fs.existsSync(path.join(home, '.hh'))).toBe(false)
  })

  it('starts against a migrated home that still has a stray root config', async () => {
    const home = await makeLegacyHome()
    fs.mkdirSync(path.join(home, '.hh'), { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }, null, 2))
    const { ensureLayout } = await import('#src/config/layout')

    expect(() => ensureLayout()).not.toThrow()
  })

  it('reaches the user as one CLI error, not a stack trace', async () => {
    const home = await makeLegacyHome()
    const result = smokeRunner(home)(['status'])

    expect(result.status).toBe(1)
    expect(result.stderr).toContain('0.6.x')
    expect(result.stderr).toContain('0.7.x')
    expect(result.stderr, 'a stack trace names the wrong problem').not.toContain('at ensureLayout')
  })
})
