import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createOfflineBackup } from '#src/cli/backup-offline'
import { entryStatePath, readEntryState } from '#src/providers/entry-state'
import { nannyStatePath, writeNannyState } from '#src/providers/nanny'
import { serveNannyProof } from '#src/providers/nanny-proof'
import { runCli } from '../support/run-cli'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function makeHome(servers: Record<string, unknown>[] = [{ id: 'db', command: 'node' }]): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-offline-'))
  dirs.push(home)
  const hh = path.join(home, '.hh')
  fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
  fs.writeFileSync(path.join(hh, 'settings.json'), '{"control":{}}\n')
  fs.writeFileSync(path.join(hh, 'workspaces.json'), `${JSON.stringify({ workspaces: [{ id: 'default', label: 'default' }] })}\n`)
  fs.writeFileSync(path.join(hh, 'default', 'settings.json'), '{}\n')
  fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, servers })}\n`)
  return home
}

describe('the offline backup service', () => {
  it('builds sources from the files, with no panel', async () => {
    const home = makeHome()
    const { service } = createOfflineBackup({ hhDir: path.join(home, '.hh'), settingsPath: path.join(home, '.hh', 'settings.json') })
    await service.warm()

    const ids = service.selection().entries.map(entry => entry.id)
    expect(ids).toContain('global:settings')
    expect(ids).toContain('workspace:default')
  })

  it('creates an archive and reads it back without a panel', async () => {
    const home = makeHome()
    const hh = path.join(home, '.hh')
    const data = path.join(home, 'data')
    fs.mkdirSync(data, { recursive: true })
    fs.writeFileSync(path.join(data, 'f.txt'), 'hello')
    fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, servers: [{ id: 'db', command: 'node', backupPaths: [data] }] })}\n`)

    const { service } = createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') })
    await service.warm()
    const created = await service.create({})
    expect(created.ok, created.error).toBe(true)

    const listing = service.list()
    expect(listing.map(file => file.name)).toContain(created.file!.name)
  })

  it('archives the workspace config the panel would read, byte for byte', async () => {
    const home = makeHome([{ id: 'web', command: 'node', port: 8080 }])
    const hh = path.join(home, '.hh')
    const { service } = createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') })
    await service.warm()

    const created = await service.create({})
    expect(created.ok, created.error).toBe(true)

    const { listZip, extractZip } = await import('#src/providers/archive')
    const archive = path.join(hh, '.backups', created.file!.name)
    expect((await listZip(archive)).map(entry => entry.name)).toContain('workspaces/default/servers.config.json')

    const out = path.join(home, 'unpacked')
    await extractZip(archive, out, { names: ['workspaces/default/servers.config.json'] })
    const archived = JSON.parse(fs.readFileSync(path.join(out, 'workspaces/default/servers.config.json'), 'utf8')) as { servers?: Array<{ id: string }> }
    expect(archived.servers?.map(server => server.id), 'the entry must be in the archive, not just its data').toEqual(['web'])
  })

  it('writes the staged load where the supervisor will find it', async () => {
    const home = makeHome()
    const hh = path.join(home, '.hh')
    // Needs a dump hook: without one nothing is staged and the assertion below passes for the wrong reason.
    fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({
      meta: { writtenBy: 'test', schema: 2 },
      servers: [{
        id: 'db',
        command: 'node',
        dump: { command: process.execPath, args: ['-e', 'require("node:fs").writeFileSync(process.argv[1] + "/db.archive", "D")', '{dumpDir}'] },
        load: { command: 'node', args: ['-e', '0'] },
      }],
    })}\n`)

    const { service } = createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') })
    await service.warm()
    await service.create({})
    const archive = path.join(hh, '.backups', service.list()[0]!.name)
    const plan = await service.restore(archive, { confirm: true })
    expect(plan.error, plan.error).toBeUndefined()

    const stateFile = entryStatePath(path.join(hh, 'default', '.state'), 'db')
    expect(fs.existsSync(stateFile), `expected ${stateFile}`).toBe(true)
    const state = readEntryState(stateFile)
    expect(state, 'readEntryState must accept what we wrote').not.toBeNull()
    expect(state?.pendingLoad).toContain('pending-load')
    expect(state?.bootstrapDone, 'a staged load must not claim the bootstrap ran').toBe(false)
  })

  it('protects an idle or unreachable proof-capable entry during offline restore planning', async () => {
    const hh = path.join(makeHome(), '.hh')
    const file = nannyStatePath(path.join(hh, 'default', '.state'), 'app')
    const state = { serverId: 'app', nannyPid: process.pid, childPid: null, logFile: '', startedAt: Date.now(), heartbeatAt: 1 }
    const endpoint = await serveNannyProof(() => state, file)
    const backup = createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') })
    try {
      writeNannyState(file, { ...state, proof: endpoint.proof })
      expect(await backup.runningNow()).toContainEqual({ workspaceId: 'default', serverId: 'app' })
    }
    finally {
      endpoint.close()
    }
    expect(await backup.runningNow()).toContainEqual({ workspaceId: 'default', serverId: 'app' })
    writeNannyState(file, { ...state, proof: endpoint.proof, lastExit: { at: Date.now(), code: 0, signal: null, runtimeMs: 10 } })
    expect(await backup.runningNow()).toEqual([])
  })

  it('reports a persistent entry that is still running, from its state file', async () => {
    const home = makeHome()
    const hh = path.join(home, '.hh')
    const stateDir = path.join(hh, 'default', '.state')
    fs.mkdirSync(stateDir, { recursive: true })
    // A live nanny (this process) with a fresh heartbeat: the panel is down, but the persistent entry is not.
    fs.writeFileSync(path.join(stateDir, 'gitea.json'), `${JSON.stringify({
      serverId: 'gitea',
      nannyPid: process.pid,
      childPid: null,
      startedAt: Date.now() - 60_000,
      logFile: path.join(hh, 'default', '.logs', 'gitea.log'),
      heartbeatAt: Date.now(),
    })}\n`)

    const { runningNow } = createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') })
    expect((await runningNow()).map(entry => entry.serverId)).toContain('gitea')
  })
})

describe('the offline backup service on a fresh home', () => {
  it('reads a missing config as the seed without creating any file', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-offline-fresh-'))
    dirs.push(home)
    const hh = path.join(home, '.hh')
    const { service } = createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') })
    await service.warm()

    expect(service.selection().entries.length).toBeGreaterThan(0)
    expect(fs.existsSync(hh), 'nothing under .hh may be created by a read').toBe(false)
  })
})

describe('the backup list column', () => {
  it('renders the archive time in the host zone, as the panel spells a date', async () => {
    const home = makeHome()
    const hh = path.join(home, '.hh')
    fs.mkdirSync(path.join(hh, '.backups'), { recursive: true })
    // `03:11:43.654Z` is 10:11:43 +07:00; the name must satisfy ARCHIVE_NAME or the list hides it.
    fs.writeFileSync(path.join(hh, '.backups', 'backup-2026-11-17-03-11-43-654.zip'), 'x')

    const listed = runCli(['backup', 'list'], { home })
    expect(listed.status, listed.stderr).toBe(0)

    const line = listed.stdout.split('\n').find(text => text.includes('backup-2026-11-17-03-11-43-654'))!
    expect(line).toBeDefined()
    const expected = (() => {
      const date = new Date(Date.UTC(2026, 10, 17, 3, 11, 43, 654))
      const pad = (value: number): string => String(value).padStart(2, '0')
      return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
    })()
    expect(line, 'the column follows the host zone, in ISO').toContain(expected)
    // Skipped in a UTC zone, where the local and UTC spellings are identical.
    if (new Date().getTimezoneOffset() !== 0)
      expect(line).not.toContain('03:11:43')
  })
})

describe('the off-site copy with no panel running', () => {
  it('is finished by `backup create`, and its result is in both lists', async () => {
    const home = makeHome()
    const remote = path.join(home, 'remote')
    fs.mkdirSync(remote)
    const script = path.join(import.meta.dirname, '../support/offsite-copy.mjs')
    fs.writeFileSync(path.join(home, '.hh', 'settings.json'), JSON.stringify({
      control: {},
      backups: { offsite: { enabled: true, allowUnencrypted: true, command: process.execPath, args: [script, 'copy', '{archive}', remote] } },
    }))

    const created = await runCli(['backup', 'create', '--all', '--confirm'], { home })
    expect(created.status, created.stderr).toBe(0)
    expect(created.stdout).toMatch(/off-site copy: .*copied/)
    expect(fs.readdirSync(remote).filter(name => name.endsWith('.zip'))).toHaveLength(1)

    const json = await runCli(['backup', 'create', '--all', '--confirm', '--json'], { home })
    expect(JSON.parse(json.stdout), 'nothing but the answer on stdout').toMatchObject({ file: { copy: { status: 'copied' } } })

    const text = await runCli(['backup', 'list'], { home })
    expect(text.stdout).toMatch(/off-site copy: .*copied/)
    const listed = await runCli(['backup', 'list', '--json'], { home })
    expect(JSON.parse(listed.stdout)).toMatchObject({ files: [{ copy: { status: 'copied', automatic: false } }, { copy: { status: 'copied' } }] })
  })
  it('sends an archive again on request, and fails when that fails', async () => {
    const home = makeHome()
    const remote = path.join(home, 'remote')
    fs.mkdirSync(remote)
    const settings = (mode: string, enabled = true): void => fs.writeFileSync(path.join(home, '.hh', 'settings.json'), JSON.stringify({
      control: {},
      backups: { offsite: { enabled, allowUnencrypted: true, command: process.execPath, args: [path.join(import.meta.dirname, '../support/offsite-copy.mjs'), mode, '{archive}', remote] } },
    }))
    settings('copy', false)
    await runCli(['backup', 'create', '--all', '--confirm'], { home })
    const name = fs.readdirSync(path.join(home, '.hh', '.backups')).find(file => file.endsWith('.zip'))!

    expect((await runCli(['backup', 'copy', name], { home })).stderr).toContain('switched off')
    settings('copy')
    expect((await runCli(['backup', 'copy', 'nope.zip'], { home })).stderr).toContain('no backup named')
    const sent = await runCli(['backup', 'copy', name], { home })
    expect(sent.status, sent.stderr).toBe(0)
    expect(sent.stdout).toMatch(/off-site copy: .*copied/)
    expect(fs.existsSync(path.join(remote, name))).toBe(true)

    settings('fail')
    const failed = await runCli(['backup', 'copy', name, '--json'], { home })
    expect(failed.status).toBe(1)
    expect(JSON.parse(failed.stdout)).toMatchObject({ action: 'copy', name, copy: { status: 'failed' } })
  })
})

describe('the password of automatic backups with no panel running', () => {
  it('is stored without being printed, and kept while it is in use', async () => {
    const home = makeHome()
    const secrets = path.join(home, '.hh', '.control-secrets.json')
    const stored = await runCli(['backup', 'password'], { home, env: { HHOSTED_BACKUP_PASSWORD: 'correct-horse' } })
    expect(stored.status, stored.stderr).toBe(0)
    expect(stored.stdout + stored.stderr).not.toContain('correct-horse')
    expect(JSON.parse(fs.readFileSync(secrets, 'utf8'))).toMatchObject({ backupPassword: 'correct-horse' })

    const settings = path.join(home, '.hh', 'settings.json')
    fs.writeFileSync(settings, JSON.stringify({ control: {}, backups: { schedule: { encrypt: true } } }))
    expect((await runCli(['backup', 'password', '--unset'], { home })).status).toBe(1)
    fs.writeFileSync(settings, JSON.stringify({ control: {} }))
    expect((await runCli(['backup', 'password', '--unset'], { home })).status).toBe(0)
    expect(fs.readFileSync(secrets, 'utf8')).not.toContain('correct-horse')
    expect((await runCli(['backup', 'password'], { home })).stderr).toContain('HHOSTED_BACKUP_PASSWORD')
  })
})
