import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOfflineBackup } from '#src/cli/backup-offline'
import { makeZip } from '../support/backup-outcome'
import { runCli } from '../support/run-cli'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

const stamped = (config: Record<string, unknown>): string => `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, ...config })}\n`

/** Two servers with data and secrets, archived; then everything about both changes. */
async function changedSince() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-restore-one-'))
  dirs.push(home)
  const hh = path.join(home, '.hh')
  const file = (name: string): string => path.join(hh, 'default', name)
  const data = (id: string): string => path.join(home, id)
  const write = (servers: Record<string, unknown>[], secrets: Record<string, unknown>): void => {
    fs.writeFileSync(file('servers.config.json'), stamped({ servers }))
    fs.writeFileSync(file('.secrets.json'), JSON.stringify(secrets))
  }
  fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
  fs.writeFileSync(path.join(hh, 'settings.json'), stamped({ control: { label: 'then' } }))
  fs.writeFileSync(path.join(hh, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'default' }] }))
  fs.writeFileSync(file('settings.json'), stamped({}))
  for (const id of ['wiki', 'shop']) {
    fs.mkdirSync(data(id))
    fs.writeFileSync(path.join(data(id), 'rows'), 'then')
  }
  const entry = (id: string, command: string): Record<string, unknown> => ({ id, command, secretEnv: ['KEY'], dataEnvs: { DATA: data(id) } })
  write([entry('wiki', 'then'), entry('shop', 'then')], { serverEnv: { wiki: { KEY: 'then' }, shop: { KEY: 'then' } }, telegram: { bot: 'then' } })
  const open = () => createOfflineBackup({ hhDir: hh, settingsPath: path.join(hh, 'settings.json') }).service
  const service = open()
  const archive = service.resolve((await service.create({})).file!.name)!

  fs.writeFileSync(path.join(hh, 'settings.json'), stamped({ control: { label: 'now' } }))
  write([entry('shop', 'now'), entry('wiki', 'now'), entry('later', 'now')], { serverEnv: { wiki: { KEY: 'now', NEW: 'now' }, shop: { KEY: 'now' } }, telegram: { bot: 'now' } })
  for (const id of ['wiki', 'shop']) fs.writeFileSync(path.join(data(id), 'rows'), 'now')

  const now = () => ({
    label: (JSON.parse(fs.readFileSync(path.join(hh, 'settings.json'), 'utf8')) as any).control.label,
    servers: (JSON.parse(fs.readFileSync(file('servers.config.json'), 'utf8')) as any).servers.map((server: any) => `${server.id} ${server.command}`),
    secrets: JSON.parse(fs.readFileSync(file('.secrets.json'), 'utf8')),
    data: Object.fromEntries(['wiki', 'shop'].map(id => [id, fs.readFileSync(path.join(data(id), 'rows'), 'utf8')])),
  })
  return { home, hh, file, data, archive, open, write, entry, now }
}

describe('restoring one server', () => {
  it('brings back its entry, secrets and data, and leaves everything else as it is', async () => {
    const { archive, open, now, data } = await changedSince()
    const plan = await open().restore(archive, { confirm: false, server: { id: 'wiki' } })
    expect(plan.items.map(item => [item.id, item.selected])).toEqual([
      [`workspace:default:data:${data('wiki')}`, true],
      ['workspace:default:server-secrets:wiki', true],
      ['workspace:default:server:wiki', true],
    ])
    expect(now().servers, 'a plan writes nothing').toEqual(['shop now', 'wiki now', 'later now'])

    const service = open()
    const reload = vi.fn()
    Object.assign((service as unknown as { options: object }).options, { onRestored: reload })
    const result = await service.restore(archive, { confirm: true, server: { id: 'wiki' } })
    expect(result.error).toBeUndefined()
    expect(reload, 'the panel reads the entry at once').toHaveBeenCalledOnce()
    expect(now()).toEqual({
      label: 'now',
      servers: ['shop now', 'wiki then', 'later now'],
      secrets: { serverEnv: { wiki: { KEY: 'then' }, shop: { KEY: 'now' } }, telegram: { bot: 'now' } },
      data: { wiki: 'then', shop: 'now' },
    })
  })

  it('adds a server that was removed, and keeps the part left out', async () => {
    const { archive, open, now, write, entry } = await changedSince()
    write([entry('shop', 'now')], {})
    await open().restore(archive, { confirm: true, server: { workspaceId: 'default', id: 'wiki' }, exclude: ['workspace:default:server-secrets:wiki'] })
    expect(now()).toMatchObject({ servers: ['shop now', 'wiki then'], secrets: {}, data: { wiki: 'then', shop: 'now' } })
  })

  it('restores the data alone to where the config of now declares it', async () => {
    const { archive, open, now, write, entry, home, file } = await changedSince()
    const moved = path.join(home, 'moved')
    write([{ ...entry('wiki', 'now'), dataEnvs: { DATA: moved } }], {})
    await open().restore(archive, { confirm: true, server: { id: 'wiki' }, include: ['workspace:default:data'] })
    expect(fs.readFileSync(path.join(moved, 'rows'), 'utf8')).toBe('then')
    expect(now()).toMatchObject({ servers: ['wiki now'], data: { wiki: 'now' } })
    expect(fs.existsSync(file('servers.config.json'))).toBe(true)
  })

  it('restores a folder it shares, though it was archived under the other server', async () => {
    const { open, write, entry, data, now } = await changedSince()
    const shared = { DATA: data('shop') }
    write([entry('shop', 'then'), { ...entry('wiki', 'then'), dataEnvs: shared }], {})
    fs.writeFileSync(path.join(data('shop'), 'rows'), 'shared')
    const service = open()
    const archive = service.resolve((await service.create({})).file!.name)!
    fs.writeFileSync(path.join(data('shop'), 'rows'), 'now')
    await open().restore(archive, { confirm: true, server: { id: 'wiki' } })
    expect(now().data.shop).toBe('shared')
  })

  it('takes each folder from where the archive holds it: its own, another server\'s, or inside a parent', async () => {
    const { home, hh, open, write, now } = await changedSince()
    const at = (...parts: string[]): string => path.join(home, ...parts)
    const folders = { shared: at('shared', 'web'), own: at('zuploads', 'web'), extra: at('srv', 'web'), beside: at('srv', 'beside') }
    const fill = (text: string): void => Object.entries(folders).forEach(([name, dir]) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'rows'), `${name} ${text}`)
    })
    const read = () => Object.fromEntries(Object.entries(folders).map(([name, dir]) => [name, fs.readFileSync(path.join(dir, 'rows'), 'utf8')]))
    fs.writeFileSync(path.join(hh, 'settings.json'), stamped({ control: { label: 'then' }, backups: { includePaths: [at('srv')] } }))
    const servers = [{ id: 'other', command: 'x', backupPaths: [at('shared')] }, { id: 'web', command: 'then', backupPaths: [folders.shared, folders.own, folders.extra, at('never-there')] }]
    write(servers, {})
    fill('then')
    const service = open()
    const archive = service.resolve((await service.create({})).file!.name)!
    fill('now')

    const plan = await open().restore(archive, { confirm: false, server: { id: 'web' } })
    expect(plan.skippedItems).toEqual([expect.objectContaining({ label: at('never-there') })])
    expect(plan.items.find(item => item.label === folders.shared)?.note).toBe('also replaces data of other')
    const result = await open().restore(archive, { confirm: true, server: { id: 'web' } })
    expect(result.error).toBeUndefined()
    expect(read()).toEqual({ shared: 'shared then', own: 'own then', extra: 'extra then', beside: 'beside now' })
    expect(now().servers).toEqual(['other x', 'web then'])
  })

  it('takes an archive from another machine: by name, never by guess', async () => {
    const { home, open, hh, write, now } = await changedSince()
    const at = (...parts: string[]): string => path.join(home, ...parts)
    const archive = path.join(home, 'moved.zip')
    const server = { id: 'web', command: 'then', dataEnvs: { DATA: at('data') }, backupPaths: [at('deep', 'er', 'media'), at('up'), at('renamed')] }
    await makeZip(archive, {
      'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), hostname: 'h', data: [
        { slug: 'data', path: 'C:\\Users\\al\\web', origin: 'web:DATA', workspace: 'default' },
        { slug: 'up', path: 'C:\\Users\\al\\x\\y\\up', origin: 'web:backupPaths', workspace: 'default' },
        { slug: 'media', path: 'D:\\media', origin: 'web:backupPaths', workspace: 'default' },
        { slug: 'old', path: 'D:\\old', origin: 'web:backupPaths', workspace: 'default' },
      ] }),
      'workspaces/default/servers.config.json': stamped({ servers: [server] }),
      ...Object.fromEntries(['data', 'up', 'media', 'old'].map(slug => [`data/${slug}/rows`, slug])),
    })
    expect(fs.existsSync(hh)).toBe(true)
    write([], {})
    const result = await open().restore(archive, { confirm: true, server: { id: 'web' } })
    expect(result.error).toBeUndefined()
    expect(['data', 'up'].map(name => fs.readFileSync(at(name, 'rows'), 'utf8'))).toEqual(['data', 'up'])
    expect(fs.readFileSync(at('deep', 'er', 'media', 'rows'), 'utf8')).toBe('media')
    expect(fs.existsSync(at('renamed'))).toBe(false)
    expect(result.skippedItems).toEqual([expect.objectContaining({ label: at('renamed') })])
    expect(now().servers).toEqual(['web then'])
  })

  it('leaves the entry out by the id the plan gave its data, and puts nothing in a folder of another name', async () => {
    const { home, open, write, entry, data, archive } = await changedSince()
    const moved = path.join(home, 'moved')
    write([{ ...entry('wiki', 'now'), dataEnvs: { DATA: moved } }], {})
    await open().restore(archive, { confirm: true, server: { id: 'wiki' }, include: [`workspace:default:data:${data('wiki')}`] })
    expect(fs.readFileSync(path.join(moved, 'rows'), 'utf8')).toBe('then')

    write([{ id: 'wiki', command: 'x', backupPaths: [data('wiki'), data('shop')] }], {})
    const service = open()
    const both = service.resolve((await service.create({})).file!.name)!
    const other = path.join(home, 'other')
    write([{ id: 'wiki', command: 'x', backupPaths: [data('wiki'), other] }], {})
    const plan = await open().restore(both, { confirm: true, server: { id: 'wiki' }, exclude: ['workspace:default:server:wiki'] })
    expect(plan.applied).toEqual([data('wiki')])
    expect(fs.existsSync(other)).toBe(false)
  })

  it('restores a servers file that was written by hand when it was archived', async () => {
    const { open, file, now } = await changedSince()
    fs.writeFileSync(file('servers.config.json'), JSON.stringify({ servers: [{ id: 'web', command: 'then' }] }))
    const service = open()
    const archive = service.resolve((await service.create({})).file!.name)!
    expect(fs.readFileSync(file('servers.config.json'), 'utf8'), 'the live file stays as it is').not.toContain('meta')
    fs.writeFileSync(file('servers.config.json'), stamped({ servers: [] }))
    expect((await open().restore(archive, { confirm: true, server: { id: 'web' } })).error).toBeUndefined()
    expect(now().servers).toEqual(['web then'])
  })

  it('names a running server whose folder it replaces', async () => {
    const { archive, open, write, entry, data } = await changedSince()
    write([entry('wiki', 'now'), { ...entry('later', 'now'), dataEnvs: { DATA: path.join(data('wiki'), 'inner') } }], {})
    const service = open()
    const options = (service as unknown as { options: { getSources: () => object } }).options
    const { getSources } = options
    options.getSources = () => ({ ...getSources(), runningServers: () => [{ workspaceId: 'default', serverId: 'later' }] })
    const plan = await service.restore(archive, { confirm: false, server: { id: 'wiki' } })
    expect(plan.replacedUnderRunning).toEqual([{ workspaceId: 'default', serverId: 'later', path: data('wiki') }])
  })

  it('brings a removed server\'s webhook back, and never one that was replaced or ended', async () => {
    const { open, write, entry, now } = await changedSince()
    write([entry('wiki', 'then')], { deployHooks: { wiki: 'old', shop: 'x' } })
    const service = open()
    const archive = service.resolve((await service.create({})).file!.name)!
    write([entry('wiki', 'now')], { deployHooks: { shop: 'y' } })
    await open().restore(archive, { confirm: true, server: { id: 'wiki' } })
    expect(now().secrets.deployHooks).toEqual({ shop: 'y' })
    write([], { deployHooks: { shop: 'y' } })
    await open().restore(archive, { confirm: true, server: { id: 'wiki' } })
    expect(now().secrets.deployHooks).toEqual({ shop: 'y', wiki: 'old' })
  })

  it('puts the entry into a servers file written by hand', async () => {
    const { archive, open, now, file } = await changedSince()
    fs.writeFileSync(file('servers.config.json'), JSON.stringify({ servers: [{ id: 'shop', command: 'now' }] }))
    expect((await open().restore(archive, { confirm: true, server: { id: 'wiki' } })).error).toBeUndefined()
    expect(now().servers).toEqual(['shop now', 'wiki then'])
  })

  it('creates the workspace when this machine has lost it, with that server alone', async () => {
    const { archive, open, hh } = await changedSince()
    fs.writeFileSync(path.join(hh, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'other', label: 'other' }] }))
    fs.rmSync(path.join(hh, 'default'), { recursive: true })
    const result = await open().restore(archive, { confirm: true, server: { id: 'wiki' } })
    expect(result.createdWorkspaces).toEqual(['default'])
    const { servers } = JSON.parse(fs.readFileSync(path.join(hh, 'default', 'servers.config.json'), 'utf8')) as { servers: Array<{ id: string }> }
    expect(servers.map(server => server.id)).toEqual(['wiki'])
  })

  it('refuses before writing anything when it cannot finish', async () => {
    const { archive, open, now, file } = await changedSince()
    expect((await open().restore(archive, { confirm: true, server: { id: 'nope' } })).error).toBe('the archive has no server "nope" — it has default/wiki, default/shop')
    const service = open()
    fs.writeFileSync(file('servers.config.json'), '{ broken')
    const result = await service.restore(archive, { confirm: true, server: { id: 'wiki' } })
    expect(result.error).toContain('repair it first')
    expect(result.applied).toEqual([])
    expect(fs.readFileSync(file('servers.config.json'), 'utf8')).toBe('{ broken')
    fs.writeFileSync(file('servers.config.json'), stamped({ servers: [] }))
    expect(now().data.wiki).toBe('now')
  })

  it('works from the command line, which refuses --all beside it', async () => {
    const { home, archive, now } = await changedSince()
    const refused = runCli(['backup', 'restore', path.basename(archive), '--server', 'wiki', '--all', '--confirm'], { home })
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('leave --all out')
    const run = runCli(['backup', 'restore', path.basename(archive), '--server', 'wiki', '--confirm', '--json'], { home })
    expect(run.status, run.output).toBe(0)
    expect(now().servers).toEqual(['shop now', 'wiki then', 'later now'])
  })
})
