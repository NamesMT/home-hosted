import type { BackupsConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { acquireStateLock } from '#src/helpers/restore-lock'
import { BackupService } from '#src/services/backups'
import { backupsSchema } from '#src/shared/contracts'

/** A real program for every copy: Node running a small script, so each platform takes the same path. */
const SCRIPT = path.resolve(import.meta.dirname, '..', 'support', 'offsite-copy.mjs')
const PASSWORD = 'correct horse battery staple'

const cleanups: Array<() => void> = []

afterEach(() => {
  vi.unstubAllEnvs()
  for (const cleanup of cleanups.splice(0).reverse())
    cleanup()
})

function setup(offsite: Record<string, unknown> = {}, more: Record<string, unknown> = {}) {
  // A space, `;` and `$` in the path: an argument list passes them through, a shell would not.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hh offsite;$x-'))
  const remote = path.join(root, 'remote')
  fs.mkdirSync(remote)
  fs.writeFileSync(path.join(root, 'settings.json'), '{}\n')
  const mode = (name: string, ...extra: string[]): string[] => [SCRIPT, name, '{archive}', remote, ...extra]
  const parsed = backupsSchema({ offsite: { enabled: true, command: process.execPath, args: mode('copy'), allowUnencrypted: true, ...offsite }, ...more })
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  const config: BackupsConfig = parsed
  const report = vi.fn()
  const forget = vi.fn()
  const open = (): BackupService => {
    const service = new BackupService({
      dataRoot: root,
      getConfig: () => config,
      getSources: () => ({ globalSettingsPath: path.join(root, 'settings.json'), globalSecretsPath: path.join(root, 'none'), tlsDir: path.join(root, 'none'), registryPath: path.join(root, 'none'), includePaths: [], workspaces: [] }),
      scheduleReporter: { report, forget },
    })
    cleanups.push(() => service.dispose())
    return service
  }
  cleanups.push(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  const log = (): string[] => {
    const file = path.join(remote, 'log.txt')
    return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n') : []
  }
  return { root, remote, config, report, forget, mode, open, log, service: open() }
}

async function take(service: BackupService, options: Parameters<BackupService['create']>[0] = { automatic: true }): Promise<string> {
  const made = await service.create(options)
  expect(made.error).toBeUndefined()
  return made.file!.name
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

describe('the off-site copy', () => {
  it('sends an automatic and a manual archive, byte for byte', async () => {
    const { service, remote } = setup()
    for (const automatic of [true, false]) {
      const name = await take(service, { automatic })
      await service.copiesIdle()
      expect(fs.readFileSync(path.join(remote, name)).equals(fs.readFileSync(service.resolve(name)!))).toBe(true)
      expect(service.list().find(file => file.name === name)?.copy).toMatchObject({ status: 'copied', automatic })
      expect(service.view().copies?.last).toMatchObject({ archive: name, status: 'copied' })
    }
  })

  it('does nothing until it is switched on', async () => {
    const { service, log } = setup({ enabled: false })
    await take(service)
    await service.copiesIdle()
    expect(log()).toEqual([])
    expect(service.list()[0]!.copy).toBeUndefined()
  })

  it('keeps a plain archive on the machine unless allowed, and sends an encrypted one', async () => {
    const { service, remote } = setup({ allowUnencrypted: false })
    const plain = await take(service)
    await service.copiesIdle()
    expect(fs.existsSync(path.join(remote, plain))).toBe(false)
    expect(service.view().copies?.last).toMatchObject({ archive: plain, status: 'refused', reason: expect.stringContaining('not encrypted') })
    expect(service.view().copies?.failing).toMatchObject({ archive: plain })

    const sealed = await take(service, { automatic: true, password: PASSWORD })
    await service.copiesIdle()
    expect(fs.existsSync(path.join(remote, sealed))).toBe(true)
    expect(service.view().copies?.failing).toBeUndefined()
  })

  it('leaves the local archive and the backup itself alone when the command fails, with a bounded reason', async () => {
    const { service, config, mode } = setup()
    config.offsite!.args = mode('fail')
    const name = await take(service)
    await service.copiesIdle()
    expect(service.resolve(name)).not.toBeNull()
    expect(service.view().scheduleError).toBeUndefined()
    const { reason } = service.view().copies!.last!
    expect(reason).toMatch(/^the copy command failed \(exit 7\): .*remote said no$/)
    expect(reason!.length).toBeLessThan(500)
  })

  it('says a missing program could not start', async () => {
    const { service } = setup({ command: 'hh-no-such-program' })
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last).toMatchObject({ status: 'failed', reason: expect.stringContaining('could not start') })
  })

  it('kills a hung command and what it started', async () => {
    const { service, config, mode, log } = setup()
    config.offsite!.args = mode('hang')
    config.offsite!.timeoutMs = 2500
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last?.reason).toContain('timed out after 3 s')
    const pids = log()[0]!.split(' ').slice(1).map(Number)
    expect(pids).toHaveLength(2)
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 5000 })
  })

  it('still ends a hung command when its lock file could not be updated', async () => {
    const { service, config, mode, log } = setup()
    config.offsite!.args = mode('hang')
    config.offsite!.timeoutMs = 2500
    const rename = fs.renameSync.bind(fs)
    let refused = 0
    const spy = vi.spyOn(fs, 'renameSync').mockImplementation((from, to) => {
      if (!String(to).endsWith('backup-copy.lock'))
        return rename(from, to)
      refused++
      throw Object.assign(new Error('not permitted'), { code: 'EPERM' })
    })
    cleanups.push(() => spy.mockRestore())
    await take(service)
    await service.copiesIdle()
    expect(refused).toBeGreaterThan(0)
    expect(service.view().copies?.last?.reason).toContain('timed out after 3 s')
    const pids = log()[0]!.split(' ').slice(1).map(Number)
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 5000 })
  })

  it('gives the command neither the panel\'s environment secrets nor the password', async () => {
    vi.stubEnv('HHOSTED_TOKEN', 'panel-token')
    vi.stubEnv('HHOSTED_BACKUP_PASSWORD', PASSWORD)
    vi.stubEnv('RCLONE_CONFIG', '/etc/rclone.conf')
    const { service, config, mode, log } = setup()
    config.offsite!.args = mode('env')
    const name = await take(service, { automatic: true, password: PASSWORD })
    await service.copiesIdle()
    const seen = log().join('\n')
    expect(seen).toContain('/etc/rclone.conf')
    expect(seen).toContain(name)
    expect(seen).not.toContain('panel-token')
    expect(seen).not.toContain(PASSWORD)
  })
})

describe('the check of a copy', () => {
  const verify = (mode: (name: string) => string[], name: string, expectSha256: boolean) =>
    ({ command: process.execPath, args: mode(name), timeoutMs: 60_000, expectSha256 })

  it('finds the hash in the whole output, and says the copy is verified', async () => {
    const { service, config, mode } = setup()
    config.offsite!.verify = verify(mode, 'sha', true)
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last).toMatchObject({ status: 'verified' })
  })

  it('fails when the copy is damaged, though the command exits 0', async () => {
    const { service, config, mode } = setup()
    // Sends the archive, then damages what arrived.
    config.offsite!.args = mode('damage')
    config.offsite!.verify = verify(mode, 'sha', true)
    const name = await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last).toMatchObject({ status: 'failed', reason: expect.stringContaining('SHA-256') })
    expect(service.view().copies?.failing).toMatchObject({ archive: name })
    expect(service.resolve(name)).not.toBeNull()

    config.offsite!.verify.expectSha256 = false
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last, 'the exit status alone is a weaker check').toMatchObject({ status: 'verified' })
  })

  it('goes by the exit status, and is not reached when the copy failed', async () => {
    const { service, config, mode, log } = setup()
    config.offsite!.verify = verify(mode, 'fail', false)
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last?.reason).toMatch(/^the verify command failed \(exit 7\)/)

    config.offsite!.args = mode('fail')
    config.offsite!.verify = verify(mode, 'env', false)
    const before = log().length
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last?.reason).toMatch(/^the copy command failed/)
    expect(log()).toHaveLength(before)
  })
})

describe('the reason of a failure', () => {
  it('never quotes what a check printed, nor data a copy printed', async () => {
    const { service, config, mode } = setup()
    config.offsite!.verify = { command: process.execPath, args: mode('dump'), timeoutMs: 60_000, expectSha256: false }
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last?.reason).toBe('the verify command failed (exit 3)')
    config.offsite!.args = mode('dump')
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last?.reason).toBe('the copy command failed (exit 3)')
  })

  it('is not a space around the program name', async () => {
    const { service, config } = setup()
    config.offsite!.command = ` ${process.execPath} `
    await take(service)
    await service.copiesIdle()
    expect(service.view().copies?.last).toMatchObject({ status: 'copied' })
  })
})

describe('copies take turns', () => {
  it('never overlap, and a newer automatic archive replaces one still waiting', async () => {
    const { service, config, mode, log } = setup({}, { schedule: { intervalMs: 0, keep: 1 } })
    config.offsite!.args = mode('copy', '1500')
    const first = await take(service)
    await vi.waitFor(() => expect(log()).toHaveLength(1), { timeout: 10_000 })
    expect(service.view().copies).toMatchObject({ running: first, last: { status: 'running' } })
    const second = await take(service)
    expect(service.resolve(first), 'retention waits for a copy in progress').not.toBeNull()
    const third = await take(service)
    const manual = await take(service, {})
    await service.copiesIdle()

    expect(log()).toEqual([first, third, manual].flatMap(name => [`start ${name}`, `end ${name}`]))
    // Read from the file: retention has removed the archive itself by now.
    const stored = service.list().map(file => file.name)
    expect(stored).not.toContain(second)
    expect(service.view().copies?.last).toMatchObject({ archive: manual, status: 'copied' })
  })

  it('wait for another process that is copying', async () => {
    const { service, root, log } = setup()
    const held = acquireStateLock(root, 'backup-copy.lock', 'test')
    if ('heldBy' in held)
      throw new Error('the lock must be free')
    await take(service)
    await new Promise(resolve => setTimeout(resolve, 500))
    expect(log(), 'nothing runs while the lock is held').toEqual([])
    held.release()
    await service.copiesIdle()
    expect(log()).toHaveLength(2)
  }, 20_000)
})

describe('how the copies stand', () => {
  it('fails from the first bad copy to the next good one, across a restart', async () => {
    const { service, config, mode, open } = setup()
    config.offsite!.args = mode('fail')
    const first = await take(service)
    await service.copiesIdle()
    const failing = service.view().copies?.failing
    expect(failing).toEqual({ since: expect.any(Number), archive: first, reason: expect.stringContaining('exit 7') })
    await take(service)
    await service.copiesIdle()

    const reopened = open()
    expect(reopened.view().copies?.failing?.since).toBe(failing!.since)
    config.offsite!.args = mode('copy')
    // By hand: somebody is watching, so it neither raises nor clears the alert.
    await take(reopened, {})
    await reopened.copiesIdle()
    expect(reopened.view().copies?.failing?.since).toBe(failing!.since)

    await take(reopened)
    await reopened.copiesIdle()
    expect(reopened.view().copies?.failing).toBeUndefined()
  })

  it('sends the newest scheduled archive again after a stop, and says what became of the others', async () => {
    const { service, config, mode, log, open } = setup({}, { schedule: { intervalMs: 60_000, keep: 5 } })
    config.offsite!.args = mode('hang')
    const sending = await take(service)
    await vi.waitFor(() => expect(log()).toHaveLength(1), { timeout: 10_000 })
    const waiting = await take(service)
    service.dispose()
    await service.copiesIdle()

    config.offsite!.args = mode('copy')
    const reopened = open()
    const copyOf = (name: string) => reopened.list().find(file => file.name === name)?.copy
    for (const name of [sending, waiting])
      expect(copyOf(name)).toMatchObject({ status: 'failed', reason: expect.stringContaining('the panel stopped') })
    reopened.tick()
    await vi.waitFor(() => expect(copyOf(waiting)).toMatchObject({ status: 'copied' }), { timeout: 10_000 })
    await reopened.copiesIdle()
    expect(copyOf(sending), 'only the newest').toMatchObject({ status: 'failed' })
  }, 20_000)

  it('is told to the reporter on a tick, after a restart too, without what the command printed', async () => {
    const { service, config, mode, open, report, forget } = setup({}, { schedule: { intervalMs: 60_000 } })
    config.offsite!.args = mode('fail')
    const name = await take(service)
    await service.copiesIdle()

    const reopened = open()
    reopened.tick()
    expect(report.mock.calls).toEqual([['off-site copy', `${name} was not copied off this machine; Global settings → Backups says why`]])

    config.offsite!.args = mode('copy')
    await take(reopened)
    await reopened.copiesIdle()
    reopened.tick()
    expect(report).toHaveBeenLastCalledWith('off-site copy', null)
    expect(forget).not.toHaveBeenCalled()

    config.offsite!.enabled = false
    reopened.tick()
    expect(forget).toHaveBeenCalledWith('off-site copy')
  })

  it('leaves a copy the panel stopped in the middle marked as interrupted, and kills it', async () => {
    const { service, config, mode, log, open } = setup()
    config.offsite!.args = mode('hang')
    const name = await take(service)
    await vi.waitFor(() => expect(log()).toHaveLength(1), { timeout: 10_000 })
    service.dispose()
    await service.copiesIdle()
    const pids = log()[0]!.split(' ').slice(1).map(Number)
    await vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 5000 })
    expect(service.view().copies?.failing).toBeUndefined()
    expect(open().list().find(file => file.name === name)?.copy).toMatchObject({ status: 'failed', reason: expect.stringContaining('the panel stopped') })
  })
})
