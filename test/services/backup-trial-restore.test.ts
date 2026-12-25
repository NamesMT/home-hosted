import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOfflineBackup } from '#src/cli/backup-offline'
import { createZip, extractZip, listZip } from '#src/providers/archive'
import { cliArgv, runCli } from '../support/run-cli'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function stamped(config: Record<string, unknown>): string {
  return `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, ...config })}\n`
}

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-trial-'))
  dirs.push(home)
  const hh = path.join(home, '.hh')
  const data = path.join(home, 'data')
  fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
  fs.mkdirSync(data)
  fs.writeFileSync(path.join(data, 'rows.txt'), 'original row\n'.repeat(50))
  fs.writeFileSync(path.join(hh, 'settings.json'), stamped({ control: {} }))
  fs.writeFileSync(path.join(hh, 'workspaces.json'), `${JSON.stringify({ workspaces: [{ id: 'default', label: 'default' }] })}\n`)
  fs.writeFileSync(path.join(hh, 'default', 'settings.json'), stamped({}))
  const servers = (list: Record<string, unknown>[]): void =>
    fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), stamped({ servers: list }))
  servers([{ id: 'db', command: 'node', backupPaths: [data] }])
  // Read again each time, as each command does.
  const open = () => createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') }).service
  return { home, hh, data, servers, open }
}

async function take(fixture: ReturnType<typeof makeHome>, options: Parameters<ReturnType<typeof fixture.open>['create']>[0] = {}): Promise<string> {
  const service = fixture.open()
  const made = await service.create(options)
  expect(made.error).toBeUndefined()
  return service.resolve(made.file!.name)!
}

/** Unpacks an archive, lets `change` edit the tree, and packs it again. */
async function repack(archive: string, change: (tree: string) => void): Promise<void> {
  const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-trial-tree-'))
  dirs.push(tree)
  await extractZip(archive, tree, { names: (await listZip(archive)).map(entry => entry.name) })
  change(tree)
  await createZip(tree, archive)
}

describe('a trial restore', () => {
  it('restores everything into a temporary folder and leaves this machine as it was', async () => {
    const fixture = makeHome()
    const archive = await take(fixture)
    fs.writeFileSync(path.join(fixture.data, 'rows.txt'), 'newer')
    const before = fs.readdirSync(fixture.hh, { recursive: true }).sort()

    const result = await fixture.open().test(archive)

    expect(result).toMatchObject({ ok: true, encrypted: false, problems: [], missing: [] })
    expect(result.restored).toContainEqual({ id: `workspace:default:data:${fixture.data}`, label: fixture.data, files: 1, bytes: 650 })
    expect(result.restored.map(item => item.id)).toEqual(expect.arrayContaining(['global:settings', 'workspace:default:settings', 'workspace:default:servers']))
    expect(fs.readFileSync(path.join(fixture.data, 'rows.txt'), 'utf8')).toBe('newer')
    expect(fs.readdirSync(fixture.hh, { recursive: true }).sort(), 'nothing is left behind').toEqual(before)
  })

  it('lists what this machine has and the archive does not', async () => {
    const fixture = makeHome()
    const archive = await take(fixture, { exclude: ['global:settings'] })
    const added = path.join(fixture.home, 'added')
    fs.mkdirSync(added)
    fixture.servers([
      { id: 'db', command: 'node', backupPaths: [fixture.data] },
      { id: 'new', command: 'node', backupPaths: [added, path.join(fixture.home, 'absent')], dump: { command: process.execPath, args: ['-e', ''] } },
    ])

    const result = await fixture.open().test(archive)
    expect(result.ok).toBe(true)
    expect(result.missing.map(item => item.id)).toEqual(['global:settings', `workspace:default:data:${added}`, 'workspace:default:dump:new'])
  })

  it('fails on a config this release cannot read, and on data nothing declares', async () => {
    const fixture = makeHome()
    const archive = await take(fixture)
    await repack(archive, tree => fs.writeFileSync(path.join(tree, 'workspaces', 'default', 'servers.config.json'), '{ "servers": 5 }'))
    const result = await fixture.open().test(archive)
    expect(result.ok).toBe(false)
    expect(result.problems.join('\n')).toContain('the archive\'s servers are not valid')
    expect(result.problems.join('\n')).toContain(fixture.data)
  })

  it('says when a dump is missing, and when nothing would load it', async () => {
    const fixture = makeHome()
    const dump = { command: process.execPath, args: ['-e', 'require("fs").writeFileSync(process.argv[1] + "/rows.sql", "x")', '{dumpDir}'] }
    fixture.servers([{ id: 'db', command: 'node', dump }])
    const archive = await take(fixture)
    const kept = await fixture.open().test(archive)
    expect(kept.ok).toBe(true)
    expect(kept.notes.join('\n')).toContain('no load hook')
    await repack(archive, tree => fs.rmSync(path.join(tree, 'dumps'), { recursive: true }))
    const result = await fixture.open().test(archive)
    expect(result.problems).toContain('the dump of "db" is empty or missing')
  })

  it('finds a damaged file, which a real restore refuses too', async () => {
    const fixture = makeHome()
    const archive = await take(fixture)
    const names = (await listZip(archive)).map(entry => entry.name)
    const name = names.find(entry => entry.endsWith('rows.txt'))!
    const bytes = fs.readFileSync(archive)
    // The stored checksum, in the central directory: 30 bytes before the last mention of the name.
    const at = bytes.lastIndexOf(Buffer.from(name)) - 30
    bytes[at] = bytes[at]! ^ 0xFF
    fs.writeFileSync(archive, bytes)

    const result = await fixture.open().test(archive)
    expect(result.ok).toBe(false)
    const plan = await fixture.open().restore(archive, { confirm: true })
    expect(plan.error).toBeDefined()
    expect(plan.applied).toEqual([])
  })

  it.runIf(process.platform !== 'win32')('copes with a read-only folder, in a backup and in a test', async () => {
    const fixture = makeHome()
    const locked = path.join(fixture.data, 'locked')
    fs.mkdirSync(locked)
    fs.writeFileSync(path.join(locked, 'file'), 'x')
    fs.chmodSync(locked, 0o555)
    try {
      const archive = await take(fixture)
      expect(await fixture.open().test(archive)).toMatchObject({ ok: true, notes: [] })
      expect(fs.readdirSync(path.dirname(archive)).filter(name => name.startsWith('.'))).toEqual([])
    }
    finally {
      fs.chmodSync(locked, 0o755)
    }
  })

  it('sweeps what an earlier process with our pid left, and follows no link while doing so', async () => {
    const fixture = makeHome()
    const archive = await take(fixture)
    const left = path.join(path.dirname(archive), `.staging-${process.pid}-${Date.now() - 60_000}0`)
    fs.mkdirSync(left)
    const running = path.join(path.dirname(archive), `.staging-${process.ppid}-${Date.now()}0`)
    fs.mkdirSync(running)
    if (process.platform !== 'win32')
      fs.symlinkSync(fixture.data, path.join(path.dirname(archive), `.staging-${process.pid}-${Date.now()}9`))
    await fixture.open().test(archive)
    expect(fs.readdirSync(path.dirname(archive)).filter(name => name.startsWith('.staging'))).toEqual([path.basename(running)])
    expect(fs.existsSync(path.join(fixture.data, 'rows.txt'))).toBe(true)
  })

  it.runIf(process.platform !== 'win32')('leaves nothing unpacked when a test or a backup is interrupted, and lets nobody else read it meanwhile', async () => {
    const fixture = makeHome()
    for (let index = 0; index < 60; index++) fs.writeFileSync(path.join(fixture.data, `blob-${index}`), randomBytes(1024 * 1024))
    const archive = await take(fixture)
    const dir = path.dirname(archive)
    const unpacked = () => fs.readdirSync(dir).filter(name => /^\.(?:test|staging)-/.test(name))
    for (const command of [['test', path.basename(archive)], ['create', '--all', '--confirm']]) {
      const [executable, ...argv] = cliArgv(['backup', ...command], fixture.home)
      const child = spawn(executable, argv, { stdio: 'ignore' })
      const ended = once(child, 'exit')
      await vi.waitFor(() => expect(unpacked()).toHaveLength(1), { timeout: 20_000, interval: 5 })
      expect(fs.statSync(path.join(dir, unpacked()[0]!)).mode & 0o777).toBe(0o700)
      child.kill('SIGINT')
      expect((await ended)[0]).toBe(130)
      expect(unpacked()).toEqual([])
    }
  }, 30_000)

  it('asks for the password of an encrypted archive', async () => {
    const fixture = makeHome()
    const archive = await take(fixture, { password: 'correct horse' })
    expect(await fixture.open().test(archive)).toMatchObject({ ok: false, encrypted: true, needsPassword: true })
    expect(await fixture.open().test(archive, 'wrong')).toMatchObject({ ok: false, needsPassword: true, problems: ['the password is wrong'] })
    expect(await fixture.open().test(archive, 'correct horse')).toMatchObject({ ok: true, encrypted: true, needsPassword: false })
  })

  it('is `backup test`, which exits 1 when something would not come back', async () => {
    const fixture = makeHome()
    const archive = await take(fixture)
    const run = async (...args: string[]) => await runCli(['--home', fixture.home, 'backup', 'test', ...args])
    const good = await run(path.basename(archive))
    expect(good.status, good.stderr).toBe(0)
    expect(good.stdout).toContain('everything in this archive can be restored, and nothing of this machine is missing')

    fs.truncateSync(archive, 200)
    const bad = await run('--from', archive, '--json')
    expect(bad.status).toBe(1)
    expect(JSON.parse(bad.stdout)).toMatchObject({ action: 'test', ok: false })
    expect((await run()).stderr).toContain('test needs an archive')
  })
})
