import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { cleanScratch, makeHome } from '../support/backup-outcome'
import { cliArgv } from '../support/run-cli'

afterEach(cleanScratch)

const SCRIPT = path.resolve(import.meta.dirname, '..', 'support', 'offsite-copy.mjs')

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

describe('backup create with no panel, stopped while it copies', () => {
  // Windows ends a process outright: there is no signal to pass on.
  it.skipIf(process.platform === 'win32')('takes the copy down with it', async () => {
    const { home } = makeHome()
    const remote = path.join(home, 'remote')
    fs.mkdirSync(remote)
    fs.writeFileSync(path.join(home, '.hh', 'settings.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
      backups: { offsite: { enabled: true, command: process.execPath, args: [SCRIPT, 'hang', '{archive}', remote], allowUnencrypted: true } },
    }))
    const [program, ...argv] = cliArgv(['backup', 'create', '--all', '--confirm'], home)
    const cli = spawn(program, argv, { cwd: path.resolve(import.meta.dirname, '..', '..'), env: { ...process.env, HHOSTED_HOME: home }, stdio: 'ignore' })
    const ended = new Promise<number | null>(resolve => cli.once('exit', resolve))
    const log = path.join(remote, 'log.txt')
    await vi.waitFor(() => expect(fs.existsSync(log)).toBe(true), { timeout: 20_000, interval: 100 })
    const pids = fs.readFileSync(log, 'utf8').trim().split(' ').slice(1).map(Number)
    cli.kill('SIGINT')
    expect(await ended).toBe(130)
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 5000 })
    expect(fs.readdirSync(path.join(home, '.hh', '.backups')).filter(name => name.endsWith('.zip')), 'the archive itself stays').toHaveLength(1)
  }, 60_000)
})
