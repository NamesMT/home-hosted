import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { SecretsStore } from '#src/config/secrets'
import { extractZip, listZip } from '#src/providers/archive'
import { BackupService } from '#src/services/backups'
import { backupsSchema } from '#src/shared/contracts'

const PASSWORD = ' correct horse battery staple '
const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

function setup(schedule: Record<string, unknown> = { intervalMs: 60_000, encrypt: true }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-backup-enc-'))
  dirs.push(root)
  const settingsPath = path.join(root, 'settings.json')
  fs.writeFileSync(settingsPath, '{}\n')
  const secrets = new SecretsStore(path.join(root, '.control-secrets.json'), undefined, 'global')
  const config = backupsSchema({ schedule })
  if (config instanceof type.errors)
    throw new Error(config.summary)
  const service = new BackupService({
    dataRoot: root,
    getConfig: () => config,
    getSources: () => ({
      globalSettingsPath: settingsPath,
      globalSecretsPath: secrets.path,
      tlsDir: path.join(root, '.tls'),
      registryPath: path.join(root, 'workspaces.json'),
      includePaths: [],
      workspaces: [],
    }),
    getSchedulePassword: () => secrets.backupPassword,
  })
  return { root, secrets, service }
}

async function unpack(root: string, archive: string, password?: string): Promise<string> {
  const target = path.join(root, `out-${path.basename(archive)}`)
  fs.mkdirSync(target)
  const names = (await listZip(archive)).map(entry => entry.name)
  await extractZip(archive, target, { names, ...(password === undefined ? {} : { password }) })
  return target
}

describe('an encrypted schedule', () => {
  it('writes an archive only the stored password opens', async () => {
    const { root, secrets, service } = setup()
    secrets.setBackupPassword(PASSWORD)
    service.tick()
    await vi.waitFor(() => expect(service.view().lastAutomaticAt).not.toBeNull(), { timeout: 15_000 })

    const file = service.list()[0]!
    expect(file.encrypted).toBe(true)
    const archive = service.resolve(file.name)!
    await expect(unpack(root, archive, 'wrong')).rejects.toThrow()
    fs.rmSync(path.join(root, `out-${file.name}`), { recursive: true, force: true })
    // Exactly as typed, spaces included.
    expect(fs.existsSync(path.join(await unpack(root, archive, PASSWORD), 'manifest.json'))).toBe(true)
  })

  it('fails the pass without a password instead of writing a plain archive', async () => {
    const { service } = setup()
    service.tick()
    await vi.waitFor(() => expect(service.view().scheduleError?.message).toMatch(/no backup password is stored/), { timeout: 15_000 })
    expect(service.list()).toEqual([])
  })

  it('is named in the plan of a restore that would switch it off', async () => {
    const { root, service } = setup()
    fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA } }))
    const made = await service.create()
    const plan = await service.restore(service.resolve(made.file!.name)!, { confirm: false })
    expect(plan.items.find(item => item.labelKey === 'settings.backup.entryGlobalSettings')).toMatchObject({ noteKey: 'settings.backup.noteEncryptionOff' })
  })

  it('is joined in that plan by two-step sign-in, for the accounts that would lose it', async () => {
    const { secrets, service } = setup()
    for (const id of ['before', 'after']) secrets.createAccount({ id, scopes: ['admin'] })
    secrets.setTwoStep('before', { secret: 'KEY', recovery: [] })
    const made = await service.create()
    const note = async () => (await service.restore(service.resolve(made.file!.name)!, { confirm: false })).items.filter(item => item.noteKey === 'settings.backup.noteTwoStepOff').map(item => item.noteParams)
    expect(await note()).toEqual([])
    secrets.setTwoStep('after', { secret: 'KEY', recovery: [] })
    expect(await note()).toEqual([{ accounts: 'after' }, { accounts: 'after' }])
  })

  it('leaves a schedule that never asked for it plain', async () => {
    const { secrets, service } = setup({ intervalMs: 60_000 })
    secrets.setBackupPassword(PASSWORD)
    service.tick()
    await vi.waitFor(() => expect(service.view().lastAutomaticAt).not.toBeNull(), { timeout: 15_000 })
    expect(service.list()[0]!.encrypted).toBe(false)
  })
})

describe('the stored backup password', () => {
  it('sits in the 0600 secrets file and survives other writes', () => {
    const { secrets } = setup()
    secrets.setBackupPassword(PASSWORD)
    secrets.createAccount({ id: 'ops', scopes: ['admin'] })
    expect(new SecretsStore(secrets.path, undefined, 'global').backupPassword).toBe(PASSWORD)
    if (process.platform !== 'win32')
      expect(fs.statSync(secrets.path).mode & 0o777).toBe(0o600)

    secrets.setBackupPassword(null)
    expect(secrets.backupPasswordSet).toBe(false)
    expect(fs.readFileSync(secrets.path, 'utf8')).not.toContain('backupPassword')
  })

  it('is in no archive: whole, picked by name, or as a listed item', async () => {
    const { root, secrets, service } = setup()
    secrets.setBackupPassword(PASSWORD)
    secrets.createAccount({ id: 'ops', scopes: ['admin'] })
    expect(JSON.stringify(service.selection().entries)).not.toContain('backupPassword')
    expect(JSON.stringify([service.view(), service.selection()])).not.toContain(PASSWORD.trim())

    for (const include of [undefined, ['global:secrets'], ['global:settings', 'global:secrets:backupPassword', 'global:secrets:accounts']]) {
      const made = await service.create({ include })
      expect(made.error).toBeUndefined()
      const out = await unpack(root, service.resolve(made.file!.name)!)
      const text = fs.readFileSync(path.join(out, 'global', 'secrets.json'), 'utf8')
      expect(text, 'the rest of the secrets still travel').toContain('ops')
      expect(text).not.toContain(PASSWORD.trim())
      expect(text).not.toContain('backupPassword')
    }
  })

  it('survives a restore of the global secrets', async () => {
    const { secrets, service } = setup()
    secrets.createAccount({ id: 'ops', scopes: ['admin'] })
    const made = await service.create()
    secrets.setBackupPassword(PASSWORD)
    const plan = await service.restore(service.resolve(made.file!.name)!, { confirm: true })
    expect(plan.error).toBeUndefined()
    expect(plan.appliedIds).toContain('global:secrets')
    expect(secrets.backupPassword).toBe(PASSWORD)
  })
})
