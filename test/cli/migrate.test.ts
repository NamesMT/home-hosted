import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { smokeRunner } from '../support/cli-smoke'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function homeWithState(): { home: string, settings: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-'))
  dirs.push(home)
  const hh = path.join(home, '.hh')
  fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
  const settings = path.join(hh, 'settings.json')
  fs.writeFileSync(settings, `${JSON.stringify({ control: { port: 4100 } }, null, 2)}\n`)
  fs.writeFileSync(path.join(hh, 'workspaces.json'), `${JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }, null, 2)}\n`)
  fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({ servers: [] }, null, 2)}\n`)
  return { home, settings }
}

function runCli(home: string, args: string[]): { status: number | null, stdout: string, stderr: string } {
  return smokeRunner(home)(args)
}

function homeNeedingRestamp(): { home: string, settings: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-restamp-'))
  dirs.push(home)
  const hh = path.join(home, '.hh')
  fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
  const settings = path.join(hh, 'settings.json')
  const old = { writtenBy: '0.9.11', schema: CONFIG_SCHEMA }
  fs.writeFileSync(settings, `${JSON.stringify({ meta: old, control: { port: 4100 } }, null, 2)}\n`)
  fs.writeFileSync(path.join(hh, 'workspaces.json'), `${JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }, null, 2)}\n`)
  fs.writeFileSync(path.join(hh, 'default', 'settings.json'), `${JSON.stringify({ meta: old, defaults: {} }, null, 2)}\n`)
  fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({ meta: old, servers: [] }, null, 2)}\n`)
  return { home, settings }
}

describe('migrate --dry-run', () => {
  it('writes nothing, and says so', () => {
    const { home, settings } = homeWithState()
    const before = fs.readFileSync(settings, 'utf8')

    const result = runCli(home, ['migrate', '--dry-run'])

    expect(result.stdout).toContain('nothing was written (--dry-run)')
    expect(fs.readFileSync(settings, 'utf8'), 'the file it reported skipping').toBe(before)
    expect(fs.existsSync(`${settings}.bak`), 'no backup should be made by a dry run').toBe(false)
  })

  it('creates nothing on a home that has no state at all', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-empty-'))
    dirs.push(home)

    const result = runCli(home, ['migrate', '--dry-run'])

    expect(result.status, 'an empty home is a refusal, not a crash').not.toBe(0)
    expect(`${result.stdout}${result.stderr}`).toContain('no home-hosted state to migrate')
    expect(fs.existsSync(path.join(home, '.hh')), 'a dry run created the state directory it said was absent').toBe(false)
  })

  it('does write when actually asked, so the dry run is the thing being tested', () => {
    const { home, settings } = homeWithState()
    const before = fs.readFileSync(settings, 'utf8')

    runCli(home, ['migrate', '--yes'])

    expect(fs.readFileSync(settings, 'utf8'), 'a real run stamps the file').not.toBe(before)
  })

  it('describes the restamps it would make, and counts them', () => {
    const { home } = homeNeedingRestamp()

    const result = runCli(home, ['migrate', '--dry-run'])

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout, 'the plan named no work').toContain('would be stamped')
    expect(result.stdout).toContain('stamping global settings')
    expect(result.stdout).toContain('nothing was written (--dry-run)')
  })

  it('agrees with the real run about how many files it touches', () => {
    const dry = runCli(homeNeedingRestamp().home, ['migrate', '--dry-run'])
    const real = runCli(homeNeedingRestamp().home, ['migrate', '--yes'])

    const count = (text: string): number => Number(/(\d+) file\(s\)/.exec(text)?.[1] ?? -1)

    expect(count(dry.stdout), 'the dry run and the real run must describe the same work').toBe(3)
    expect(count(dry.stdout)).toBe(count(real.stdout))
  })

  it('keeps a .bak beside each file it restamps', () => {
    const { home, settings } = homeNeedingRestamp()
    const before = fs.readFileSync(settings, 'utf8')

    const result = runCli(home, ['migrate', '--yes'])

    expect(result.status, result.stderr).toBe(0)
    expect(fs.readFileSync(`${settings}.bak`, 'utf8'), 'the backup must be the pre-run file').toBe(before)
  })
})

describe('migrate summary', () => {
  function homeNeedingMigration(): { home: string } {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-sum-'))
    dirs.push(home)
    const hh = path.join(home, '.hh')
    fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
    const stamp = { writtenBy: '0.7.21', schema: 1 }
    fs.writeFileSync(path.join(hh, 'settings.json'), `${JSON.stringify({ meta: stamp, control: { port: 4100 } }, null, 2)}\n`)
    fs.writeFileSync(path.join(hh, 'workspaces.json'), `${JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }, null, 2)}\n`)
    fs.writeFileSync(path.join(hh, 'default', 'settings.json'), `${JSON.stringify({ meta: stamp, notifications: { telegram: { enabled: false, chatId: '' } } }, null, 2)}\n`)
    fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({ meta: stamp, servers: [] }, null, 2)}\n`)
    return { home }
  }

  it('counts the files it lifted, and does not claim there was nothing to migrate', () => {
    const { home } = homeNeedingMigration()

    const result = runCli(home, ['migrate', '--yes'])

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toContain('nothing to migrate')
    expect(result.stdout).toContain('1 file(s) migrated, 2 file(s) stamped')
    expect(result.stdout).toContain('migrating workspace default settings')
    expect(result.stdout).not.toContain('migrating workspace default servers')
  })

  it('still says so when a second run really has nothing to do', () => {
    const { home } = homeNeedingMigration()
    runCli(home, ['migrate', '--yes'])

    const second = runCli(home, ['migrate', '--yes'])

    expect(second.status, second.stderr).toBe(0)
    expect(second.stdout).toContain('nothing to migrate')
  })
})
