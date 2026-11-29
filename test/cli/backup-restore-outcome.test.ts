import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cleanScratch, makeHome, rewriteArchive, takeArchive } from '../support/backup-outcome'
import { runCli } from '../support/run-cli'

afterEach(cleanScratch)

describe('a restore that applied nothing', () => {
  it('fails, and names the reason, when the archive is not a backup', () => {
    const { home, backups } = makeHome()
    fs.writeFileSync(path.join(backups, 'fake.zip'), 'not a zip at all\n')

    const result = runCli(['backup', 'restore', 'fake.zip', '--all', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(result.status, result.stderr).toBe(1)
    expect(result.output).toContain('not a home-hosted backup')
  }, 60_000)

  it('fails, and names the schema, when the archive came from a newer release', async () => {
    const { home } = makeHome()
    const name = takeArchive(home)

    await rewriteArchive(path.join(home, '.hh', '.backups', name), 'manifest.json', `${JSON.stringify({ version: 1, createdAt: Date.now(), writtenBy: '9.9.9', schema: 99 }, null, 2)}\n`)

    const result = runCli(['backup', 'restore', name, '--all', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(result.status, result.stderr).toBe(1)
    expect(result.output).toContain('config schema 99')
  }, 90_000)

  it('fails, and names HHOSTED_BACKUP_PASSWORD, when an encrypted archive has no password', () => {
    const { home, backups } = makeHome()
    const created = runCli(['backup', 'create', '--all', '--confirm'], { home, env: { NO_COLOR: '1', HHOSTED_BACKUP_PASSWORD: 'hunter2' } })
    expect(created.status, created.output).toBe(0)
    const name = fs.readdirSync(backups).find(entry => entry.endsWith('.zip'))!

    const result = runCli(['backup', 'restore', name, '--all', '--confirm'], { home, env: { NO_COLOR: '1' } })
    expect(result.status, result.stderr).toBe(1)
    expect(result.output).toContain('HHOSTED_BACKUP_PASSWORD')
  }, 90_000)
})
