import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanScratch, makeHome, takeArchive } from '../support/backup-outcome'
import { runCli } from '../support/run-cli'

afterEach(cleanScratch)

describe('a mistyped id on a restore', () => {
  it('is refused, on both flags, before anything is written', () => {
    const { home } = makeHome()
    const name = takeArchive(home)

    const excluded = runCli(['backup', 'restore', name, '--all', '--exclude', 'globalsecrets', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(excluded.status, excluded.stderr).toBe(1)
    expect(excluded.output).toContain('globalsecrets')
    expect(excluded.output).toContain('not in this plan')
    expect(excluded.output).toContain('backup restore')

    const included = runCli(['backup', 'restore', name, '--include', 'workspace:ghost', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(included.status, included.stderr).toBe(1)
    expect(included.output).toContain('workspace:ghost')
  }, 90_000)

  it('leaves the target credential alone when the exclusion is spelled right', () => {
    const { home, backups } = makeHome()
    runCli(['account', 'create', 'owner'], { home, env: { NO_COLOR: '1' } })
    const own = runCli(['account', 'secret', 'owner'], { home, env: { NO_COLOR: '1', HHOSTED_SECRET: 'the-targets-own-password' } })
    expect(own.status, own.output).toBe(0)
    const before = fs.readFileSync(path.join(home, '.hh', '.control-secrets.json'), 'utf8')

    // Archive from a second home with its own password, so its `global:secrets` exists and differs from this one's.
    const other = makeHome()
    runCli(['account', 'create', 'owner'], { home: other.home, env: { NO_COLOR: '1' } })
    const otherOwn = runCli(['account', 'secret', 'owner'], { home: other.home, env: { NO_COLOR: '1', HHOSTED_SECRET: 'the-other-machines-password' } })
    expect(otherOwn.status, otherOwn.output).toBe(0)
    const otherName = takeArchive(other.home)
    fs.copyFileSync(path.join(other.backups, otherName), path.join(backups, 'from-elsewhere.zip'))
    const otherSecrets = fs.readFileSync(path.join(other.home, '.hh', '.control-secrets.json'), 'utf8')
    expect(otherSecrets).not.toBe(before)

    const result = runCli(['backup', 'restore', 'from-elsewhere.zip', '--all', '--exclude', 'global:secrets', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(result.status, result.output).toBe(0)
    expect(fs.readFileSync(path.join(home, '.hh', '.control-secrets.json'), 'utf8')).toBe(before)
  }, 120_000)
})
