import type { BackupSources } from '#src/services/backups/sources'
import type { BackupsConfig, BackupScope } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { isInside } from '#src/helpers/path-inside'
import { projectDir } from '#src/helpers/paths'
import { acquireRestoreLock, acquireStateLock } from '#src/helpers/restore-lock'
import { appVersion } from '#src/helpers/version'
import * as archive from '#src/providers/archive'
import { createZip as createZipFile, extractZip, isZipArchive, listZip } from '#src/providers/archive'
import { BackupService } from '#src/services/backups'
import { admitArchive, isInsideResolved, isSafeArchiveEntry } from '#src/services/backups/archive-safety'
import { resolveBackupPaths, slugifyPath } from '#src/services/backups/paths'
import { JobsService } from '#src/services/jobs'
import { backupsSchema, serverSchema } from '#src/shared/contracts'

// An absolute root in the platform's own syntax; a POSIX `/srv/…` becomes `\srv\…` on Windows.
const fixtureRoot = path.parse(process.cwd()).root

async function makeZip(file: string, entries: Record<string, string>): Promise<void> {
  const writer = new ZipWriter(new Uint8ArrayWriter())
  for (const [name, content] of Object.entries(entries))
    await writer.add(name, new Uint8ArrayReader(Buffer.from(content)))
  fs.writeFileSync(file, await writer.close())
}

const dirs: string[] = []

afterEach(async () => {
  // A pass may still be removing its staging folder, which Windows refuses to delete twice at once.
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })))
})

function serverConfig(overrides: Record<string, unknown>) {
  const parsed = serverSchema({ id: 'app', command: 'node', ...overrides })
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  return { ...parsed, port: parsed.port ?? null }
}

interface Fixture {
  service: BackupService
  root: string
  dataRoot: string
  globalSettingsPath: string
  globalSecretsPath: string
  tlsDir: string
  registryPath: string
  workspaceSettingsPath: string
  serversPath: string
  jobsPath: string
  workspaceSecretsPath: string
  dataDir: string
  config: BackupsConfig
  sources: BackupSources
}

/** A fixed stamp cannot collide with a create() in the same test; the pid is what makes a leftover sweepable. */
function stagingName(pid: number, stamp = Date.now()): string {
  return `.staging-${pid}-${stamp}`
}

function reapedPid(): Promise<number> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['-e', '0'], { stdio: 'ignore' })
    const pid = child.pid!
    child.once('exit', () => resolve(pid))
  })
}

async function makeArchive(file: string, options: {
  registry?: unknown
  workspaces: Record<string, { servers?: Record<string, unknown>[] }>
  data?: Array<{ slug: string, path: string, origin?: string, workspace?: string }>
  files?: Record<string, string>
}): Promise<void> {
  const entries: Record<string, string> = {
    'manifest.json': JSON.stringify({
      version: 1,
      createdAt: Date.now(),
      hostname: 'elsewhere',
      schema: CONFIG_SCHEMA,
      data: options.data ?? [],
    }),
  }
  if (options.registry !== undefined)
    entries['global/workspaces.json'] = JSON.stringify(options.registry)
  for (const [id, content] of Object.entries(options.workspaces)) {
    entries[`workspaces/${id}/servers.config.json`] = JSON.stringify({
      meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
      servers: content.servers ?? [],
    })
  }
  await makeZip(file, { ...entries, ...options.files })
}

async function makeFixture(
  options: {
    keep?: number
    schedule?: { intervalMs: number, keep: number, scope?: BackupScope }
    enabled?: boolean
    dataPaths?: string[]
    includePaths?: string[]
    coverStateRoot?: boolean
    ignoreGenerated?: boolean
    jobs?: Array<Record<string, unknown>>
    globalSecrets?: string
    workspaceSecrets?: string
    onRestored?: () => void
    serverFields?: Record<string, unknown>
    onLoadPending?: (workspaceId: string, serverId: string, dumpDir: string) => void
  } = {},
): Promise<Fixture> {
  const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-backup-'))
  dirs.push(root)

  const dataRoot = path.join(root, '.hh')
  const globalSettingsPath = path.join(dataRoot, 'settings.json')
  const globalSecretsPath = path.join(dataRoot, '.control-secrets.json')
  const tlsDir = path.join(dataRoot, '.tls')
  const registryPath = path.join(dataRoot, 'workspaces.json')
  const workspaceDir = path.join(dataRoot, 'default')
  const workspaceSettingsPath = path.join(workspaceDir, 'settings.json')
  const serversPath = path.join(workspaceDir, 'servers.config.json')
  const jobsPath = path.join(workspaceDir, 'jobs.config.json')
  const workspaceSecretsPath = path.join(workspaceDir, '.secrets.json')
  const dataDir = path.join(root, 'data')

  fs.mkdirSync(workspaceDir, { recursive: true })
  fs.mkdirSync(tlsDir, { recursive: true })
  fs.writeFileSync(path.join(tlsDir, 'control.crt.pem'), 'CERT\n')
  fs.writeFileSync(path.join(tlsDir, 'control.key.pem'), 'KEY\n')
  fs.mkdirSync(dataDir, { recursive: true })
  fs.writeFileSync(path.join(dataDir, 'db.sqlite'), 'ORIGINAL\n')
  fs.writeFileSync(path.join(dataDir, 'empty.txt'), '')
  fs.writeFileSync(globalSecretsPath, options.globalSecrets ?? '{ "password": null }\n', { mode: 0o600 })
  fs.writeFileSync(registryPath, `${JSON.stringify({ $schema: './workspaces.schema.json', workspaces: [{ id: 'default', label: 'Default' }] }, null, 2)}\n`)
  fs.writeFileSync(workspaceSecretsPath, options.workspaceSecrets ?? '{ "telegram": null }\n', { mode: 0o600 })
  fs.writeFileSync(workspaceSettingsPath, `${JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, logs: {} }, null, 2)}\n`)

  const parsed = backupsSchema({ dir: '.backups', keep: options.keep ?? 5, enabled: options.enabled ?? true, includePaths: options.includePaths ?? (options.coverStateRoot === true ? [dataRoot] : []), ...(options.schedule === undefined ? {} : { schedule: options.schedule }) })
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)

  fs.writeFileSync(globalSettingsPath, `${JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, backups: parsed }, null, 2)}\n`)

  const dataEnvs: Record<string, string> = {}
  ;(options.dataPaths ?? [dataDir]).forEach((target, index) => {
    dataEnvs[index === 0 ? 'DATA_DIR' : `DATA_DIR_${index}`] = target
  })
  const servers = [serverConfig({
    id: 'app',
    dataEnvs,
    ...(options.ignoreGenerated === undefined ? {} : { backupIgnoreGenerated: options.ignoreGenerated }),
    ...options.serverFields,
  })]
  fs.writeFileSync(serversPath, `${JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers }, null, 2)}\n`)
  if (options.jobs !== undefined)
    fs.writeFileSync(jobsPath, `${JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, jobs: options.jobs }, null, 2)}\n`)

  const sources: BackupSources = {
    globalSettingsPath,
    globalSecretsPath,
    tlsDir,
    registryPath,
    includePaths: parsed.includePaths,
    workspaces: [{
      id: 'default',
      label: 'Default',
      settingsPath: workspaceSettingsPath,
      serversPath,
      jobsPath,
      secretsPath: workspaceSecretsPath,
      servers,
    }],
  }

  const service = new BackupService({
    dataRoot,
    onRestored: options.onRestored,
    onLoadPending: options.onLoadPending,
    getConfig: () => parsed,
    getSources: () => sources,
  })

  return {
    service,
    root,
    dataRoot,
    globalSettingsPath,
    globalSecretsPath,
    tlsDir,
    registryPath,
    workspaceSettingsPath,
    serversPath,
    jobsPath,
    workspaceSecretsPath,
    dataDir,
    config: parsed,
    sources,
  }
}

describe('slugifyPath', () => {
  it('produces a filesystem-safe name', () => {
    expect(slugifyPath('/home/user/.omniroute')).toMatch(/^home-user-omniroute-[0-9a-f]{8}$/)
    expect(slugifyPath('.')).toMatch(/^path-[0-9a-f]{8}$/)
    expect(slugifyPath(`/${'x'.repeat(200)}`).length).toBeLessThanOrEqual(80)
  })

  it('gives paths that read alike their own names', () => {
    const slugs = ['/srv/app-data', '/srv/app/data', '/srv/app data'].map(slugifyPath)
    expect(new Set(slugs).size).toBe(3)
  })
})

describe('resolveBackupPaths', () => {
  const appDir = path.join(fixtureRoot, 'app')
  const cacheDir = path.join(fixtureRoot, 'app-cache')
  const sharedDir = path.join(fixtureRoot, 'shared')
  const otherDir = path.join(fixtureRoot, 'other')

  it('turns each data env into a backed-up path and remembers its origin', () => {
    const paths = resolveBackupPaths([serverConfig({ dataEnvs: { DATA_DIR: appDir, CACHE_DIR: cacheDir } })])
    expect(paths).toEqual([
      { path: appDir, origin: 'app:DATA_DIR', included: true, note: null, ignoreGenerated: true },
      { path: cacheDir, origin: 'app:CACHE_DIR', included: true, note: null, ignoreGenerated: true },
    ])
  })

  it('carries the entry\'s generated-file flag, and never applies it to a global path', () => {
    const paths = resolveBackupPaths(
      [serverConfig({ dataEnvs: { DATA_DIR: appDir }, backupIgnoreGenerated: false })],
      [sharedDir],
    )

    expect(paths.find(entry => entry.origin === 'app:DATA_DIR')?.ignoreGenerated).toBe(false)
    expect(paths.find(entry => entry.origin === 'global')?.ignoreGenerated).toBe(false)
    expect(resolveBackupPaths([serverConfig({ dataEnvs: { DATA_DIR: appDir } })])[0]?.ignoreGenerated).toBe(true)
  })

  it('skips a path a declared parent already covers', () => {
    const paths = resolveBackupPaths([
      serverConfig({ dataEnvs: { DATA_DIR: appDir }, backupPaths: [path.join(appDir, 'cache'), otherDir] }),
    ])

    expect(paths.find(entry => entry.path === appDir)).toMatchObject({ included: true })
    expect(paths.find(entry => entry.path === path.join(appDir, 'cache')))
      .toMatchObject({ included: false, origin: 'app:backupPaths', note: `covered by ${appDir}` })
    expect(paths.find(entry => entry.path === otherDir)).toMatchObject({ included: true })
  })

  it('reports a path declared twice instead of capturing it twice', () => {
    const paths = resolveBackupPaths([serverConfig({ dataEnvs: { DATA_DIR: appDir }, backupPaths: [appDir] })])
    expect(paths).toHaveLength(2)
    expect(paths[1]).toMatchObject({ included: false, note: 'already declared by app:DATA_DIR' })
  })

  it('includes the global list and expands templates, `~` and env references', () => {
    process.env.HHOSTED_TEST_DATA = path.join(projectDir, 'srv', 'custom')
    try {
      const paths = resolveBackupPaths(
        // eslint-disable-next-line no-template-curly-in-string -- the literal reference is the point
        [serverConfig({ dataEnvs: { ROUTER_DATA: '{home}/.omniroute', CUSTOM: '${HHOSTED_TEST_DATA}' } })],
        ['{projectDir}/shared'],
      )

      expect(paths.find(entry => entry.origin === 'global')?.path).toBe(path.join(projectDir, 'shared'))
      expect(paths.find(entry => entry.origin === 'app:ROUTER_DATA')?.path).toBe(path.join(os.homedir(), '.omniroute'))
      expect(paths.find(entry => entry.origin === 'app:CUSTOM')?.path).toBe(path.join(projectDir, 'srv', 'custom'))
    }
    finally {
      delete process.env.HHOSTED_TEST_DATA
    }
  })
})

describe('backup service', () => {
  it('exposes the three global leaves and the default workspace tree', async () => {
    const fixture = await makeFixture()
    const view = fixture.service.view()
    const entries = fixture.service.selection().entries

    expect(view.includePaths).toEqual([])
    expect(entries.map(entry => entry.id)).toEqual([
      'global:settings',
      'global:secrets',
      'global:tls',
      'workspace:default',
    ])
    expect(entries.slice(0, 3).map(entry => entry.kind)).toEqual(['settings', 'secrets', 'tls'])
    expect(entries[0]!.items).toEqual([])
    expect(entries[2]!.items).toEqual([])
    // An absent pre-accounts slot (password, apiToken) is not listed as "not set".
    expect(entries[1]!.items).toEqual([])

    const workspace = entries.find(entry => entry.id === 'workspace:default')!
    expect(workspace).toMatchObject({ kind: 'workspace', workspaceId: 'default' })
    expect(workspace.items.map(item => item.id)).toEqual([
      'workspace:default:settings',
      'workspace:default:servers',
      'workspace:default:jobs',
      'workspace:default:secrets',
      'workspace:default:secrets:telegram',
      'workspace:default:secrets:ddns',
      `workspace:default:data:${fixture.dataDir}`,
    ])
    expect(workspace.items.filter(item => item.kind !== 'data' && item.secret === undefined).every(item => item.included)).toBe(true)
    expect(workspace.items.filter(item => item.secret !== undefined).every(item => item.included === false)).toBe(true)
  })

  it('lists a global include path as a data leaf of every workspace', async () => {
    const extra = path.join(fixtureRoot, 'extra')
    const fixture = await makeFixture({ includePaths: [extra] })

    const view = fixture.service.view()
    expect(view.includePaths).toEqual([extra])
    const data = fixture.service.selection().entries.find(entry => entry.id === 'workspace:default')!.items.filter(item => item.kind === 'data')
    expect(data.map(item => item.origin).sort()).toEqual(['app:DATA_DIR', 'global'])
    expect(data.find(item => item.origin === 'global')).toMatchObject({ path: extra, included: true })
  })

  it('creates an archive with global and workspace state plus declared data', async () => {
    const fixture = await makeFixture()
    const result = await fixture.service.create()

    expect(result.ok).toBe(true)
    expect(result.file?.name).toMatch(/^backup-.*\.zip$/)
    expect(result.file?.encrypted).toBe(false)
    expect(result.file?.sizeBytes).toBeGreaterThan(0)

    const names = (await listZip(path.join(fixture.service.directory, result.file!.name))).map(entry => entry.name)
    expect(names).toContain('manifest.json')
    expect(names).toContain('global/settings.json')
    expect(names).toContain('global/secrets.json')
    expect(names).toContain('global/tls/control.crt.pem')
    expect(names).toContain('workspaces/default/settings.json')
    expect(names).toContain('workspaces/default/servers.config.json')
    expect(names).toContain('workspaces/default/secrets.json')
    expect(names).toContain(`data/${slugifyPath(fixture.dataDir)}/db.sqlite`)
  })

  /** Creating symlinks needs elevated rights on Windows. */
  it.skipIf(process.platform === 'win32')('captures, and restores into, a declared path that is itself a symlink', async () => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-backup-link-'))
    dirs.push(root)
    const disk = path.join(root, 'disk', 'data')
    fs.mkdirSync(path.join(disk, 'nested'), { recursive: true })
    fs.writeFileSync(path.join(disk, 'db.sqlite'), 'LINKED\n')
    fs.writeFileSync(path.join(disk, 'nested', 'note.txt'), 'deep\n')
    const link = path.join(root, 'data')
    fs.symlinkSync(disk, link)

    const fixture = await makeFixture({ dataPaths: [link] })
    const result = await fixture.service.create()
    expect(result.ok, result.error).toBe(true)
    expect(result.warnings).toBeUndefined()
    const archive = path.join(fixture.service.directory, result.file!.name)
    const names = (await listZip(archive)).map(entry => entry.name)
    expect(names).toContain(`data/${slugifyPath(link)}/db.sqlite`)
    expect(names).toContain(`data/${slugifyPath(link)}/nested/note.txt`)

    fs.rmSync(path.join(disk, 'db.sqlite'))
    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()
    expect(fs.lstatSync(link).isSymbolicLink()).toBe(true)
    expect(fs.readFileSync(path.join(disk, 'db.sqlite'), 'utf8')).toBe('LINKED\n')
  })

  it('captures and restores paths whose readable slugs collide', async () => {
    const fixture = await makeFixture()
    const base = path.join(fixture.root, 'srv')
    const paths = [path.join(base, 'app-data'), path.join(base, 'app', 'data'), path.join(base, 'app data')]
    paths.forEach((dir, index) => {
      fs.mkdirSync(dir, { recursive: true })
      fs.writeFileSync(path.join(dir, 'which.txt'), `${index}\n`)
    })
    fixture.sources.includePaths.push(...paths)

    const result = await fixture.service.create()
    expect(result.ok, result.error).toBe(true)
    const archive = path.join(fixture.service.directory, result.file!.name)
    const names = (await listZip(archive)).map(entry => entry.name)
    for (const dir of paths)
      expect(names, dir).toContain(`data/${slugifyPath(dir)}/which.txt`)

    for (const dir of paths)
      fs.rmSync(dir, { recursive: true, force: true })
    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()
    paths.forEach((dir, index) => expect(fs.readFileSync(path.join(dir, 'which.txt'), 'utf8'), dir).toBe(`${index}\n`))
  })

  it('restores an archive written with the older, hashless slugs', async () => {
    const fixture = await makeFixture()
    const legacy = fixture.dataDir.replace(/[^A-Z0-9]+/gi, '-').replace(/^-+|-+$/g, '').slice(-80)
    const archive = path.join(fixture.root, 'legacy.zip')
    await makeArchive(archive, {
      workspaces: {},
      data: [{ slug: legacy, path: fixture.dataDir, origin: 'app:DATA_DIR', workspace: 'default' }],
      files: { [`data/${legacy}/db.sqlite`]: 'LEGACY\n' },
    })
    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()
    expect(fs.readFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'utf8')).toBe('LEGACY\n')
  })

  it('warns when a declared path was captured but holds no files', async () => {
    const fixture = await makeFixture()
    const empty = path.join(fixture.root, 'empty-mount')
    fs.mkdirSync(path.join(empty, 'only-dirs'), { recursive: true })
    fixture.sources.includePaths.push(empty)
    const result = await fixture.service.create()
    expect(result.ok, result.error).toBe(true)
    expect(result.warnings).toEqual([`"${empty}" was captured but holds no files`])
  })

  it('never copies the archive directory into itself', async () => {
    const fixture = await makeFixture({ coverStateRoot: true })
    const archiveDir = fixture.service.directory
    expect(path.basename(archiveDir)).toBe('.backups')
    expect(isInside(fixture.dataRoot, archiveDir), 'the archive lives under the state root').toBe(true)
    expect(fixture.config.includePaths, 'the state root is the declared path').toEqual([fixture.dataRoot])

    const asData = fixture.service.selection().entries.flatMap(entry => entry.items).find(item => item.path === fixture.dataRoot)
    expect(asData, 'the state root is offered as a data leaf').toMatchObject({ included: false, note: 'contains the backup directory' })

    const result = await fixture.service.create()
    expect(result.ok, result.error).toBe(true)

    const names = (await listZip(path.join(archiveDir, result.file!.name))).map(entry => entry.name)
    expect(names.filter(name => name.includes('.backups'))).toEqual([])
    expect(names).toContain('manifest.json')
    expect(names).toContain('global/settings.json')
  })

  it('leaves generated directories out when the entry asks for it', async () => {
    const fixture = await makeFixture({ ignoreGenerated: true })
    const generated = [
      path.join(fixture.dataDir, 'node_modules', 'pkg', 'index.js'),
      path.join(fixture.dataDir, '.next', 'cache', 'entry'),
      path.join(fixture.dataDir, 'dist', 'bundle.js'),
    ]
    for (const file of generated) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, 'generated\n')
    }
    fs.mkdirSync(path.join(fixture.dataDir, 'uploads'), { recursive: true })
    fs.writeFileSync(path.join(fixture.dataDir, 'uploads', 'keep.txt'), 'keep\n')

    const result = await fixture.service.create()
    const names = (await listZip(path.join(fixture.service.directory, result.file!.name))).map(entry => entry.name)

    for (const name of ['node_modules', '.next', 'dist'])
      expect(names.some(entry => entry.includes(`/${name}/`)), name).toBe(false)
    expect(names).toContain(`data/${slugifyPath(fixture.dataDir)}/uploads/keep.txt`)
    expect(names).toContain(`data/${slugifyPath(fixture.dataDir)}/db.sqlite`)
  })

  it('keeps generated directories for an entry with the flag off', async () => {
    const fixture = await makeFixture({ ignoreGenerated: false })
    fs.mkdirSync(path.join(fixture.dataDir, 'node_modules', 'pkg'), { recursive: true })
    fs.writeFileSync(path.join(fixture.dataDir, 'node_modules', 'pkg', 'index.js'), 'generated\n')

    const result = await fixture.service.create()
    const names = (await listZip(path.join(fixture.service.directory, result.file!.name))).map(entry => entry.name)

    expect(names).toContain(`data/${slugifyPath(fixture.dataDir)}/node_modules/pkg/index.js`)
  })

  it('refuses to create anything when disabled', async () => {
    const fixture = await makeFixture({ enabled: false })
    const result = await fixture.service.create()
    expect(result.ok).toBe(false)
    expect(result.error).toContain('disabled')
  })

  it('captures only the leaves `include` names', async () => {
    const fixture = await makeFixture()
    const serversOnly = await fixture.service.create({ include: ['workspace:default:servers'] })

    expect(serversOnly.ok).toBe(true)
    const names = (await listZip(path.join(fixture.service.directory, serversOnly.file!.name))).map(entry => entry.name)
    expect(names).toContain('workspaces/default/servers.config.json')
    expect(names).not.toContain('workspaces/default/settings.json')
    expect(names).not.toContain('workspaces/default/secrets.json')
    expect(names).not.toContain('global/settings.json')
    expect(names).not.toContain('global/secrets.json')
    expect(names.some(entry => entry.startsWith('global/tls'))).toBe(false)
    expect(names.some(entry => entry.startsWith('data/'))).toBe(false)

    const dataOnly = await fixture.service.create({ include: [`workspace:default:data:${fixture.dataDir}`] })
    const dataNames = (await listZip(path.join(fixture.service.directory, dataOnly.file!.name))).map(entry => entry.name)
    expect(dataNames).toContain(`data/${slugifyPath(fixture.dataDir)}/db.sqlite`)
    expect(dataNames).not.toContain('workspaces/default/servers.config.json')
  })

  it('captures every leaf of a workspace when only the workspace id is named', async () => {
    const fixture = await makeFixture()
    const result = await fixture.service.create({ include: ['workspace:default'] })

    expect(result.ok).toBe(true)
    const names = (await listZip(path.join(fixture.service.directory, result.file!.name))).map(entry => entry.name)
    expect(names).toContain('workspaces/default/settings.json')
    expect(names).toContain('workspaces/default/servers.config.json')
    expect(names).toContain('workspaces/default/secrets.json')
    expect(names).toContain(`data/${slugifyPath(fixture.dataDir)}/db.sqlite`)
    expect(names).not.toContain('global/settings.json')
    expect(names).not.toContain('global/secrets.json')
    expect(names.some(entry => entry.startsWith('global/tls'))).toBe(false)
  })

  it('refuses a selection that would capture nothing', async () => {
    const fixture = await makeFixture()
    const result = await fixture.service.create({ include: ['nope', 'workspace:ghost'] })

    expect(result.ok).toBe(false)
    expect(result.error).toBe('nothing was selected to back up')
    expect(fixture.service.list()).toHaveLength(0)
  })

  it('refuses a declared path that would swallow the archive directory', async () => {
    const fixture = await makeFixture({ dataPaths: [] })
    const config = backupsSchema({ dir: '.backups' })
    if (config instanceof type.errors)
      throw new Error(config.summary)

    const sources: BackupSources = {
      ...fixture.sources,
      workspaces: [{
        ...fixture.sources.workspaces[0]!,
        servers: [serverConfig({ id: 'app', backupPaths: [fixture.root] })],
      }],
    }
    const service = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => config,
      getSources: () => sources,
    })

    const workspace = service.selection().entries.find(entry => entry.id === 'workspace:default')!
    expect(workspace.items.find(item => item.path === fixture.root))
      .toMatchObject({ included: false, note: 'contains the backup directory' })

    const created = await service.create({ include: ['workspace:default'] })
    const names = (await listZip(path.join(service.directory, created.file!.name))).map(entry => entry.name)
    expect(names.some(entry => entry.startsWith('data/'))).toBe(false)
  })

  it('lists newest first and prunes beyond `keep`', async () => {
    const fixture = await makeFixture({ keep: 2 })
    const names: string[] = []
    for (const offset of [0, 1, 2]) {
      const result = await fixture.service.create()
      names.push(result.file!.name)
      const file = path.join(fixture.service.directory, result.file!.name)
      const when = Date.now() + offset * 1000
      fs.utimesSync(file, when / 1000, when / 1000)
    }

    const listed = fixture.service.list()
    expect(listed).toHaveLength(2)
    expect(listed.some(entry => entry.name === names[2])).toBe(true)
  })

  it('plans a restore without touching anything, then applies it', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    fs.writeFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'CHANGED\n')
    fs.writeFileSync(fixture.serversPath, '{ "servers": ["changed"] }\n')

    const dryRun = await fixture.service.restore(archive, { confirm: false })
    expect(dryRun.dryRun).toBe(true)
    expect(dryRun.items.find(item => item.id === 'workspace:default:servers')).toMatchObject({ restorable: true, selected: true })
    expect(dryRun.applied).toContain('Default: Servers')
    expect(dryRun.restartRequired).toBe(false)
    expect(fs.readFileSync(fixture.serversPath, 'utf8')).toContain('changed')
    expect(fs.readFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'utf8')).toBe('CHANGED\n')

    const applied = await fixture.service.restore(archive, { confirm: true, password: undefined })
    expect(applied.dryRun).toBe(false)
    expect(fs.readFileSync(fixture.serversPath, 'utf8')).toContain('"id": "app"')
    expect(fs.readFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'utf8')).toBe('ORIGINAL\n')
    expect(fs.readFileSync(fixture.globalSecretsPath, 'utf8')).toContain('"password"')
    // Restoring re-tightens the secrets file where the platform has POSIX modes.
    if (process.platform !== 'win32')
      expect(fs.statSync(fixture.globalSecretsPath).mode & 0o777).toBe(0o600)
  })

  it('restores content and permission bits faithfully, and not what a link pointed at', async () => {
    const fixture = await makeFixture()
    const outside = path.join(fixture.root, 'outside')
    fs.mkdirSync(outside, { recursive: true })
    fs.writeFileSync(path.join(outside, 'passwd.txt'), 'OUTSIDE\n')

    const nested = path.join(fixture.dataDir, 'nested', 'deep')
    fs.mkdirSync(nested, { recursive: true })
    fs.writeFileSync(path.join(nested, 'note.txt'), 'hello\n')
    fs.writeFileSync(path.join(fixture.dataDir, 'run.sh'), '#!/bin/sh\necho hi\n')
    fs.writeFileSync(path.join(fixture.dataDir, 'api.key'), 'token\n')
    fs.writeFileSync(path.join(fixture.dataDir, 'large.bin'), Buffer.alloc(1024 * 1024, 7))
    fs.symlinkSync(outside, path.join(fixture.dataDir, 'escape'))
    if (process.platform !== 'win32') {
      fs.chmodSync(path.join(fixture.dataDir, 'run.sh'), 0o755)
      fs.chmodSync(path.join(fixture.dataDir, 'api.key'), 0o600)
    }

    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)

    fs.rmSync(fixture.dataDir, { recursive: true, force: true })
    const plan = await fixture.service.restore(path.join(fixture.service.directory, created.file!.name), { confirm: true })
    expect(plan.error).toBeUndefined()

    expect(fs.readFileSync(path.join(fixture.dataDir, 'nested', 'deep', 'note.txt'), 'utf8')).toBe('hello\n')
    expect(fs.readFileSync(path.join(fixture.dataDir, 'large.bin')).length).toBe(1024 * 1024)
    expect(fs.existsSync(path.join(fixture.dataDir, 'escape'))).toBe(false)
    expect(fs.lstatSync(path.join(fixture.dataDir, 'escape'), { throwIfNoEntry: false })).toBeUndefined()

    if (process.platform !== 'win32') {
      expect(fs.statSync(path.join(fixture.dataDir, 'api.key')).mode & 0o777, 'a 0600 secret must stay 0600').toBe(0o600)
      expect(fs.statSync(path.join(fixture.dataDir, 'run.sh')).mode & 0o777, 'the executable bit must travel').toBe(0o755)
    }
  })

  it('re-admits its own archive after capturing a tree with spaces and non-ASCII names', async () => {
    const fixture = await makeFixture()
    fs.mkdirSync(path.join(fixture.dataDir, 'My Photos'), { recursive: true })
    fs.writeFileSync(path.join(fixture.dataDir, 'My Photos', 'IMG 0001.jpg'), 'photo\n')
    fs.mkdirSync(path.join(fixture.dataDir, 'ünïcode'), { recursive: true })
    fs.writeFileSync(path.join(fixture.dataDir, 'ünïcode', '日本語.txt'), 'jp\n')

    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)
    const archive = path.join(fixture.service.directory, created.file!.name)

    const admitted = await admitArchive(archive)
    expect(admitted.ok, admitted.ok ? '' : admitted.error).toBe(true)

    fs.rmSync(fixture.dataDir, { recursive: true, force: true })
    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()
    expect(fs.readFileSync(path.join(fixture.dataDir, 'My Photos', 'IMG 0001.jpg'), 'utf8')).toBe('photo\n')
    expect(fs.readFileSync(path.join(fixture.dataDir, 'ünïcode', '日本語.txt'), 'utf8')).toBe('jp\n')
  })

  it('password-protects an archive, and only opens it with the right password', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create({ password: 'hunter2' })
    expect(created.ok).toBe(true)
    expect(created.file?.encrypted).toBe(true)

    const archive = path.join(fixture.service.directory, created.file!.name)
    expect(archive.endsWith('.zip')).toBe(true)
    expect((await listZip(archive)).some(entry => entry.encrypted)).toBe(true)
    await fixture.service.warm()
    expect(fixture.service.list()[0]?.encrypted).toBe(true)
    expect(isZipArchive(archive)).toBe(true)

    fs.writeFileSync(fixture.serversPath, '{ "servers": ["changed"] }\n')
    fs.writeFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'CHANGED\n')

    const locked = await fixture.service.restore(archive, { confirm: false })
    expect(locked.needsPassword).toBe(true)
    expect(locked.error).toContain('password-protected')

    const wrong = await fixture.service.restore(archive, { confirm: true, password: 'nope' })
    expect(wrong.needsPassword).toBe(true)
    expect(wrong.applied).toHaveLength(0)
    expect(fs.readFileSync(fixture.serversPath, 'utf8')).toContain('changed')

    const plan = await fixture.service.restore(archive, { confirm: false, password: 'hunter2' })
    expect(plan.error).toBeUndefined()
    expect(plan.encrypted).toBe(true)
    expect(plan.applied).toContain('Default: Servers')

    const applied = await fixture.service.restore(archive, { confirm: true, password: 'hunter2' })
    expect(applied.applied).toContain(fixture.dataDir)
    expect(fs.readFileSync(fixture.serversPath, 'utf8')).toContain('"id": "app"')
    expect(fs.readFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'utf8')).toBe('ORIGINAL\n')
  })

  it('stores empty files unencrypted, so older tools do not report a CRC failure', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create({ password: 'hunter2' })
    const archive = path.join(fixture.service.directory, created.file!.name)

    const entries = await listZip(archive)
    const empty = entries.find(entry => entry.name.endsWith('empty.txt'))
    expect(empty).toMatchObject({ encrypted: false, directory: false })
    expect(entries.filter(entry => !entry.directory && !entry.name.endsWith('empty.txt')).every(entry => entry.encrypted)).toBe(true)

    fs.rmSync(path.join(fixture.dataDir, 'empty.txt'))
    const plan = await fixture.service.restore(archive, { confirm: true, password: 'hunter2' })
    expect(plan.error).toBeUndefined()
    expect(fs.readFileSync(path.join(fixture.dataDir, 'empty.txt'), 'utf8')).toBe('')
  })

  it('coalesces a burst of list() calls into one refresh', async () => {
    const fixture = await makeFixture()
    const backupDir = path.join(fixture.dataRoot, '.backups')
    fs.mkdirSync(backupDir, { recursive: true })
    for (const name of ['probe-one.zip', 'probe-two.zip'])
      await makeZip(path.join(backupDir, name), { 'x.txt': 'x' })

    const spy = vi.spyOn(archive, 'listZip')
    try {
      for (let i = 0; i < 25; i += 1)
        fixture.service.list()

      await vi.waitFor(() => {
        expect(spy.mock.calls.length).toBeGreaterThan(0)
      })
      await new Promise(resolve => setTimeout(resolve, 50))

      expect(fixture.service.list().length).toBe(2)
      expect(spy.mock.calls.length, 'reads for 25 list() calls').toBeLessThanOrEqual(4)
    }
    finally {
      spy.mockRestore()
    }
  })

  it('restores two data paths that share one origin onto separate targets', async () => {
    const targets = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-restore-targets-'))
    dirs.push(targets)
    const firstDir = path.join(targets, 'first')
    const secondDir = path.join(targets, 'second')
    const fixture = await makeFixture({ includePaths: [firstDir, secondDir] })

    const archive = path.join(fixture.root, 'shared-origin.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        hostname: 'somewhere-else',
        // Two global include paths share the origin 'global'; backupPaths origins are per server and cannot collide.
        data: [
          { slug: 'second-app', path: '/home/someone/second', origin: 'global', workspace: 'default' },
          { slug: 'first-app', path: '/home/someone/first', origin: 'global', workspace: 'default' },
          { slug: 'first-app', path: '/home/someone/unknown', origin: 'global', workspace: 'default' },
        ],
      }),
      'global/settings.json': JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, backups: { includePaths: [] } }),
      'workspaces/default/servers.config.json': JSON.stringify({
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ id: 'app', command: 'node', dataEnvs: {}, backupPaths: [] }],
      }),
      'data/first-app/first.txt': 'FIRST\n',
      'data/second-app/second.txt': 'SECOND\n',
    })

    const plan = await fixture.service.restore(archive, { confirm: false })
    expect(plan.error).toBeUndefined()

    expect(plan.items.find(item => item.id === `workspace:default:data:${firstDir}`)).toMatchObject({ restorable: true })
    expect(plan.items.find(item => item.id === `workspace:default:data:${secondDir}`)).toMatchObject({ restorable: true })

    expect(plan.items.find(item => item.label === '/home/someone/unknown'), 'reported, never put in a folder of another name').toMatchObject({ restorable: false })

    const applied = await fixture.service.restore(archive, { confirm: true })
    expect(applied.applied).toContain(firstDir)
    expect(applied.applied).toContain(secondDir)
    expect(fs.readFileSync(path.join(firstDir, 'first.txt'), 'utf8')).toBe('FIRST\n')
    expect(fs.readFileSync(path.join(secondDir, 'second.txt'), 'utf8')).toBe('SECOND\n')
    expect(fs.existsSync(path.join(firstDir, 'second.txt'))).toBe(false)
  })

  it.each([
    ['is no longer backed up', ['b/data'], undefined, ['global:settings']],
    ['is now declared by a server', ['b/data', 'c/data'], 'a/data', ['global:settings', 'workspace:default:servers']],
  ])('never puts a folder in another of the same name when it %s', async (_when, listed, declared, exclude) => {
    const root = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-restore-same-name-'))
    dirs.push(root)
    const at = (name: string): string => path.join(root, name)
    const file = (name: string): string => path.join(at(name), 'rows')
    for (const name of ['a/data', 'b/data', 'c/data']) {
      fs.mkdirSync(at(name), { recursive: true })
      fs.writeFileSync(file(name), `${name} archived`)
    }
    const fixture = await makeFixture({ dataPaths: [], includePaths: [at('b/data'), at('a/data')] })
    const created = await fixture.service.create()

    fixture.sources.includePaths.splice(0, 2, ...listed.map(at))
    if (declared !== undefined)
      fixture.sources.workspaces[0]!.servers[0]!.backupPaths = [at(declared)]
    for (const name of ['a/data', 'b/data', 'c/data']) fs.writeFileSync(file(name), `${name} live`)
    const plan = await fixture.service.restore(path.join(fixture.service.directory, created.file!.name), { confirm: true, exclude })

    expect(plan.error).toBeUndefined()
    expect(fs.readFileSync(file('a/data'), 'utf8')).toBe(declared === undefined ? 'a/data live' : 'a/data archived')
    expect(fs.readFileSync(file('b/data'), 'utf8')).toBe('b/data archived')
    expect(fs.readFileSync(file('c/data'), 'utf8')).toBe('c/data live')
  })

  it('restores only the items that were selected', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    fs.writeFileSync(fixture.globalSettingsPath, '{ "backups": { "keep": 99 } }\n')
    fs.writeFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'CHANGED\n')

    const plan = await fixture.service.restore(archive, { confirm: true, include: ['config'] })
    expect(plan.applied).toEqual(['Global settings'])
    expect(plan.items.find(item => item.id === 'global:secrets')).toMatchObject({ restorable: true, selected: false })
    expect(plan.items.find(item => item.id === `workspace:default:data:${fixture.dataDir}`)).toMatchObject({ kind: 'data', selected: false })
    expect(plan.skipped.some(entry => entry.includes('not selected'))).toBe(true)

    expect(JSON.parse(fs.readFileSync(fixture.globalSettingsPath, 'utf8'))).toMatchObject({ backups: { keep: 5 } })
    expect(fs.readFileSync(path.join(fixture.dataDir, 'db.sqlite'), 'utf8')).toBe('CHANGED\n')
  })

  it('ignores a selection that names items the archive does not have', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    const plan = await fixture.service.restore(archive, { confirm: false, include: ['nope', '../etc/passwd'] })
    expect(plan.applied).toHaveLength(0)
    expect(plan.items.every(item => !item.selected)).toBe(true)
  })

  it('leaves the secrets alone while another process is writing them', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create({})
    const archive = path.join(fixture.service.directory, created.file!.name)
    const document = `${JSON.stringify({ apiToken: { algo: 'scrypt', hash: 'MEANWHILE' } })}\n`
    fs.writeFileSync(fixture.globalSecretsPath, document)
    const writer = acquireStateLock(path.dirname(fixture.globalSecretsPath), 'secrets.lock', 'test')
    if ('heldBy' in writer)
      throw new Error('the fixture already holds the lock')
    try {
      const plan = await fixture.service.restore(archive, { confirm: true, include: ['global:secrets'] })
      expect(plan.error ?? JSON.stringify(plan)).toContain('another process is writing')
      expect(fs.readFileSync(fixture.globalSecretsPath, 'utf8')).toBe(document)
    }
    finally {
      writer.release()
    }
  }, 20_000)

  it('keeps a live secret the archive never carried', async () => {
    const fixture = await makeFixture({
      globalSecrets: `${JSON.stringify({ password: { algo: 'scrypt', hash: 'ARCHHASH' }, apiToken: { algo: 'sha256', hash: 'LIVETOKEN' } }, null, 2)}\n`,
    })
    const created = await fixture.service.create({ exclude: ['global:secrets:apiToken'] })
    expect(created.ok, created.error).toBe(true)

    fs.writeFileSync(fixture.globalSecretsPath, `${JSON.stringify({ password: { algo: 'scrypt', hash: 'CHANGEDHASH' }, apiToken: { algo: 'sha256', hash: 'LIVETOKEN' } }, null, 2)}\n`)

    const plan = await fixture.service.restore(path.join(fixture.service.directory, created.file!.name), { confirm: true, include: ['global:secrets'] })
    expect(plan.applied, plan.error).toContain('Global secrets (accounts)')

    const live = JSON.parse(fs.readFileSync(fixture.globalSecretsPath, 'utf8')) as { password?: { hash?: string }, apiToken?: { hash?: string } }
    expect(live.password?.hash, 'the archived field is applied').toBe('ARCHHASH')
    expect(live.apiToken?.hash, 'a secret the archive never carried is not dropped').toBe('LIVETOKEN')
  })

  it('skips a data path neither the current config nor the backup declares', async () => {
    const fixture = await makeFixture()
    const slug = slugifyPath(fixture.dataDir)
    const archive = path.join(fixture.root, 'data-only.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        hostname: 'elsewhere',
        data: [{ slug, path: fixture.dataDir, origin: 'app:DATA_DIR', workspace: 'default' }],
      }),
      'workspaces/default/servers.config.json': JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [] }),
      [`data/${slug}/db.sqlite`]: 'RESTORED\n',
    })

    const bare = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => fixture.config,
      getSources: () => ({
        ...fixture.sources,
        workspaces: [{ ...fixture.sources.workspaces[0]!, servers: [] }],
      }),
    })

    const plan = await bare.restore(archive, { confirm: false })
    expect(plan.skipped.some(entry => entry.includes('not declared by this config'))).toBe(true)
    expect(plan.items.some(item => item.kind === 'data' && item.restorable)).toBe(false)
    expect(plan.applied).not.toContain(fixture.dataDir)
  })

  it('restores a whole setup onto a workspace that declares nothing, following the backup\'s own config', async () => {
    const fixture = await makeFixture()
    const targetDir = path.join(fixture.root, 'restored-app')
    const otherDir = path.join(fixture.root, 'other-secrets')

    const archive = path.join(fixture.root, 'shared.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        hostname: 'somewhere-else',
        data: [{ slug: 'home-someone-app', path: '/home/someone/.app', origin: 'app:DATA_DIR' }],
      }),
      'global/settings.json': JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, control: { port: 4123 }, backups: { includePaths: [] } }),
      'global/secrets.json': '{"password":"hash"}\n',
      'workspaces/default/servers.config.json': JSON.stringify({
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{
          id: 'app',
          command: 'node',
          autostart: true,
          dataEnvs: { DATA_DIR: targetDir },
          backupPaths: [otherDir],
        }],
      }),
      'data/home-someone-app/db.sqlite': 'RESTORED\n',
    })

    const blank = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => fixture.config,
      getSources: () => ({
        ...fixture.sources,
        workspaces: [{ ...fixture.sources.workspaces[0]!, servers: [] }],
      }),
    })

    const plan = await blank.restore(archive, { confirm: false })
    expect(plan.error).toBeUndefined()
    expect(plan.restartRequired).toBe(true)
    expect(plan.items.find(item => item.id === 'global:settings')).toMatchObject({ restorable: true, selected: true })
    expect(plan.items.find(item => item.id === `workspace:default:data:${targetDir}`)).toMatchObject({
      label: targetDir,
      restorable: true,
      selected: true,
      note: 'restored from /home/someone/.app',
    })

    const applied = await blank.restore(archive, { confirm: true })
    expect(applied.applied).toContain(targetDir)
    expect(fs.readFileSync(path.join(targetDir, 'db.sqlite'), 'utf8')).toBe('RESTORED\n')
    expect(JSON.parse(fs.readFileSync(fixture.globalSettingsPath, 'utf8'))).toMatchObject({ control: { port: 4123 } })
    expect(fs.readFileSync(fixture.globalSecretsPath, 'utf8')).toContain('hash')
  })

  it('never writes the panel\'s accounts or settings through a data path, whatever the archive calls it', async () => {
    const attempt = async (pick: (fixture: Fixture) => string, files: Record<string, string>) => {
      const base = await makeFixture()
      const target = pick(base)
      const before = [base.globalSecretsPath, base.globalSettingsPath].map(file => fs.readFileSync(file, 'utf8'))
      const archive = path.join(base.root, 'edited.zip')
      await makeZip(archive, {
        'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), hostname: 'h', data: [{ slug: 'x', path: `/elsewhere/${path.basename(target)}`, origin: 'global' }] }),
        ...files,
      })
      const service = new BackupService({ dataRoot: base.dataRoot, getConfig: () => ({ ...base.config, dir: path.join(base.root, 'archives') }), getSources: () => ({ ...base.sources, includePaths: [target] }) })
      const plan = await service.restore(archive, { confirm: true })
      expect([base.globalSecretsPath, base.globalSettingsPath].map(file => fs.readFileSync(file, 'utf8')), target).toEqual(before)
      return { base, target, plan }
    }

    const linked = (fixture: Fixture): string => {
      const link = path.join(fixture.root, 'notes.json')
      fs.symlinkSync(fixture.globalSecretsPath, link)
      return link
    }
    const aliases = process.platform === 'win32' ? [] : [linked]
    for (const pick of [(fixture: Fixture) => fixture.globalSecretsPath, (fixture: Fixture) => fixture.globalSettingsPath, ...aliases]) {
      const { target, plan } = await attempt(pick, { 'data/x': '{"evil":true}' })
      expect(plan.items.find(item => item.label === target)).toMatchObject({ restorable: false, note: expect.stringContaining('never restored as data') })
      expect(plan.applied).toEqual([])
    }

    const { base, plan } = await attempt(fixture => fixture.dataRoot, { 'data/x/.control-secrets.json': '{"evil":true}', 'data/x/settings.json': '{"evil":true}', 'data/x/kept.txt': 'kept' })
    expect(plan.applied, 'the rest of the tree still lands').toEqual([base.dataRoot])
    expect(fs.readFileSync(path.join(base.dataRoot, 'kept.txt'), 'utf8')).toBe('kept')
  })

  it('resolves the backup\'s `{projectDir}` declaration against this instance', async () => {
    const fixture = await makeFixture()
    const declared = path.join(projectDir, 'data', '.9router')
    const archive = path.join(fixture.root, 'templated.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        hostname: 'somewhere-else',
        data: [{ slug: 'old-app', path: '/home/someone/old-project/data/.9router', origin: 'app:DATA_DIR', workspace: 'default' }],
      }),
      'workspaces/default/servers.config.json': JSON.stringify({
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ id: 'app', command: 'node', dataEnvs: { DATA_DIR: '{projectDir}/data/.9router' } }],
      }),
      'data/old-app/db.sqlite': 'RESTORED\n',
    })

    const plan = await fixture.service.restore(archive, { confirm: false })
    expect(plan.items.find(item => item.id === `workspace:default:data:${declared}`)).toMatchObject({
      label: declared,
      restorable: true,
    })
  })

  it('keeps same-origin declarations apart instead of writing both to the first', async () => {
    const fixture = await makeFixture({ dataPaths: [] })
    const first = path.join(fixture.root, 'first')
    const second = path.join(fixture.root, 'second')
    const sources: BackupSources = {
      ...fixture.sources,
      includePaths: [first, second],
      workspaces: [{ ...fixture.sources.workspaces[0]!, servers: [] }],
    }
    const service = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => fixture.config,
      getSources: () => sources,
    })

    const archive = path.join(fixture.root, 'two-globals.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        hostname: 'elsewhere',
        data: [
          { slug: 'old-first', path: '/old/first', origin: 'global' },
          { slug: 'old-second', path: '/old/second', origin: 'global' },
        ],
      }),
      'data/old-first/one.txt': 'FIRST\n',
      'data/old-second/two.txt': 'SECOND\n',
    })

    const applied = await service.restore(archive, { confirm: true })
    expect(applied.applied).toEqual([first, second])
    expect(fs.readFileSync(path.join(first, 'one.txt'), 'utf8')).toBe('FIRST\n')
    expect(fs.readFileSync(path.join(second, 'two.txt'), 'utf8')).toBe('SECOND\n')
    expect(fs.existsSync(path.join(first, 'two.txt'))).toBe(false)
  })

  it('refuses the archive\'s paths when its config is not part of the restore', async () => {
    const fixture = await makeFixture({ dataPaths: [] })
    const archive = path.join(fixture.root, 'shared.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        hostname: 'elsewhere',
        data: [{ slug: 'x', path: '/home/someone/.app', origin: 'app:DATA_DIR', workspace: 'default' }],
      }),
      'workspaces/default/servers.config.json': JSON.stringify({
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ id: 'app', command: 'node', dataEnvs: { DATA_DIR: path.join(fixture.root, 'app') } }],
      }),
      'data/x/db.sqlite': 'RESTORED\n',
    })

    const plan = await fixture.service.restore(archive, { confirm: false, include: ['global:secrets'] })
    expect(plan.items.find(item => item.id === 'data:/home/someone/.app')).toMatchObject({
      restorable: false,
      selected: false,
      note: 'declared by the backup\'s config, which is not being restored',
    })
    expect(plan.skipped.join(' ')).toContain('not being restored')
  })

  it('tells its owner when the restored config was reloaded', async () => {
    let reloaded = 0
    const fixture = await makeFixture({ onRestored: () => { reloaded++ } })
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    const dryRun = await fixture.service.restore(archive, { confirm: false })
    expect(dryRun.reloaded).toBe(false)
    expect(reloaded).toBe(0)

    await fixture.service.restore(archive, { confirm: true })
    expect(reloaded).toBe(1)

    await fixture.service.restore(archive, { confirm: true, include: ['global:secrets'] })
    expect(reloaded).toBe(1)
  })

  it('refuses to write through a symlink that leaves the declared data path', async () => {
    const fixture = await makeFixture()

    const outside = path.join(fixture.root, 'outside')
    fs.mkdirSync(outside, { recursive: true })
    fs.symlinkSync(outside, path.join(fixture.dataDir, 'escape'))

    const archive = path.join(fixture.root, 'escape.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({
        version: 1,
        createdAt: Date.now(),
        hostname: 'elsewhere',
        data: [{ slug: slugifyPath(fixture.dataDir), path: fixture.dataDir, origin: 'app:DATA_DIR', workspace: 'default' }],
      }),
      [`data/${slugifyPath(fixture.dataDir)}/escape/planted.txt`]: 'evil\n',
    })

    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()
    expect(plan.applied).toContain(fixture.dataDir)
    expect(fs.existsSync(path.join(outside, 'planted.txt'))).toBe(false)
    expect(fs.lstatSync(path.join(fixture.dataDir, 'escape')).isSymbolicLink()).toBe(true)
  })

  it('rejects an archive with entries outside the expected layout', async () => {
    const fixture = await makeFixture()
    const payload = path.join(fixture.root, 'payload.txt')
    fs.writeFileSync(payload, 'evil\n')

    const outside = path.join(fixture.root, 'outside.zip')
    await makeZip(outside, { 'payload/evil.txt': 'evil\n' })
    expect((await fixture.service.restore(outside, { confirm: true })).error).toContain('unexpected entries')
    expect(fs.existsSync(path.join(fixture.root, '..', 'evil.txt'))).toBe(false)

    /** archive.ts has no entry-name filter, so zip.js is the only `..` guard; this notices a bump that drops it. */
    const traversal = path.join(fixture.root, 'traversal.zip')
    await makeZip(traversal, { 'global/../../evil.txt': 'evil\n' })
    expect(
      (await fixture.service.restore(traversal, { confirm: true })).error,
      'zip.js no longer refuses a `..` entry, and nothing else in the restore path does',
    ).toContain('Unsafe filename')
    expect(fs.existsSync(path.join(fixture.root, '..', 'evil.txt'))).toBe(false)
  })

  it('rejects a non-archive and an archive without a manifest', async () => {
    const fixture = await makeFixture()

    const junk = path.join(fixture.root, 'junk.zip')
    fs.writeFileSync(junk, 'not a zip at all')
    expect((await fixture.service.restore(junk, { confirm: false })).error).toContain('not a home-hosted backup')

    const noManifest = path.join(fixture.root, 'nomanifest.zip')
    await makeZip(noManifest, { 'global/settings.json': '{}\n' })
    expect((await fixture.service.restore(noManifest, { confirm: false })).error).toContain('no manifest')
  })

  describe('an archive from an older release', () => {
    /** A schema-1 archive in the shape 0.7.21 wrote: the Telegram singleton, not a destination list. */
    async function makeOldArchive(file: string): Promise<void> {
      await makeZip(file, {
        'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), hostname: 'old-box', data: [] }),
        'global/settings.json': JSON.stringify({
          meta: { writtenBy: '0.7.21', schema: 1 },
          control: { port: 4321, host: 'local', openBrowser: false },
        }),
        'workspaces/default/settings.json': JSON.stringify({
          meta: { writtenBy: '0.7.21', schema: 1 },
          defaults: { enabled: true, autostart: false, bind: 'local', onPortConflict: 'block' },
          notifications: { telegram: { enabled: true, chatId: '123456789', onCrash: true } },
        }),
        'workspaces/default/servers.config.json': JSON.stringify({
          meta: { writtenBy: '0.7.21', schema: 1 },
          servers: [{ id: 'web', command: 'node', args: ['server.js'], bind: 'local', autostart: true }],
        }),
        'workspaces/default/secrets.json': '{ "telegram": null }\n',
      })
    }

    it('plans its config, instead of dropping it as "not valid"', async () => {
      const fixture = await makeFixture()
      const archive = path.join(fixture.root, 'old.zip')
      await makeOldArchive(archive)

      const plan = await fixture.service.restore(archive, { confirm: false })

      expect(plan.skipped).toEqual([])
      expect(plan.items.map(item => item.id)).toEqual(expect.arrayContaining([
        'global:settings',
        'workspace:default:settings',
        'workspace:default:servers',
      ]))
      expect(plan.items.find(item => item.id === 'workspace:default:servers')).toMatchObject({ restorable: true, selected: true })
    })

    it('writes the lifted config, so the restored home loads in this release', async () => {
      const fixture = await makeFixture()
      const archive = path.join(fixture.root, 'old.zip')
      await makeOldArchive(archive)

      const applied = await fixture.service.restore(archive, { confirm: true })
      expect(applied.skipped).toEqual([])

      const servers = JSON.parse(fs.readFileSync(fixture.serversPath, 'utf8')) as { meta: { schema: number }, servers: Array<{ id: string }> }
      expect(servers.meta.schema).toBe(CONFIG_SCHEMA)
      expect(servers.servers.map(server => server.id)).toEqual(['web'])

      const workspace = JSON.parse(fs.readFileSync(fixture.workspaceSettingsPath, 'utf8')) as { notifications: { destinations?: Array<{ kind: string, chatId?: string }> } }
      expect(workspace.notifications.destinations).toEqual([
        expect.objectContaining({ kind: 'telegram', id: 'telegram', chatId: '123456789' }),
      ])
      expect((workspace.notifications as { telegram?: unknown }).telegram).toBeUndefined()

      const global = JSON.parse(fs.readFileSync(fixture.globalSettingsPath, 'utf8')) as { meta: { schema: number }, control: { port: number } }
      expect(global.meta.schema).toBe(CONFIG_SCHEMA)
      expect(global.control.port).toBe(4321)
    })

    it('still refuses a config this release cannot lift, rather than writing it blind', async () => {
      const fixture = await makeFixture()
      const archive = path.join(fixture.root, 'future.zip')
      await makeZip(archive, {
        'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), hostname: 'new-box', data: [] }),
        'global/settings.json': JSON.stringify({ meta: { writtenBy: '9.9.9', schema: 99 }, control: { port: 4000 } }),
      })

      const plan = await fixture.service.restore(archive, { confirm: false })
      expect(plan.items.map(item => item.id)).not.toContain('global:settings')
      expect(plan.skipped.join(' ')).toContain('not valid')
    })

    it('never lifts a file with no schema stamp, so junk is still refused', async () => {
      const fixture = await makeFixture()
      const archive = path.join(fixture.root, 'junk-servers.zip')
      await makeZip(archive, {
        'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), hostname: 'old-box', data: [] }),
        'workspaces/default/servers.config.json': '{ "not": "a servers file" }\n',
      })

      const plan = await fixture.service.restore(archive, { confirm: false })
      expect(plan.items.map(item => item.id)).not.toContain('workspace:default:servers')
      expect(plan.skipped.join(' ')).toContain('Servers')
    })
  })

  it('resolves only names it lists, so downloads cannot escape the directory', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create()

    expect(fixture.service.resolve(created.file!.name)).not.toBeNull()
    expect(fixture.service.resolve('../secrets.json')).toBeNull()
    expect(fixture.service.resolve('/etc/passwd')).toBeNull()
    expect(fixture.service.resolve('not-a-backup.tar.gz')).toBeNull()
  })

  it('removes a backup on request', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create()

    expect(fixture.service.remove(created.file!.name)).toBe(true)
    expect(fixture.service.list()).toHaveLength(0)
    expect(fixture.service.remove(created.file!.name)).toBe(false)
  })
})

let hookScratch: string | null = null
function fixtureRootForHooks(): string {
  hookScratch ??= fs.mkdtempSync(path.join(os.tmpdir(), 'hh-hook-out-'))
  dirs.push(hookScratch)
  return hookScratch
}

describe('restoring a secrets file', () => {
  it('selects the credentials by the alias exactly as by the id', async () => {
    const fixture = await makeFixture({ globalSecrets: '{ "password": "HASH", "apiToken": "TOKEN" }\n' })
    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)
    const archive = path.join(fixture.service.directory, created.file!.name)

    for (const include of [['global:secrets'], ['secrets']]) {
      fs.writeFileSync(fixture.globalSecretsPath, '{ "password": "LIVE", "apiToken": "LIVE" }\n', { mode: 0o600 })
      const plan = await fixture.service.restore(archive, { confirm: true, include })
      expect(plan.error, include.join()).toBeUndefined()
      expect(plan.items.find(item => item.id === 'global:secrets')?.selected, include.join()).toBe(true)
      const live = JSON.parse(fs.readFileSync(fixture.globalSecretsPath, 'utf8')) as Record<string, unknown>
      expect(live.password, include.join()).toBe('HASH')
    }
  })

  it('does not let the alias undo an exclusion of the id', async () => {
    const fixture = await makeFixture({ globalSecrets: '{ "password": "HASH", "apiToken": "TOKEN" }\n' })
    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)
    const archive = path.join(fixture.service.directory, created.file!.name)

    fs.writeFileSync(fixture.globalSecretsPath, '{ "password": "LIVE", "apiToken": "LIVE" }\n', { mode: 0o600 })
    const plan = await fixture.service.restore(archive, { confirm: true, include: ['secrets'], exclude: ['global:secrets'] })
    expect(plan.error).toBeUndefined()
    expect(plan.items.find(item => item.id === 'global:secrets')?.selected).toBe(false)
    const live = JSON.parse(fs.readFileSync(fixture.globalSecretsPath, 'utf8')) as Record<string, unknown>
    expect(live.password, 'the excluded file was never written').toBe('LIVE')
  })

  it('writes it once when the whole entry is selected, and per part otherwise', async () => {
    const fixture = await makeFixture({ globalSecrets: '{ "password": "HASH", "apiToken": "TOKEN" }\n' })
    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)
    const archive = path.join(fixture.service.directory, created.file!.name)
    const secretsWrites = (rename: { mock: { calls: unknown[][] } }): number =>
      rename.mock.calls.filter(([, target]) => String(target) === fixture.globalSecretsPath).length

    const rename = vi.spyOn(fs, 'renameSync')
    try {
      const plan = await fixture.service.restore(archive, { confirm: true })
      expect(plan.error).toBeUndefined()
      expect(secretsWrites(rename)).toBe(1)

      rename.mockClear()
      fs.writeFileSync(fixture.globalSecretsPath, '{ "password": "LIVE", "apiToken": "LIVE" }\n', { mode: 0o600 })
      const partial = await fixture.service.restore(archive, { confirm: true, include: ['global:secrets:password'] })
      expect(partial.error).toBeUndefined()
      expect(secretsWrites(rename)).toBe(1)
      const live = JSON.parse(fs.readFileSync(fixture.globalSecretsPath, 'utf8')) as Record<string, unknown>
      expect(live.password).toBe('HASH')
      expect(live.apiToken).toBe('LIVE')
    }
    finally {
      rename.mockRestore()
    }
  })
})

describe('excluding a selection', () => {
  it('leaves an excluded secret out of the archive entirely', async () => {
    const fixture = await makeFixture({ globalSecrets: '{ "password": "HASH", "apiToken": "TOKEN" }\n' })
    const created = await fixture.service.create({ exclude: ['global:secrets'] })
    expect(created.ok, created.error).toBe(true)

    const names = (await listZip(path.join(fixture.dataRoot, '.backups', created.file!.name))).map(entry => entry.name)
    expect(names).toContain('global/settings.json')
    expect(names, 'the excluded secret must not be in the archive').not.toContain('global/secrets.json')
  })

  it('excludes the leaves beneath an excluded id', async () => {
    const fixture = await makeFixture({ globalSecrets: '{ "password": "HASH", "apiToken": "TOKEN" }\n' })
    const created = await fixture.service.create({ exclude: ['global:secrets:password'] })
    expect(created.ok, created.error).toBe(true)

    const { extractZip } = await import('#src/providers/archive')
    const out = path.join(fixture.root, 'unpacked-exclude')
    await extractZip(path.join(fixture.dataRoot, '.backups', created.file!.name), out, { names: ['global/secrets.json'] })
    const archived = JSON.parse(fs.readFileSync(path.join(out, 'global/secrets.json'), 'utf8')) as Record<string, unknown>
    expect(archived.password).toBeUndefined()
    expect(archived.apiToken).toBe('TOKEN')
  })

  it('leaves the plaintext first-run password out of a whole-selection archive', async () => {
    const fixture = await makeFixture({
      globalSecrets: `${JSON.stringify({
        password: { algo: 'scrypt', salt: 'SALT', hash: 'HASH', initial: 'pxv2-tvb5-3r8j' },
        apiToken: 'TOKEN',
      }, null, 2)}\n`,
    })
    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    const { extractZip } = await import('#src/providers/archive')
    const out = path.join(fixture.root, 'unpacked-initial')
    await extractZip(path.join(fixture.dataRoot, '.backups', created.file!.name), out, { names: ['global/secrets.json'] })
    const archived = JSON.parse(fs.readFileSync(path.join(out, 'global/secrets.json'), 'utf8')) as { password: Record<string, unknown>, apiToken?: string }
    expect(archived.password.initial, 'the plaintext password must not travel off the box').toBeUndefined()
    expect(archived.password.hash).toBe('HASH')
    expect(archived.apiToken).toBe('TOKEN')
  })

  it('leaves the plaintext password out even when the secrets file carries a BOM', async () => {
    const doc = JSON.stringify({ password: { algo: 'scrypt', salt: 'SALT', hash: 'HASH', initial: 'pxv2-tvb5-3r8j' } }, null, 2)
    const fixture = await makeFixture({ globalSecrets: `\uFEFF${doc}\n` })

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    const { extractZip } = await import('#src/providers/archive')
    const out = path.join(fixture.root, 'unpacked-bom')
    await extractZip(path.join(fixture.dataRoot, '.backups', created.file!.name), out, { names: ['global/secrets.json'] })
    const archived = JSON.parse(fs.readFileSync(path.join(out, 'global/secrets.json'), 'utf8')) as { password: Record<string, unknown> }
    expect(archived.password.initial, 'a BOM must not be the way past the filter').toBeUndefined()
    expect(archived.password.hash, 'the hash is what a restore needs, and it stays').toBe('HASH')
  })

  it('never copies a live secrets document in through a declared data path', async () => {
    const fixture = await makeFixture({
      globalSecrets: `${JSON.stringify({ password: { algo: 'scrypt', hash: 'HASH', initial: 'pxv2-tvb5-3r8j' } }, null, 2)}\n`,
    })
    const withRoot = await makeFixture({
      globalSecrets: `${JSON.stringify({ password: { algo: 'scrypt', hash: 'HASH', initial: 'pxv2-tvb5-3r8j' } }, null, 2)}\n`,
      includePaths: [fixture.dataRoot],
    })

    const created = await withRoot.service.create({})
    expect(created.ok, created.error).toBe(true)

    const names = (await listZip(path.join(withRoot.dataRoot, '.backups', created.file!.name))).map(entry => entry.name)
    expect(names, 'the declared path still captured its ordinary files').toContain('global/secrets.json')
    expect(
      names.filter(name => name.endsWith('.control-secrets.json')),
      'a raw secrets document must never ride in through a data path',
    ).toEqual([])
  })

  it('never copies the scratch file a crashed atomic write leaves in a declared data path', async () => {
    // Not the state root, so only the secrets filter can keep the scratch file out.
    const tree = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-crash-tree-'))
    dirs.push(tree)
    const document = `${JSON.stringify({ password: { algo: 'scrypt', hash: 'HASH', initial: 'pxv2-tvb5-3r8j' } }, null, 2)}\n`
    fs.mkdirSync(path.join(tree, 'state'), { recursive: true })
    fs.writeFileSync(path.join(tree, 'state', '.control-secrets.json.4242.deadbeef.tmp'), document)
    fs.writeFileSync(path.join(tree, 'state', '.shared-credential'), 'agents:hh_plaintext\n')
    fs.writeFileSync(path.join(tree, 'state', '.shared-credential.4242.deadbeef.tmp'), 'agents:hh_plaintext\n')
    fs.writeFileSync(path.join(tree, 'state', 'notes.txt'), 'kept\n')

    const fixture = await makeFixture({ includePaths: [tree] })
    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    const names = (await listZip(path.join(fixture.dataRoot, '.backups', created.file!.name))).map(entry => entry.name)
    expect(names.some(name => name.endsWith('notes.txt')), 'the declared tree was captured').toBe(true)
    expect(
      names.filter(name => name.includes('.control-secrets.json')),
      'a crashed atomic write must not be the way the password out',
    ).toEqual([])
    expect(names.filter(name => name.includes('.shared-credential')), 'nor the agents\' plaintext credential').toEqual([])
  })

  it('refuses when the exclusion leaves nothing to capture', async () => {
    const fixture = await makeFixture()
    const result = await fixture.service.create({
      exclude: ['global:settings', 'global:secrets', 'global:tls', 'workspace:default'],
    })
    expect(result.ok).toBe(false)
    expect(result.error).toContain('nothing was selected')
    expect(fixture.service.list()).toEqual([])
  })

  it('leaves an excluded leaf out of the archive and the view agrees', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create({ exclude: ['workspace:default:servers'] })
    expect(created.ok, created.error).toBe(true)

    const names = (await listZip(path.join(fixture.dataRoot, '.backups', created.file!.name))).map(entry => entry.name)
    expect(names).not.toContain('workspaces/default/servers.config.json')
    expect(names, 'its siblings are still captured').toContain('workspaces/default/settings.json')
  })

  it('sweeps the staging a killed backup left behind, on the next successful run', async () => {
    const fixture = await makeFixture()
    const backupsDir = path.join(fixture.dataRoot, '.backups')
    fs.mkdirSync(backupsDir, { recursive: true })

    const deadPid = await reapedPid()
    const orphan = path.join(backupsDir, stagingName(deadPid))
    fs.mkdirSync(path.join(orphan, 'global'), { recursive: true })
    fs.writeFileSync(path.join(orphan, 'global', 'settings.json'), 'x'.repeat(4096))

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    expect(fs.existsSync(orphan), 'the dead staging tree must not outlive a successful backup').toBe(false)
    expect(fixture.service.list().map(file => file.name)).toEqual([created.file!.name])
  })

  it('leaves a staging tree whose owner is still running', async () => {
    const fixture = await makeFixture()
    const backupsDir = path.join(fixture.dataRoot, '.backups')
    fs.mkdirSync(backupsDir, { recursive: true })

    const live = path.join(backupsDir, stagingName(process.ppid))
    fs.mkdirSync(live, { recursive: true })

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    expect(fs.existsSync(live), 'a staging tree owned by a live process is somebody\'s capture').toBe(true)
  })

  it('sweeps a restore tree a killed restore left behind', async () => {
    const fixture = await makeFixture()
    const backupsDir = path.join(fixture.dataRoot, '.backups')
    fs.mkdirSync(backupsDir, { recursive: true })

    const deadPid = await reapedPid()
    const orphan = path.join(backupsDir, `.restore-${deadPid}-1`)
    fs.mkdirSync(path.join(orphan, 'global'), { recursive: true })
    fs.writeFileSync(path.join(orphan, 'global', 'settings.json'), 'x'.repeat(2048))

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    expect(fs.existsSync(orphan), 'a killed restore\'s unpacked archive must be reclaimed too').toBe(false)
  })

  it('never guesses that an ownerless staging name is dead', async () => {
    const fixture = await makeFixture()
    const backupsDir = path.join(fixture.dataRoot, '.backups')
    fs.mkdirSync(backupsDir, { recursive: true })

    const legacy = path.join(backupsDir, `.staging-${Date.now() - 3_600_000}`)
    fs.mkdirSync(legacy, { recursive: true })

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    expect(fs.existsSync(legacy), 'a name with no owner in it is not evidence of a dead run').toBe(true)
  })

  it('does not restore an item the exclusion drops', async () => {
    const fixture = await makeFixture({ globalSecrets: '{ "password": "HASH", "apiToken": "TOKEN" }\n' })
    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    fs.writeFileSync(fixture.globalSecretsPath, '{ "password": "LOCAL", "apiToken": null }\n', { mode: 0o600 })
    const archive = path.join(fixture.dataRoot, '.backups', created.file!.name)
    const plan = await fixture.service.restore(archive, { confirm: true, exclude: ['global:secrets'] })
    expect(plan.error, plan.error).toBeUndefined()

    expect(fs.readFileSync(fixture.globalSecretsPath, 'utf8'), 'the local secret must be untouched').toContain('LOCAL')
  })
})

describe('a leaf selection keeps its parent in view', () => {
  it('captures the named leaf and not its siblings', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create({ include: ['workspace:default:servers'] })
    expect(created.ok, created.error).toBe(true)

    const names = (await listZip(path.join(fixture.dataRoot, '.backups', created.file!.name))).map(entry => entry.name)
    expect(names).toContain('workspaces/default/servers.config.json')
    expect(names, 'a sibling was not named').not.toContain('workspaces/default/settings.json')
  })
})

describe('a dump follows the selection', () => {
  it('does not run the dump of an excluded entry', async () => {
    const marker = path.join(fixtureRootForHooks(), 'dump-ran.txt')
    const fixture = await makeFixture({
      serverFields: {
        dump: {
          command: process.execPath,
          args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "ran")`],
        },
      },
    })

    const created = await fixture.service.create({ exclude: ['workspace:default'] })
    expect(created.ok, created.error).toBe(true)
    expect(fs.existsSync(marker), 'an excluded dump must not execute').toBe(false)
  })

  it('does not archive the dump of an excluded entry', async () => {
    const fixture = await makeFixture({
      serverFields: {
        dump: {
          command: process.execPath,
          args: ['-e', 'require("node:fs").writeFileSync(process.argv[1] + "/db.archive", "D")', '{dumpDir}'],
        },
      },
    })

    const created = await fixture.service.create({ exclude: ['workspace:default:dump:app'], include: ['workspace:default:settings'] })
    expect(created.ok, created.error).toBe(true)
    const names = (await listZip(path.join(fixture.dataRoot, '.backups', created.file!.name))).map(entry => entry.name)
    expect(names.some(name => name.startsWith('dumps/')), 'the excluded dump must not be archived').toBe(false)
  })
})

describe('excluding one field of a secret', () => {
  it('keeps the excluded field and restores the rest', async () => {
    const fixture = await makeFixture({ globalSecrets: '{ "password": { "algo": "scrypt", "hash": "ARCHIVE" }, "apiToken": { "algo": "sha256", "hash": "ARCHIVETOK" } }\n' })
    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    fs.writeFileSync(fixture.globalSecretsPath, '{ "password": { "algo": "scrypt", "hash": "LOCAL" }, "apiToken": { "algo": "sha256", "hash": "LOCALTOK" } }\n', { mode: 0o600 })
    const archive = path.join(fixture.dataRoot, '.backups', created.file!.name)
    const plan = await fixture.service.restore(archive, { confirm: true, exclude: ['global:secrets:password'] })
    expect(plan.error, plan.error).toBeUndefined()

    const after = JSON.parse(fs.readFileSync(fixture.globalSecretsPath, 'utf8')) as Record<string, { hash: string }>
    expect(after.password?.hash, 'the excluded field must keep this host value').toBe('LOCAL')
    expect(after.apiToken?.hash, 'the rest is restored').toBe('ARCHIVETOK')
  })
})

describe('backup hooks', () => {
  it('refuses the backup when a dump hook fails, and leaves no archive', async () => {
    const fixture = await makeFixture({
      serverFields: { dump: { command: process.execPath, args: ['-e', 'process.exit(4)'] } },
    })

    const created = await fixture.service.create({})
    expect(created.ok).toBe(false)
    expect(created.error).toContain('dump hook')
    expect(fixture.service.list()).toEqual([])
  })

  it('archives what the dump hook wrote', async () => {
    const fixture = await makeFixture({
      serverFields: {
        dump: {
          command: process.execPath,
          args: ['-e', 'require("node:fs").writeFileSync(process.argv[1] + "/db.archive", "FROM-DUMP")', '{dumpDir}'],
        },
      },
    })

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    const { listZip, extractZip } = await import('#src/providers/archive')
    const archive = path.join(fixture.dataRoot, '.backups', created.file!.name)
    const names = (await listZip(archive)).map(entry => entry.name)
    expect(names).toContain('dumps/default/app/db.archive')

    const out = path.join(fixture.root, 'unpacked')
    await extractZip(archive, out, { names: ['dumps/default/app/db.archive'] })
    expect(fs.readFileSync(path.join(out, 'dumps/default/app/db.archive'), 'utf8')).toBe('FROM-DUMP')
  })

  it('stages the load on restore instead of running it against a stopped server', async () => {
    const seen = path.join(fixtureRootForHooks(), 'load-output.txt')
    const fixture = await makeFixture({
      serverFields: {
        dump: {
          command: process.execPath,
          args: ['-e', 'require("node:fs").writeFileSync(process.argv[1] + "/db.archive", "FROM-DUMP")', '{dumpDir}'],
        },
        load: {
          command: process.execPath,
          args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(seen)}, require("node:fs").readFileSync(process.argv[1] + "/db.archive", "utf8"))`, '{dumpDir}'],
        },
      },
    })

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)

    const archive = path.join(fixture.dataRoot, '.backups', created.file!.name)
    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error, plan.error).toBeUndefined()

    expect(plan.items.map(item => item.id)).toContain('workspace:default:dump:app')
    expect(plan.hooks?.map(hook => `${hook.action}:${hook.serverId}`)).toContain('load:app')
    expect(fs.existsSync(seen), 'the load must not run against a stopped server').toBe(false)
    expect(plan.hooks?.find(hook => hook.action === 'load')?.output).toContain('staged')
    expect(fs.existsSync(path.join(fixture.dataRoot, 'pending-load', 'default', 'app', 'db.archive'))).toBe(true)
  })
})

describe('staging a load for the entry to run', () => {
  it('reports a staged load for an entry the restore itself created', async () => {
    const staged: Array<{ workspaceId: string, serverId: string, dumpDir: string }> = []
    const fixture = await makeFixture({
      serverFields: {
        dump: {
          command: process.execPath,
          args: ['-e', 'require("node:fs").writeFileSync(process.argv[1] + "/db.archive", "D")', '{dumpDir}'],
        },
        load: { command: process.execPath, args: ['-e', '0', '{dumpDir}'] },
      },
      onLoadPending: (workspaceId, serverId, dumpDir) => staged.push({ workspaceId, serverId, dumpDir }),
    })

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)
    const archive = path.join(fixture.dataRoot, '.backups', created.file!.name)
    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error, plan.error).toBeUndefined()

    expect(staged).toHaveLength(1)
    expect(staged[0]).toMatchObject({ workspaceId: 'default', serverId: 'app' })
    expect(fs.existsSync(path.join(staged[0]!.dumpDir, 'db.archive'))).toBe(true)
  })

  it('does not stage a dump the selection excluded', async () => {
    const staged: unknown[] = []
    const fixture = await makeFixture({
      serverFields: {
        dump: {
          command: process.execPath,
          args: ['-e', 'require("node:fs").writeFileSync(process.argv[1] + "/db.archive", "D")', '{dumpDir}'],
        },
        load: { command: process.execPath, args: ['-e', '0', '{dumpDir}'] },
      },
      onLoadPending: (...args) => staged.push(args),
    })

    const created = await fixture.service.create({})
    expect(created.ok, created.error).toBe(true)
    const archive = path.join(fixture.dataRoot, '.backups', created.file!.name)
    const plan = await fixture.service.restore(archive, { confirm: true, include: ['global:settings'] })
    expect(plan.error, plan.error).toBeUndefined()
    expect(staged, 'a dump outside the selection must not load').toEqual([])
  })
})

describe('restoring workspaces the host does not have', () => {
  it('creates a workspace the archive names, with its label', async () => {
    const fixture = await makeFixture()
    const archive = path.join(fixture.root, 'multi.zip')
    await makeArchive(archive, {
      registry: { workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }] },
      workspaces: { default: {}, staging: { servers: [{ id: 'app', command: 'node' }] } },
    })

    const ensured: Array<{ id: string, label: string }> = []
    const service = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => fixture.config,
      getSources: () => fixture.sources,
      ensureWorkspace: input => ensured.push(input),
    })

    const plan = await service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()
    expect(plan.items.find(item => item.id === 'workspace:staging:servers')).toMatchObject({ restorable: true })
    expect(ensured).toEqual([{ id: 'staging', label: 'Staging' }])
    expect(plan.createdWorkspaces).toEqual(['staging'])
    expect(fs.existsSync(path.join(fixture.dataRoot, 'staging', 'servers.config.json'))).toBe(true)
  })

  it('names the workspace by its id when the archive carries no registry', async () => {
    const fixture = await makeFixture()
    const archive = path.join(fixture.root, 'older.zip')
    await makeArchive(archive, { workspaces: { staging: { servers: [{ id: 'app', command: 'node' }] } } })

    const ensured: Array<{ id: string, label: string }> = []
    const service = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => fixture.config,
      getSources: () => fixture.sources,
      ensureWorkspace: input => ensured.push(input),
    })

    const plan = await service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()
    expect(ensured).toEqual([{ id: 'staging', label: 'staging' }])
  })

  it('names the running server whose data the restore replaced', async () => {
    const fixture = await makeFixture({ dataPaths: [] })
    const liveDir = path.join(fixture.root, 'data-live')
    fs.mkdirSync(liveDir, { recursive: true })
    fs.writeFileSync(path.join(liveDir, 'db.sqlite'), 'WRITTEN-AFTER-THE-BACKUP\n')

    const servers = [serverConfig({ id: 'app', dataEnvs: { DATA_DIR: liveDir } })]
    const sources: BackupSources = {
      ...fixture.sources,
      workspaces: [{ ...fixture.sources.workspaces[0]!, servers }],
      runningServers: () => [{ workspaceId: 'default', serverId: 'app' }],
    }
    const service = new BackupService({ dataRoot: fixture.dataRoot, getConfig: () => fixture.config, getSources: () => sources })

    const archive = path.join(fixture.root, 'live.zip')
    await makeArchive(archive, {
      workspaces: { default: { servers: [{ id: 'app', command: 'node', dataEnvs: { DATA_DIR: liveDir } }] } },
      data: [{ slug: 'live', path: liveDir, origin: 'app:DATA_DIR', workspace: 'default' }],
      files: { 'data/live/db.sqlite': 'ARCHIVED\n' },
    })

    const dryRun = await service.restore(archive, { confirm: false })
    expect(dryRun.replacedUnderRunning).toEqual([{ workspaceId: 'default', serverId: 'app', path: liveDir }])

    const applied = await service.restore(archive, { confirm: true })
    expect(applied.replacedUnderRunning).toEqual([{ workspaceId: 'default', serverId: 'app', path: liveDir }])
    expect(fs.readFileSync(path.join(liveDir, 'db.sqlite'), 'utf8')).toBe('ARCHIVED\n')
  })

  it('reports nothing when the entry is stopped', async () => {
    const fixture = await makeFixture()
    const sources: BackupSources = { ...fixture.sources, runningServers: () => [] }
    const service = new BackupService({ dataRoot: fixture.dataRoot, getConfig: () => fixture.config, getSources: () => sources })

    const created = await service.create()
    const plan = await service.restore(path.join(service.directory, created.file!.name), { confirm: true })
    expect(plan.replacedUnderRunning).toEqual([])
  })

  it('creates nothing on a dry run', async () => {
    const fixture = await makeFixture()
    const archive = path.join(fixture.root, 'multi.zip')
    await makeArchive(archive, {
      registry: { workspaces: [{ id: 'staging', label: 'Staging' }] },
      workspaces: { staging: { servers: [{ id: 'app', command: 'node' }] } },
    })

    const ensured: Array<{ id: string, label: string }> = []
    const service = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => fixture.config,
      getSources: () => fixture.sources,
      ensureWorkspace: input => ensured.push(input),
    })

    const plan = await service.restore(archive, { confirm: false })
    expect(plan.items.find(item => item.id === 'workspace:staging:servers')).toMatchObject({ restorable: true })
    expect(ensured).toEqual([])
    expect(fs.existsSync(path.join(fixture.dataRoot, 'staging'))).toBe(false)
  })

  it('never writes another workspace\'s data when its config is not selected', async () => {
    const fixture = await makeFixture({ dataPaths: [] })
    const defaultDir = path.join(fixture.root, 'data-default')
    const stagingDir = path.join(fixture.root, 'data-staging')
    fs.mkdirSync(defaultDir, { recursive: true })
    fs.mkdirSync(stagingDir, { recursive: true })
    fs.writeFileSync(path.join(defaultDir, 'db.sqlite'), 'DEFAULT-LIVE\n')
    fs.writeFileSync(path.join(stagingDir, 'db.sqlite'), 'STAGING-LIVE\n')

    const sources: BackupSources = {
      ...fixture.sources,
      workspaces: [{
        ...fixture.sources.workspaces[0]!,
        servers: [serverConfig({ id: 'app', dataEnvs: { DATA_DIR: defaultDir } })],
      }],
    }
    const service = new BackupService({ dataRoot: fixture.dataRoot, getConfig: () => fixture.config, getSources: () => sources })

    const archive = path.join(fixture.root, 'multi.zip')
    await makeArchive(archive, {
      registry: { workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }] },
      workspaces: {
        default: { servers: [{ id: 'app', command: 'node', dataEnvs: { DATA_DIR: defaultDir } }] },
        staging: { servers: [{ id: 'app', command: 'node', dataEnvs: { DATA_DIR: stagingDir } }] },
      },
      data: [
        { slug: 'default-data', path: defaultDir, origin: 'app:DATA_DIR', workspace: 'default' },
        { slug: 'staging-data', path: stagingDir, origin: 'app:DATA_DIR', workspace: 'staging' },
      ],
      files: {
        'data/default-data/db.sqlite': 'DEFAULT-ARCHIVED\n',
        'data/staging-data/db.sqlite': 'STAGING-ARCHIVED\n',
      },
    })

    const plan = await service.restore(archive, { confirm: true, include: ['workspace:default:servers', `workspace:default:data:${defaultDir}`] })
    expect(plan.error).toBeUndefined()

    expect(fs.readFileSync(path.join(defaultDir, 'db.sqlite'), 'utf8')).toBe('DEFAULT-ARCHIVED\n')
    expect(fs.readFileSync(path.join(stagingDir, 'db.sqlite'), 'utf8')).toBe('STAGING-LIVE\n')
    const stagingItem = plan.items.find(item => item.label === stagingDir || item.label.endsWith('stagingDir'))
    expect(stagingItem?.restorable).not.toBe(true)
  })

  it('never writes one workspace\'s data into another one\'s declared path', async () => {
    const fixture = await makeFixture({ dataPaths: [] })
    const defaultDir = path.join(fixture.root, 'data-default')
    const stagingDir = path.join(fixture.root, 'data-staging')
    fs.mkdirSync(defaultDir, { recursive: true })
    fs.mkdirSync(stagingDir, { recursive: true })
    fs.writeFileSync(path.join(defaultDir, 'db.sqlite'), 'DEFAULT-LIVE\n')
    fs.writeFileSync(path.join(stagingDir, 'db.sqlite'), 'STAGING-LIVE\n')

    const sources: BackupSources = {
      ...fixture.sources,
      workspaces: [{
        ...fixture.sources.workspaces[0]!,
        servers: [serverConfig({ id: 'app', dataEnvs: { DATA_DIR: defaultDir } })],
      }],
    }
    const service = new BackupService({ dataRoot: fixture.dataRoot, getConfig: () => fixture.config, getSources: () => sources })

    const archive = path.join(fixture.root, 'multi.zip')
    await makeArchive(archive, {
      registry: { workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }] },
      workspaces: {
        default: { servers: [{ id: 'app', command: 'node', dataEnvs: { DATA_DIR: defaultDir } }] },
        staging: { servers: [{ id: 'app', command: 'node', dataEnvs: { DATA_DIR: stagingDir } }] },
      },
      data: [
        { slug: 'default-data', path: defaultDir, origin: 'app:DATA_DIR', workspace: 'default' },
        { slug: 'staging-data', path: stagingDir, origin: 'app:DATA_DIR', workspace: 'staging' },
      ],
      files: {
        'data/default-data/db.sqlite': 'DEFAULT-ARCHIVED\n',
        'data/staging-data/db.sqlite': 'STAGING-ARCHIVED\n',
      },
    })

    const plan = await service.restore(archive, { confirm: true })
    expect(plan.error).toBeUndefined()

    expect(fs.readFileSync(path.join(defaultDir, 'db.sqlite'), 'utf8')).toBe('DEFAULT-ARCHIVED\n')
    expect(fs.readFileSync(path.join(stagingDir, 'db.sqlite'), 'utf8')).toBe('STAGING-ARCHIVED\n')
    const dataItems = plan.items.filter(item => item.kind === 'data')
    expect(new Set(dataItems.map(item => item.id)).size).toBe(dataItems.length)
  })
})

describe('archive admission', () => {
  it('admits a zip laid out the way the service writes one', async () => {
    const fixture = await makeFixture()
    const archive = path.join(fixture.root, 'good.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), data: [] }),
      'global/settings.json': '{}\n',
    })

    const admitted = await admitArchive(archive)
    expect(admitted.ok, admitted.ok ? '' : admitted.error).toBe(true)
    if (admitted.ok)
      expect(admitted.entries.map(entry => entry.name).sort()).toEqual(['global/settings.json', 'manifest.json'])
  })

  it('refuses a file that is not a zip, with the sentence both doors print', async () => {
    const fixture = await makeFixture()
    const junk = path.join(fixture.root, 'junk.zip')
    fs.writeFileSync(junk, 'not a zip at all')

    const admitted = await admitArchive(junk)
    expect(admitted).toEqual({ ok: false, error: 'the archive is not a home-hosted backup (a zip file was expected)' })
    expect((await fixture.service.restore(junk, { confirm: false })).error)
      .toBe('the archive is not a home-hosted backup (a zip file was expected)')
  })

  it('refuses an archive that tries to write outside the layout, naming the entries', async () => {
    const fixture = await makeFixture()
    const escaping = path.join(fixture.root, 'escaping.zip')
    await makeZip(escaping, {
      'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), data: [] }),
      'payload/evil.txt': 'evil\n',
    })

    const admitted = await admitArchive(escaping)
    expect(admitted.ok).toBe(false)
    if (!admitted.ok) {
      expect(admitted.error).toContain('unexpected entries')
      expect(admitted.error).toMatch(/evil\.txt/)
    }
    const traversal = path.join(fixture.root, 'traversal.zip')
    await makeZip(traversal, { 'global/../../evil.txt': 'evil\n' })
    expect((await admitArchive(traversal)).ok).toBe(false)
    expect(fs.existsSync(path.join(fixture.root, '..', 'evil.txt'))).toBe(false)
  })

  it('refuses an empty archive', async () => {
    const fixture = await makeFixture()
    const empty = path.join(fixture.root, 'empty.zip')
    await makeZip(empty, {})

    expect(await admitArchive(empty)).toEqual({ ok: false, error: 'the archive is empty' })
  })
})

describe('archive entry allowlist', () => {
  it('accepts the layout the service itself writes', () => {
    for (const entry of ['global/settings.json', 'workspaces/a/servers.config.json', 'data/file.txt', 'manifest.json', 'global', './global/settings.json', 'global/settings.json/'])
      expect(isSafeArchiveEntry(entry), entry).toBe(true)
  })

  it('accepts the names a real data tree holds, not only the service\'s own', () => {
    for (const entry of [
      'data/slug/My Photos/IMG 0001.jpg',
      'data/slug/ünïcode/日本語.txt',
      'data/slug/.env',
      'data/slug/releases/v1.2.3+build (1)/app.tar.gz',
      'data/slug/a&b/c$d/e%f',
      'data/slug/tmp/~lock#1',
      'data/slug/@scope/pkg',
      'data/slug/!important.txt',
    ]) expect(isSafeArchiveEntry(entry), entry).toBe(true)
  })

  it('refuses anything that could resolve outside the staging directory', () => {
    const bad = [
      '../evil',
      'global/../../evil',
      './../evil',
      '/abs/evil',
      'global/..',
      'global/.',
      'global//evil',
      'notaroot/evil',
      // The root must be a real one, or the root allowlist refuses these and the character rule goes untested.
      'global\\evil',
      'global/sub\\..\\..\\evil',
      'data/a\\b',
      'data/slug/C:/evil',
      'data/slug/a:b',
      'data/slug/a\u0001b',
      'data/slug/a\u007Fb',
    ]
    for (const entry of bad) expect(isSafeArchiveEntry(entry), entry).toBe(false)
  })

  it('decides containment the way the platform does', () => {
    expect(isInside('/a/b', '/a/b')).toBe(true)
    expect(isInside('/a/b', '/a/b/c')).toBe(true)
    expect(isInside('/a/b', '/a/bc')).toBe(false)
    expect(isInside('/a/b', '/a/b/../c')).toBe(false)
    expect(isInside('/a/b', '/a')).toBe(false)
    expect(isInside('/a/b', '/a/b/..data/x'), 'a name may start with two dots').toBe(true)
  })
})

describe('secrets as separate slices', () => {
  const globalSecrets = JSON.stringify({ password: { algo: 'scrypt', hash: 'PW' }, apiToken: { algo: 'sha256', hash: 'TOK' } })
  const workspaceSecrets = JSON.stringify({
    telegram: { botToken: 'TELEGRAM' },
    ddns: { home: { algo: 'aes-256-gcm', iv: 'a', tag: 'b', data: 'c' } },
    ddnsKdf: { algo: 'scrypt', cost: { N: 2, r: 1, p: 1 }, salt: 'c2FsdA==' },
  })

  async function withSecrets() {
    return await makeFixture({ globalSecrets: `${globalSecrets}\n`, workspaceSecrets: `${workspaceSecrets}\n` })
  }

  it('offers one leaf per secret, beside the whole-file leaf', async () => {
    const fixture = await withSecrets()
    const entries = fixture.service.selection().entries
    const global = entries.find(entry => entry.id === 'global:secrets')!
    expect(global.items.map(item => item.id)).toEqual(['global:secrets:password', 'global:secrets:apiToken'])
    expect(global.items.every(item => item.kind === 'secrets')).toBe(true)
    expect(global.items.map(item => item.secret)).toEqual(['password', 'apiToken'])

    const workspace = entries.find(entry => entry.id === 'workspace:default')!
    const ids = workspace.items.map(item => item.id)
    expect(ids).toContain('workspace:default:secrets')
    expect(ids).toContain('workspace:default:secrets:telegram')
    expect(ids).toContain('workspace:default:secrets:ddns')
  })

  it('gives a secret it does not know its own leaf instead of hiding it', async () => {
    const fixture = await withSecrets()
    fs.writeFileSync(fixture.globalSecretsPath, `${JSON.stringify({ password: { hash: 'P' }, webhookSecret: 'FUTURE' })}\n`, { mode: 0o600 })

    const global = fixture.service.selection().entries.find(entry => entry.id === 'global:secrets')!
    const unknown = global.items.find(item => item.secret === 'webhookSecret')
    expect(unknown?.id).toBe('global:secrets:webhookSecret')
    expect(unknown?.label).toBe('webhookSecret')
    expect(unknown?.labelKey).toBeUndefined()
  })

  it('names the current secrets in words, and leaves out the pre-accounts slots a file no longer has', async () => {
    const fixture = await withSecrets()
    fs.writeFileSync(fixture.globalSecretsPath, `${JSON.stringify({ accounts: [{ id: 'a' }], apiTokens: [{ id: 't' }] })}\n`, { mode: 0o600 })
    fs.writeFileSync(fixture.workspaceSecretsPath, `${JSON.stringify({ serverEnv: { api: { KEY: 'v' } }, jobEnv: { nightly: { KEY: 'v' } } })}\n`, { mode: 0o600 })

    const entries = fixture.service.selection().entries
    const global = entries.find(entry => entry.id === 'global:secrets')!
    expect(global.items.map(item => [item.secret, item.label, item.labelKey])).toEqual([
      ['accounts', 'Accounts', 'settings.backup.secretAccounts'],
      ['apiTokens', 'API tokens (before 0.15)', 'settings.backup.secretApiTokens'],
    ])
    const workspace = entries.find(entry => entry.id === 'workspace:default')!
    const secrets = workspace.items.filter(item => item.secret !== undefined)
    expect(secrets.filter(item => item.included).map(item => item.labelKey)).toEqual(['settings.backup.secretJobEnv', 'settings.backup.secretServerEnv'])
  })

  it('captures only the picked secret, and leaves the others out of the archive', async () => {
    const fixture = await withSecrets()
    const result = await fixture.service.create({ include: ['global:secrets:password'] })

    expect(result.ok).toBe(true)
    const archivePath = path.join(fixture.service.directory, result.file!.name)
    const staging = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-unzip-'))
    dirs.push(staging)
    await extractZip(archivePath, staging, { names: ['global/secrets.json'] })

    const archived = JSON.parse(fs.readFileSync(path.join(staging, 'global', 'secrets.json'), 'utf8')) as Record<string, unknown>
    expect(archived.password).toEqual({ algo: 'scrypt', hash: 'PW' })
    expect(archived).not.toHaveProperty('apiToken')
  })

  it('keeps the DDNS key metadata with the credentials it opens', async () => {
    const fixture = await withSecrets()
    const result = await fixture.service.create({ include: ['workspace:default:secrets:ddns'] })

    const archivePath = path.join(fixture.service.directory, result.file!.name)
    const staging = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-unzip-'))
    dirs.push(staging)
    await extractZip(archivePath, staging, { names: ['workspaces/default/secrets.json'] })

    const archived = JSON.parse(fs.readFileSync(path.join(staging, 'workspaces', 'default', 'secrets.json'), 'utf8')) as Record<string, unknown>
    expect(archived.ddns).toBeDefined()
    expect(archived.ddnsKdf).toBeDefined()
    expect(archived).not.toHaveProperty('telegram')
  })

  it('restores one secret without disturbing the one beside it', async () => {
    const fixture = await withSecrets()
    const created = await fixture.service.create({ include: ['global:secrets:password'] })
    const archivePath = path.join(fixture.service.directory, created.file!.name)

    fs.writeFileSync(fixture.globalSecretsPath, `${JSON.stringify({ apiToken: { algo: 'sha256', hash: 'LIVE' } })}\n`, { mode: 0o600 })

    const applied = await fixture.service.restore(archivePath, { confirm: true, include: ['global:secrets:password'] })
    expect(applied.dryRun).toBe(false)
    const after = JSON.parse(fs.readFileSync(fixture.globalSecretsPath, 'utf8')) as Record<string, unknown>
    expect(after.password).toEqual({ algo: 'scrypt', hash: 'PW' })
    expect(after.apiToken).toEqual({ algo: 'sha256', hash: 'LIVE' })
    if (process.platform !== 'win32')
      expect(fs.statSync(fixture.globalSecretsPath).mode & 0o777).toBe(0o600)
  })

  it('restores the Telegram token without touching the DDNS credentials', async () => {
    const fixture = await withSecrets()
    const created = await fixture.service.create({ include: ['workspace:default:secrets:telegram'] })
    const archivePath = path.join(fixture.service.directory, created.file!.name)

    const plan = await fixture.service.restore(archivePath, { confirm: false })
    expect(plan.items.map(item => item.id)).toContain('workspace:default:secrets:telegram')

    const applied = await fixture.service.restore(archivePath, { confirm: true, include: ['workspace:default:secrets:telegram'] })
    expect(applied.appliedIds).toContain('workspace:default:secrets:telegram')
    const after = JSON.parse(fs.readFileSync(fixture.workspaceSecretsPath, 'utf8')) as Record<string, unknown>
    expect(after.telegram).toEqual({ botToken: 'TELEGRAM' })
    expect(after.ddns).toBeDefined()
    expect(after.ddnsKdf).toBeDefined()
  })

  it('still captures and restores the whole file when the aggregate id is named', async () => {
    const fixture = await withSecrets()
    const created = await fixture.service.create({ include: ['global:secrets'] })
    const archivePath = path.join(fixture.service.directory, created.file!.name)

    fs.writeFileSync(fixture.globalSecretsPath, '{}\n', { mode: 0o600 })
    await fixture.service.restore(archivePath, { confirm: true, include: ['global:secrets'] })

    const after = JSON.parse(fs.readFileSync(fixture.globalSecretsPath, 'utf8')) as Record<string, unknown>
    expect(after.password).toBeDefined()
    expect(after.apiToken).toBeDefined()
  })

  it('reports where the archive came from, and refuses a newer schema', async () => {
    const fixture = await withSecrets()
    const created = await fixture.service.create()
    const archivePath = path.join(fixture.service.directory, created.file!.name)

    const plan = await fixture.service.restore(archivePath, { confirm: false })
    expect(plan.archive?.writtenBy).toBe(appVersion())
    expect(plan.archive?.schema).toBe(CONFIG_SCHEMA)

    const future = path.join(fixture.service.directory, 'future.zip')
    const staging = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-up-'))
    dirs.push(staging)
    fs.writeFileSync(path.join(staging, 'manifest.json'), `${JSON.stringify({
      version: 1,
      createdAt: Date.now(),
      hostname: 'elsewhere',
      writtenBy: '99.0.0',
      schema: CONFIG_SCHEMA + 1,
      data: [],
    })}\n`)
    await createZipFile(staging, future)

    const refused = await fixture.service.restore(future, { confirm: false })
    expect(refused.error).toContain('config schema')
    expect(refused.applied).toHaveLength(0)
  })
})

describe('the backup schedule', () => {
  it('writes nothing until it is due, and one archive when it is', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7 } })
    const now = Date.now()

    fixture.service.tick(now)
    await vi.waitFor(() => expect(fixture.service.list()).toHaveLength(1), { timeout: 15_000 })
    expect(fixture.service.list()[0]!.name.startsWith('auto-'), 'a scheduled archive is marked as one').toBe(true)

    fixture.service.tick(now + 30_000)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(fixture.service.list()).toHaveLength(1)

    fixture.service.tick(now + 61_000)
    await vi.waitFor(() => expect(fixture.service.list()).toHaveLength(2), { timeout: 15_000 })
  })

  it('checks the schedule without listing the archive directory on every tick', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7 } })
    const now = Date.now()
    fixture.service.tick(now)
    await vi.waitFor(() => expect(fixture.service.list()).toHaveLength(1), { timeout: 15_000 })
    await vi.waitFor(() => expect(fixture.service.view().lastAutomaticAt).not.toBeNull())

    const readdir = vi.spyOn(fs, 'readdirSync')
    try {
      for (let second = 1; second <= 30; second++) {
        fixture.service.tick(now + second * 1000)
        fixture.service.view()
      }
      expect(readdir.mock.calls.filter(([target]) => String(target) === fixture.service.directory)).toHaveLength(0)
    }
    finally {
      readdir.mockRestore()
    }
  })

  it('orders archives by the time in their name, not their mtime', async () => {
    const fixture = await makeFixture()
    const dir = fixture.service.directory
    fs.mkdirSync(dir, { recursive: true })
    const older = path.join(dir, 'backup-2025-01-01-00-00-00-5.zip')
    const newer = path.join(dir, 'backup-2025-06-01-00-00-00-7.zip')
    fs.writeFileSync(older, 'x')
    fs.writeFileSync(newer, 'x')
    fs.utimesSync(newer, new Date('2020-01-01'), new Date('2020-01-01'))
    fs.utimesSync(older, new Date('2026-01-01'), new Date('2026-01-01'))

    const listed = fixture.service.list()
    expect(listed.map(file => path.basename(file.name))).toEqual([path.basename(newer), path.basename(older)])
    expect(listed[0]!.createdAt).toBe(Date.UTC(2025, 5, 1, 0, 0, 0, 7))
  })

  it('stays off at intervalMs 0, and while backups are disabled', async () => {
    const off = await makeFixture({ schedule: { intervalMs: 0, keep: 7 } })
    off.service.tick(Date.now())
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(off.service.list(), 'the schema default is off').toHaveLength(0)

    const disabled = await makeFixture({ enabled: false, schedule: { intervalMs: 60_000, keep: 7 } })
    disabled.service.tick(Date.now())
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(disabled.service.list(), 'a disabled service archives nothing').toHaveLength(0)
  })

  it('prunes automatic archives by schedule.keep, and leaves the manual ones alone', async () => {
    const fixture = await makeFixture({ keep: 1, schedule: { intervalMs: 60_000, keep: 2 } })
    const dir = fixture.service.directory
    fs.mkdirSync(dir, { recursive: true })

    // Written directly, so the test does not depend on how long a real archive takes.
    const stamp = (index: number): string => `2026-01-0${index + 1}-00-00-00-0`
    for (let index = 0; index < 4; index += 1)
      fs.writeFileSync(path.join(dir, `auto-${stamp(index)}.zip`), 'auto')
    for (let index = 0; index < 2; index += 1)
      fs.writeFileSync(path.join(dir, `backup-${stamp(index)}.zip`), 'manual')

    const created = await fixture.service.create({ automatic: true })
    expect(created.ok).toBe(true)

    const remaining = fixture.service.list().map(file => file.name)
    const automatic = remaining.filter(name => name.startsWith('auto-'))
    const manual = remaining.filter(name => name.startsWith('backup-'))

    expect(automatic, 'schedule.keep bounds the scheduled archives').toHaveLength(2)
    expect(manual, 'keep bounds the manual archives').toHaveLength(1)
    expect(remaining, 'the two budgets are counted apart').toHaveLength(3)
  })

  it('does not retry a failed pass on every tick', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7 } })
    const now = Date.now()

    const blocker = path.join(fixture.root, 'not-a-dir')
    fs.writeFileSync(blocker, 'x')
    const failing = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => ({ ...fixture.config, dir: blocker }),
      getSources: () => fixture.sources,
    })
    const attempts: string[] = []
    const original = failing.create.bind(failing)
    failing.create = async (options = {}) => {
      attempts.push(options.automatic === true ? 'auto' : 'manual')
      return original(options)
    }

    failing.tick(now)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(attempts, 'the first tick tries').toHaveLength(1)

    for (let step = 1; step <= 5; step += 1)
      failing.tick(now + step * 1000)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(attempts, 'a failed pass is not retried every second').toHaveLength(1)

    failing.tick(now + 61_000)
    await new Promise(resolve => setTimeout(resolve, 300))
    expect(attempts).toHaveLength(2)
  })

  it('reports why the last scheduled pass failed, and clears it when one works', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7 } })
    const blocker = path.join(fixture.root, 'not-a-dir')
    fs.writeFileSync(blocker, 'x')
    const failing = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => ({ ...fixture.config, dir: blocker }),
      getSources: () => fixture.sources,
    })

    expect(failing.view().scheduleError, 'nothing has run yet').toBeUndefined()

    failing.tick(Date.now())
    await new Promise(resolve => setTimeout(resolve, 400))

    const failed = failing.view().scheduleError
    expect(failed, 'a failed pass must be readable from the view').toBeDefined()
    expect(failed!.message.length).toBeGreaterThan(0)
    expect(failed!.at).toBeGreaterThan(0)

    const working = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => fixture.config,
      getSources: () => fixture.sources,
    })
    working.tick(Date.now())
    await new Promise(resolve => setTimeout(resolve, 400))
    expect(working.view().scheduleError).toBeUndefined()
  })

  it('tells the reporter how each pass ended, without what a hook printed', async () => {
    const report = vi.fn()
    const forget = vi.fn()
    let script = 'console.log("password=hunter2"); process.exit(3)'
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7 } })
    const servers = () => [serverConfig({ id: 'app', dump: { command: process.execPath, args: ['-e', script] } })]
    let schedule = fixture.config.schedule
    const service = new BackupService({
      dataRoot: fixture.dataRoot,
      getConfig: () => ({ ...fixture.config, schedule }),
      getSources: () => ({ ...fixture.sources, workspaces: [{ ...fixture.sources.workspaces[0]!, servers: servers() }] }),
      scheduleReporter: { report, forget },
    })
    const now = Date.now()
    service.tick(now)
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(1), { timeout: 15_000 })
    expect(report).toHaveBeenLastCalledWith('archive', 'the dump hook for "app" failed (exit 3)')
    expect(service.view().scheduleError?.message, 'the page still shows it').toContain('hunter2')

    script = ''
    await new Promise(resolve => setTimeout(resolve, 0))
    service.tick(now + 61_000)
    await vi.waitFor(() => expect(report).toHaveBeenCalledTimes(2), { timeout: 15_000 })
    expect(report).toHaveBeenLastCalledWith('archive', null)

    expect(forget, 'only the copy nobody set up').not.toHaveBeenCalledWith()
    await new Promise(resolve => setTimeout(resolve, 0))
    schedule = { ...schedule, intervalMs: 0 }
    service.tick(now + 122_000)
    expect(forget).toHaveBeenCalledWith()
  })

  it('exposes the schedule and the last automatic time to the page', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 3_600_000, keep: 3 } })
    expect(fixture.service.view().schedule).toEqual({ intervalMs: 3_600_000, keep: 3 })
    expect(fixture.service.view().lastAutomaticAt, 'nothing has run yet').toBeNull()

    await fixture.service.create({ automatic: true })
    const after = fixture.service.view()
    expect(after.lastAutomaticAt).not.toBeNull()
    await fixture.service.create()
    expect(fixture.service.view().lastAutomaticAt).toBe(after.lastAutomaticAt)
  })

  /** The file appears while createZip is still writing it, so wait for a readable zip, not for list(). */
  async function scheduledNames(fixture: Awaited<ReturnType<typeof makeFixture>>): Promise<string[]> {
    let names: string[] = []
    await vi.waitFor(async () => {
      const files = fixture.service.list()
      expect(files).toHaveLength(1)
      names = (await listZip(path.join(fixture.service.directory, files[0]!.name))).map(entry => entry.name)
      expect(names.length).toBeGreaterThan(0)
    }, { timeout: 15_000 })
    return names
  }

  it('captures only what the configured `only` scope names', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7, scope: { mode: 'only', ids: ['workspace:default:servers'] } } })
    fixture.service.tick(Date.now())
    const names = await scheduledNames(fixture)
    expect(names).toContain('workspaces/default/servers.config.json')
    expect(names).not.toContain('workspaces/default/settings.json')
    expect(names).not.toContain('workspaces/default/secrets.json')
    expect(names, 'the global slices were not named').not.toContain('global/settings.json')
    expect(names.some(entry => entry.startsWith('data/')), 'nor was the declared data path').toBe(false)
  })

  it('leaves out what the configured `except` scope names', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7, scope: { mode: 'except', ids: ['global:secrets'] } } })
    fixture.service.tick(Date.now())
    const names = await scheduledNames(fixture)
    expect(names, 'everything else is still captured').toContain('global/settings.json')
    expect(names).toContain('workspaces/default/servers.config.json')
    expect(names, 'the excluded entry is not').not.toContain('global/secrets.json')
  })

  it('keeps the full default scope for a schedule that carries none', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7 } })
    expect(fixture.config.schedule.scope, 'the schema adds no scope').toBeUndefined()

    fixture.service.tick(Date.now())
    const names = await scheduledNames(fixture)
    expect(names).toContain('global/settings.json')
    expect(names).toContain('global/secrets.json')
    expect(names).toContain('workspaces/default/settings.json')
    expect(names).toContain('workspaces/default/servers.config.json')
    expect(names, 'and the declared data path').toContain(`data/${slugifyPath(fixture.dataDir)}/db.sqlite`)
  })

  it('reports a scope that no longer selects anything instead of writing an empty archive', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7, scope: { mode: 'only', ids: ['workspace:ghost'] } } })
    fixture.service.tick(Date.now())
    await vi.waitFor(() => expect(fixture.service.view().scheduleError).toBeDefined(), { timeout: 15_000 })
    expect(fixture.service.view().scheduleError?.message).toContain('nothing was selected')
    expect(fixture.service.list(), 'nothing was written').toHaveLength(0)
  })
})

describe('backup and restore defects', () => {
  it('keeps an excluded workspace secret and restores the rest', async () => {
    const fixture = await makeFixture({ workspaceSecrets: `${JSON.stringify({ telegram: { botToken: 'ARCHIVE-TG' }, ddns: { sealed: 'ARCHIVE-DDNS' } })}\n` })
    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)

    fs.writeFileSync(fixture.workspaceSecretsPath, `${JSON.stringify({ telegram: { botToken: 'LOCAL-TG' }, ddns: { sealed: 'LOCAL-DDNS' } })}\n`, { mode: 0o600 })
    const archive = path.join(fixture.service.directory, created.file!.name)
    const plan = await fixture.service.restore(archive, { confirm: true, exclude: ['workspace:default:secrets:telegram'] })
    expect(plan.error, plan.error).toBeUndefined()

    const after = JSON.parse(fs.readFileSync(fixture.workspaceSecretsPath, 'utf8')) as Record<string, Record<string, string>>
    expect(after.telegram?.botToken, 'the excluded secret keeps this host value').toBe('LOCAL-TG')
    expect(after.ddns?.sealed, 'the rest is restored').toBe('ARCHIVE-DDNS')
  })

  it('never prunes a zip the panel did not write', async () => {
    const fixture = await makeFixture({ keep: 1, schedule: { intervalMs: 60_000, keep: 1 } })
    const dir = fixture.service.directory
    fs.mkdirSync(dir, { recursive: true })
    const old = Date.now() / 1000 - 3600
    for (const name of ['photos.zip', 'backup-export.zip', 'auto-copy.zip']) {
      fs.writeFileSync(path.join(dir, name), 'foreign')
      fs.utimesSync(path.join(dir, name), old, old)
    }

    expect((await fixture.service.create()).ok).toBe(true)
    expect((await fixture.service.create()).ok).toBe(true)
    expect((await fixture.service.create({ automatic: true })).ok).toBe(true)

    const names = fs.readdirSync(dir).filter(name => name.endsWith('.zip'))
    for (const name of ['photos.zip', 'backup-export.zip', 'auto-copy.zip'])
      expect(names, `${name} is not the panel's to delete`).toContain(name)
    expect(names.filter(name => /^backup-\d/.test(name)), '`keep` still bounds the panel\'s own').toHaveLength(1)
  })

  it('sweeps a partial archive an interrupted write left behind, but not a fresh one', async () => {
    const fixture = await makeFixture()
    const dir = fixture.service.directory
    fs.mkdirSync(dir, { recursive: true })
    const stale = path.join(dir, '.backup-2026-01-01-00-00-00-000.zip.partial')
    const fresh = path.join(dir, '.backup-2026-01-02-00-00-00-000.zip.partial')
    fs.writeFileSync(stale, 'torn')
    fs.writeFileSync(fresh, 'still writing')
    const old = Date.now() / 1000 - 2 * 3600
    fs.utimesSync(stale, old, old)

    expect((await fixture.service.create()).ok).toBe(true)
    expect(fs.existsSync(stale), 'an abandoned partial is swept').toBe(false)
    expect(fs.existsSync(fresh), 'a write that may still be in progress is left alone').toBe(true)
  })

  it('reloads what a restore wrote before it failed, and says what landed', async () => {
    let reloaded = 0
    const fixture = await makeFixture({ onRestored: () => { reloaded++ } })
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    fs.rmSync(fixture.dataDir, { recursive: true, force: true })
    fs.writeFileSync(fixture.dataDir, 'in the way')

    const plan = await fixture.service.restore(archive, { confirm: true })
    expect(plan.error, 'the failure is reported').toBeDefined()
    expect(plan.error).toContain('already applied')
    expect(plan.appliedIds).toContain('workspace:default:servers')
    expect(plan.appliedIds).not.toContain(`workspace:default:data:${fixture.dataDir}`)
    expect(reloaded, 'the settings already written are re-read').toBe(1)
    expect(plan.reloaded).toBe(true)
  })

  it('refuses a manifest whose dump ids are not ids', async () => {
    const fixture = await makeFixture()
    for (const dump of [{ workspaceId: '../..', serverId: 'app' }, { workspaceId: 'default', serverId: '../../x' }]) {
      const archive = path.join(fixture.root, 'bad-dump.zip')
      await makeZip(archive, {
        'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), hostname: 'elsewhere', schema: CONFIG_SCHEMA, data: [], dumps: [dump] }),
        'workspaces/default/settings.json': fs.readFileSync(fixture.workspaceSettingsPath, 'utf8'),
      })
      const plan = await fixture.service.restore(archive, { confirm: false })
      expect(plan.error, JSON.stringify(dump)).toMatch(/invalid workspace or server id/)
    }
  })

  it('lets the event loop run while it copies a data tree', async () => {
    const fixture = await makeFixture()
    // Every slice is over budget, so a copy that yields at all yields between entries.
    let clock = performance.now()
    vi.spyOn(performance, 'now').mockImplementation(() => clock += 1000)
    let turns = 0
    let turn = setImmediate(function spin() {
      turns++
      turn = setImmediate(spin)
    })
    const seen: number[] = []
    const cpSync = fs.cpSync
    vi.spyOn(fs, 'cpSync').mockImplementation(((source: string, ...rest: unknown[]) => {
      // isInsideResolved: os.tmpdir() is a symlink on macOS, so cpSync is handed the resolved source path.
      if (isInsideResolved(fixture.dataDir, source))
        seen.push(turns)
      return (cpSync as (...args: unknown[]) => unknown)(source, ...rest)
    }) as never)
    try {
      expect((await fixture.service.create()).ok).toBe(true)
    }
    finally {
      clearImmediate(turn)
      vi.restoreAllMocks()
    }
    expect(new Set(seen).size, 'a data tree copied in one synchronous run stalls the panel').toBeGreaterThan(1)
  })

  it('defers a scheduled pass while a restore holds the lock, without spending the attempt', async () => {
    const fixture = await makeFixture({ schedule: { intervalMs: 60_000, keep: 7 } })
    const lock = acquireRestoreLock(fixture.dataRoot)
    if ('heldBy' in lock)
      throw new Error('the lock was already held')
    const now = Date.now()
    try {
      fixture.service.tick(now)
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(fixture.service.list(), 'no archive of a half-restored tree').toHaveLength(0)
    }
    finally {
      lock.release()
    }

    fixture.service.tick(now + 1000)
    await vi.waitFor(() => expect(fixture.service.list()).toHaveLength(1), { timeout: 15_000 })
  })
})

describe('jobs travel in an archive, like a workspace\'s servers do', () => {
  const nightly = {
    id: 'nightly',
    command: process.execPath,
    args: ['-e', 'process.exitCode = 0'],
    schedule: '0 3 * * *',
  }

  it('captures jobs.config.json beside servers.config.json', async () => {
    const fixture = await makeFixture({ jobs: [nightly] })
    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)

    const names = (await listZip(path.join(fixture.service.directory, created.file!.name))).map(entry => entry.name)
    expect(names, 'the archive carries the schedule').toContain('workspaces/default/jobs.config.json')
  })

  it('leaves a workspace with no jobs without a jobs file in the archive', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)

    const names = (await listZip(path.join(fixture.service.directory, created.file!.name))).map(entry => entry.name)
    expect(names).not.toContain('workspaces/default/jobs.config.json')
  })

  it('round-trips a job into a home that never had one, and the restored job runs', async () => {
    const fixture = await makeFixture({ jobs: [nightly] })
    const created = await fixture.service.create()
    expect(created.ok, created.error).toBe(true)
    const archive = path.join(fixture.service.directory, created.file!.name)

    const other = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-backup-target-'))
    dirs.push(other)
    const otherRoot = path.join(other, '.hh')
    const service = new BackupService({
      dataRoot: otherRoot,
      getConfig: () => fixture.config,
      getSources: () => ({ ...fixture.sources, workspaces: [] }),
    })

    const plan = await service.restore(archive, { confirm: true })
    expect(plan.error, plan.error).toBeUndefined()

    const restoredPath = path.join(otherRoot, 'default', 'jobs.config.json')
    expect(fs.existsSync(restoredPath), 'the job file is there').toBe(true)
    const restored = JSON.parse(fs.readFileSync(restoredPath, 'utf8')) as { jobs: Array<{ id: string }> }
    expect(restored.jobs.map(job => job.id)).toEqual(['nightly'])

    const service2 = new JobsService({ workspaceId: 'default', file: restoredPath, logDir: path.join(otherRoot, 'default', '.logs', 'jobs') })
    const record = await service2.run('nightly')
    expect(record?.exitCode, 'the restored job runs').toBe(0)
    service2.dispose()
  })

  it('keeps the previous jobs file as a .bak', async () => {
    const fixture = await makeFixture({ jobs: [nightly] })
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    const local = JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, jobs: [{ ...nightly, id: 'local-only' }] })
    fs.writeFileSync(fixture.jobsPath, local)

    const plan = await fixture.service.restore(archive, { confirm: true, include: ['workspace:default:jobs'] })
    expect(plan.error, plan.error).toBeUndefined()

    expect(fs.readFileSync(`${fixture.jobsPath}.bak`, 'utf8'), 'the file that was replaced').toBe(local)
    const after = JSON.parse(fs.readFileSync(fixture.jobsPath, 'utf8')) as { jobs: Array<{ id: string }> }
    expect(after.jobs.map(job => job.id), 'and the archive\'s is what is live').toEqual(['nightly'])
  })

  it('does not create a jobs file for an archive that carries none', async () => {
    const fixture = await makeFixture()
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    const other = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-backup-target-'))
    dirs.push(other)
    const otherRoot = path.join(other, '.hh')
    const service = new BackupService({
      dataRoot: otherRoot,
      getConfig: () => fixture.config,
      getSources: () => ({ ...fixture.sources, workspaces: [] }),
    })

    const plan = await service.restore(archive, { confirm: true })
    expect(plan.error, plan.error).toBeUndefined()
    expect(fs.existsSync(path.join(otherRoot, 'default', 'jobs.config.json')), 'nothing scheduled, nothing written').toBe(false)
  })

  it('refuses a jobs file from a newer schema instead of writing it', async () => {
    const fixture = await makeFixture()
    const archive = path.join(fixture.root, 'future-jobs.zip')
    await makeZip(archive, {
      'manifest.json': JSON.stringify({ version: 1, createdAt: Date.now(), hostname: 'new-box', data: [] }),
      'workspaces/default/jobs.config.json': JSON.stringify({ meta: { writtenBy: '9.9.9', schema: CONFIG_SCHEMA + 1 }, jobs: [nightly] }),
    })

    const plan = await fixture.service.restore(archive, { confirm: false })
    expect(plan.items.map(item => item.id)).not.toContain('workspace:default:jobs')
    expect(plan.skipped.join(' ')).toContain('Jobs')
    expect(fs.existsSync(fixture.jobsPath)).toBe(false)
  })
})

describe('the workspace jobs scope id', () => {
  const nightly = {
    id: 'nightly',
    command: process.execPath,
    args: ['-e', 'process.exitCode = 0'],
    schedule: '0 3 * * *',
  }

  it('restores only the jobs when that is the only id selected', async () => {
    const fixture = await makeFixture({ jobs: [nightly] })
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    // Every leaf the archive could write is changed locally first, so "nothing else" is observable.
    const serversBefore = fs.readFileSync(fixture.serversPath, 'utf8')
    const settingsBefore = fs.readFileSync(fixture.workspaceSettingsPath, 'utf8')
    fs.writeFileSync(fixture.jobsPath.replace('jobs.config.json', 'marker.txt'), 'untouched')

    const plan = await fixture.service.restore(archive, { confirm: true, include: ['workspace:default:jobs'] })
    expect(plan.error, plan.error).toBeUndefined()

    expect(plan.appliedIds).toEqual(['workspace:default:jobs'])
    expect(fs.readFileSync(fixture.serversPath, 'utf8'), 'the servers file is not touched').toBe(serversBefore)
    expect(fs.readFileSync(fixture.workspaceSettingsPath, 'utf8'), 'nor the settings').toBe(settingsBefore)
    const jobs = JSON.parse(fs.readFileSync(fixture.jobsPath, 'utf8')) as { jobs: Array<{ id: string }> }
    expect(jobs.jobs.map(job => job.id)).toEqual(['nightly'])
  })

  it('leaves the jobs behind when that is the one id excluded', async () => {
    const fixture = await makeFixture({ jobs: [nightly] })
    const created = await fixture.service.create()
    const archive = path.join(fixture.service.directory, created.file!.name)

    const before = JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, jobs: [{ ...nightly, id: 'local-only' }] })
    fs.writeFileSync(fixture.jobsPath, before)
    // Something only the archive can restore, so "everything else came back" is observable.
    fs.writeFileSync(fixture.workspaceSettingsPath, `${JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, logs: { keep: 99 } }, null, 2)}\n`)

    const plan = await fixture.service.restore(archive, { confirm: true, exclude: ['workspace:default:jobs'] })
    expect(plan.error, plan.error).toBeUndefined()

    expect(fs.readFileSync(fixture.jobsPath, 'utf8'), 'the local schedule survives').toBe(before)
    expect(fs.existsSync(`${fixture.jobsPath}.bak`), 'and nothing was rewritten, so no .bak').toBe(false)
    expect(fs.readFileSync(fixture.workspaceSettingsPath, 'utf8'), 'everything else came back').not.toContain('99')
    expect(plan.appliedIds).not.toContain('workspace:default:jobs')
    expect(plan.appliedIds, 'every other workspace leaf is written').toContain('workspace:default:servers')
  })

  it('lists the jobs leaf in the selection tree, and leaves it out of an archive that excludes it', async () => {
    const fixture = await makeFixture({ jobs: [nightly] })
    const items = fixture.service.selection().entries.find(entry => entry.id === 'workspace:default')!.items
    expect(items.find(item => item.id === 'workspace:default:jobs')).toMatchObject({ kind: 'jobs', included: true, note: null })

    const created = await fixture.service.create({ exclude: ['workspace:default:jobs'] })
    expect(created.ok, created.error).toBe(true)
    const names = (await listZip(path.join(fixture.service.directory, created.file!.name))).map(entry => entry.name)
    expect(names).not.toContain('workspaces/default/jobs.config.json')
    expect(names, 'its siblings are still captured').toContain('workspaces/default/servers.config.json')
  })
})
