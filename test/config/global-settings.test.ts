import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { afterEach, describe, expect, it } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { GLOBAL_SETTINGS_KEYS, globalSettingsSchema, WORKSPACE_SETTINGS_KEYS } from '#src/config/schema'
import { SEED_GLOBAL_SETTINGS } from '#src/config/seed'
import { ConfigError, GlobalSettingsStore } from '#src/config/settings'
import { configJson } from '../support/config-fixture'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

function read(file: string): Record<string, any> {
  return JSON.parse(fs.readFileSync(file, 'utf8')) as Record<string, any>
}

async function tempDir(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-global-'))
  dirs.push(dir)
  return dir
}

async function makeStore(settings: Record<string, unknown> | null = {}) {
  const dir = await tempDir()
  const file = path.join(dir, 'settings.json')
  if (settings !== null)
    await fs.promises.writeFile(file, configJson(settings))
  const workspaceSettings = path.join(dir, 'default', 'settings.json')
  const workspaceServers = path.join(dir, 'default', 'servers.config.json')
  fs.mkdirSync(path.dirname(workspaceSettings), { recursive: true })
  fs.writeFileSync(workspaceSettings, configJson({ defaults: {} }))
  fs.writeFileSync(workspaceServers, configJson({ servers: [] }))
  const store = new GlobalSettingsStore(file)
  store.load()
  return { store, file, dir, workspaceSettings, workspaceServers }
}

describe('globalSettingsStore', () => {
  it('seeds the file when the panel has no settings yet', async () => {
    const { store, file } = await makeStore(null)

    expect(fs.existsSync(file)).toBe(true)
    expect(store.configError).toBeNull()
    expect(store.control.port).toBe(3999)
    expect(store.control.host).toBe('local')
    expect(store.host.intervalMs).toBe(15000)
    expect(store.backups.keep).toBe(5)
    expect(globalSettingsSchema(read(file)) instanceof type.errors, JSON.stringify(globalSettingsSchema(read(file)))).toBe(false)
    expect(read(file).meta.schema).toBe(CONFIG_SCHEMA)
  })

  it('merges an auth patch without dropping the other control fields', async () => {
    const { store } = await makeStore({
      control: { port: 3999, host: 'local', openBrowser: true, auth: { enabled: false, maxLoginAttempts: 9 } },
    })

    store.updateControl({ auth: { enabled: true } })

    expect(store.control.auth.enabled).toBe(true)
    expect(store.control.auth.maxLoginAttempts).toBe(9)
    expect(store.control.openBrowser).toBe(true)
    expect(store.control.port).toBe(3999)
  })

  it('updates the host and backups blocks', async () => {
    const { store, file } = await makeStore({})

    store.updateHost({ intervalMs: 6000, diskUsedPercent: 80 })
    store.updateBackups({ keep: 9, includePaths: ['/srv/data'] })

    expect(store.host.intervalMs).toBe(6000)
    expect(store.host.enabled).toBe(true)
    expect(store.backups.keep).toBe(9)
    expect(store.backups.includePaths).toEqual(['/srv/data'])
    const written = read(file)
    expect(written.host.intervalMs).toBe(6000)
    expect(written.backups.keep).toBe(9)
  })

  it('merges the backups schedule instead of replacing it', async () => {
    const { store, file } = await makeStore({})

    store.updateBackups({ schedule: { intervalMs: 3_600_000, keep: 12 } })
    expect(store.backups.schedule).toEqual({ intervalMs: 3_600_000, keep: 12 })

    store.updateBackups({ schedule: { intervalMs: 0 } })
    expect(store.backups.schedule.intervalMs, 'the sent member changed').toBe(0)
    expect(store.backups.schedule.keep, 'the unsent member survived the patch').toBe(12)
    expect(read(file).backups.schedule.keep).toBe(12)
  })

  it('defaults the schedule off, so an existing config archives nothing', async () => {
    const { store } = await makeStore({})
    expect(store.backups.schedule).toEqual({ intervalMs: 0, keep: 7 })
  })

  it('tolerates a key a newer release wrote instead of resetting the group', async () => {
    const { store, file } = await makeStore({
      control: { port: 4123, host: 'local', futurePanelFlag: true },
      futureTopLevelBlock: { anything: true },
    })

    expect(store.configError).toBeNull()
    expect(store.control.port).toBe(4123)
    const warnings = store.configWarnings.join('\n')
    expect(warnings).toContain('futurePanelFlag')
    expect(warnings).toContain('futureTopLevelBlock')

    expect(read(file).futureTopLevelBlock).toBeDefined()
    expect(read(file).control.futurePanelFlag).toBe(true)
  })

  it('refuses a control patch that is simply wrong and leaves the file alone', async () => {
    const { store, file } = await makeStore({ control: { port: 3999 } })
    const before = await fs.promises.readFile(file, 'utf8')

    expect(() => store.updateControl({ host: 'not a host' as never })).toThrow(ConfigError)
    expect(() => store.updateControl({ auth: { maxLoginAttempts: 0 } as never })).toThrow(ConfigError)
    expect(await fs.promises.readFile(file, 'utf8')).toBe(before)
  })

  it('never lets a settings write touch a workspace file', async () => {
    const { store, workspaceSettings, workspaceServers } = await makeStore({})
    const settingsBefore = await fs.promises.readFile(workspaceSettings, 'utf8')
    const serversBefore = await fs.promises.readFile(workspaceServers, 'utf8')

    store.updateControl({ label: 'Global only' })
    store.updateHost({ intervalMs: 7000 })
    store.updateBackups({ keep: 2 })

    expect(await fs.promises.readFile(workspaceSettings, 'utf8')).toBe(settingsBefore)
    expect(await fs.promises.readFile(workspaceServers, 'utf8')).toBe(serversBefore)
  })

  it('is quiet about its own write, and picks up somebody else’s', async () => {
    const { store, file } = await makeStore({})

    store.updateControl({ label: 'via the panel' })
    expect(store.reloadFromDisk()).toEqual({ changed: false, applied: false, error: null })

    await fs.promises.writeFile(file, configJson({ control: { port: 4111 } }))
    const reloaded = store.reloadFromDisk()
    expect(reloaded.changed).toBe(true)
    expect(reloaded.applied).toBe(true)
    expect(store.control.port).toBe(4111)
    expect(store.reloadFromDisk()).toEqual({ changed: false, applied: false, error: null })
  })

  it('refuses a save over an edit it has not read yet', async () => {
    const { store, file } = await makeStore({})
    let conflicts = 0
    store.onConflict(() => conflicts++)

    const edited = configJson({ host: { tempCommand: 'cat /tmp/temp' } })
    await fs.promises.writeFile(file, edited)

    expect(() => store.updateBackups({ keep: 2 })).toThrow(/changed on disk/)
    expect(conflicts).toBe(1)
    expect(await fs.promises.readFile(file, 'utf8')).toBe(edited)

    store.reloadFromDisk()
    store.updateBackups({ keep: 2 })
    expect(read(file).host.tempCommand).toBe('cat /tmp/temp')
  })

  it('refuses a save over a hand edit it could not parse, and keeps the file', async () => {
    const { store, file } = await makeStore({})
    const broken = '{ "host": { "tempCommand": "cat /tmp/temp" }, }'
    await fs.promises.writeFile(file, broken)
    expect(store.reloadFromDisk().error).toMatch(/cannot parse/)

    expect(() => store.updateBackups({ keep: 2 })).toThrow(/cannot be used .*cannot parse/)
    expect(await fs.promises.readFile(file, 'utf8')).toBe(broken)
    expect(store.reloadFromDisk().changed).toBe(false)
    expect(() => store.updateBackups({ keep: 2 })).toThrow(ConfigError)
    expect(await fs.promises.readFile(file, 'utf8')).toBe(broken)

    await fs.promises.writeFile(file, configJson({ host: { tempCommand: 'cat /tmp/temp' } }))
    store.reloadFromDisk()
    store.updateBackups({ keep: 2 })
    expect(read(file).host.tempCommand).toBe('cat /tmp/temp')
    expect(read(file).backups.keep).toBe(2)
  })

  it('refuses a save over a hand edit the reload guard refused', async () => {
    const { store, file } = await makeStore({})
    const edited = configJson({ host: { tempCommand: 'refused' } })
    await fs.promises.writeFile(file, edited)
    expect(store.reloadFromDisk(() => 'it would expose the panel').applied).toBe(false)
    expect(() => store.updateBackups({ keep: 2 })).toThrow(/cannot be used .*expose/)
    expect(await fs.promises.readFile(file, 'utf8')).toBe(edited)
  })

  it('refuses a save when it started over a file it could not parse', async () => {
    const { store, file } = await makeStore({})
    await fs.promises.writeFile(file, '{ nope')
    store.load()
    expect(() => store.updateBackups({ keep: 2 })).toThrow(/cannot be used/)
    expect(await fs.promises.readFile(file, 'utf8')).toBe('{ nope')
  })

  it('never rewrites a file a newer release wrote as its own schema', async () => {
    const newer = `${JSON.stringify({ meta: { writtenBy: '9.0.0', schema: 99 }, control: { port: 3999 }, future: { x: 1 } }, null, 2)}\n`

    const { store, file } = await makeStore({})
    await fs.promises.writeFile(file, newer)
    store.load()
    expect(store.configError).toMatch(/schema 99/)
    expect(() => store.updateBackups({ keep: 2 })).toThrow(/cannot be used .*schema 99/)
    expect(await fs.promises.readFile(file, 'utf8')).toBe(newer)

    const running = await makeStore({})
    await fs.promises.writeFile(running.file, newer)
    expect(running.store.reloadFromDisk().applied).toBe(false)
    expect(() => running.store.updateBackups({ keep: 2 })).toThrow(/cannot be used .*schema 99/)
    expect(await fs.promises.readFile(running.file, 'utf8')).toBe(newer)
    expect(running.store.rawConfig.future).toBeUndefined()
  })

  it('reports a settings file that went away instead of re-seeding it', async () => {
    const { store, file } = await makeStore({})

    await fs.promises.rm(file)
    const result = store.reloadFromDisk()

    expect(result.changed).toBe(false)
    expect(result.error).toContain('is gone')
    expect(fs.existsSync(file)).toBe(false)
    expect(store.control.port).toBe(3999)
  })

  it('tells its listeners when the file changes', async () => {
    const { store, file } = await makeStore({})
    let notified = 0
    store.onChange(() => notified++)

    store.updateControl({ label: 'x' })
    expect(notified).toBe(1)

    await fs.promises.writeFile(file, configJson({ control: { label: 'y' } }))
    store.load()
    expect(notified).toBe(2)
  })

  it('reports the schema it read and any pending migration', async () => {
    const { store } = await makeStore({})
    expect(store.configSchemaVersion).toBe(CONFIG_SCHEMA)
    expect(store.pendingMigrations).toEqual([])
  })

  /** Break the file before building the store: a store that read a good file first keeps its schemaVersion. */
  it('does not claim a migration for a file that cannot be parsed', async () => {
    const dir = await tempDir()
    const file = path.join(dir, 'settings.json')
    await fs.promises.writeFile(file, '{ nope')
    const store = new GlobalSettingsStore(file)
    store.load()

    expect(store.configError).toContain('cannot parse')
    expect(store.pendingMigrations, '`migrate` cannot lift a file it cannot read').toEqual([])
  })

  it('clears the parse verdict once the file reads again', async () => {
    const dir = await tempDir()
    const file = path.join(dir, 'settings.json')
    await fs.promises.writeFile(file, '{ nope')
    const store = new GlobalSettingsStore(file)
    store.load()
    expect(store.pendingMigrations).toEqual([])

    await fs.promises.writeFile(file, configJson({ control: { port: 4100 } }))
    store.load()

    expect(store.configError).toBeNull()
    expect(store.pendingMigrations).toEqual([])
  })

  it('reads a settings file written before the proxy existed', async () => {
    const { store } = await makeStore({ control: { port: 3999 } })

    expect(store.configError).toBeNull()
    expect(store.proxy.enabled).toBe(false)
    expect(store.proxy.engine).toBe('caddy')
    expect(store.proxy.httpPort).toBe(80)
    expect(store.proxy.httpsPort).toBe(443)
    expect(store.proxy.routes).toEqual([])
  })

  it('replaces the route list a proxy patch sends, and keeps the rest', async () => {
    const { store, file } = await makeStore({})

    store.updateProxy({
      enabled: true,
      httpPort: 4480,
      httpsPort: 4443,
      email: 'me@example.com',
      routes: [
        { id: 'gitea', host: 'git.example.com', target: 'server', workspace: 'default', server: 'gitea' },
      ],
    })
    expect(store.proxy.routes).toHaveLength(1)
    expect(store.proxy.routes[0]?.tls).toBe('auto')

    store.updateProxy({ staging: true })
    expect(store.proxy.routes).toHaveLength(1)
    expect(store.proxy.staging).toBe(true)
    expect(store.proxy.email).toBe('me@example.com')

    store.updateProxy({ routes: [] })
    expect(store.proxy.routes).toEqual([])
    expect(read(file).proxy.httpPort).toBe(4480)
  })

  it('refuses a proxy patch that is wrong and leaves the file alone', async () => {
    const { store, file } = await makeStore({})
    const before = await fs.promises.readFile(file, 'utf8')

    expect(() => store.updateProxy({ httpPort: 0 })).toThrow(ConfigError)
    expect(() => store.updateProxy({ routes: [{ id: 'Bad Id', host: 'x.example.com' } as never] })).toThrow(ConfigError)
    expect(await fs.promises.readFile(file, 'utf8')).toBe(before)
  })
})

describe('shipped global seed', () => {
  it('validates and declares no workspace-scoped block', () => {
    const parsed = globalSettingsSchema(SEED_GLOBAL_SETTINGS)
    expect(parsed instanceof type.errors, JSON.stringify(parsed)).toBe(false)
    for (const key of ['defaults', 'logs', 'notifications', 'ddns'])
      expect(SEED_GLOBAL_SETTINGS).not.toHaveProperty(key)
  })
})

/** `parseGrouped` warns that a group missing from `keys` is ignored while still parsing it. */
describe('settings key lists', () => {
  it('names every group each parser reads, so a working key is never reported as ignored', () => {
    // Normalised to LF first: with CRLF the `\n}\n` boundary is never found and the slice overruns.
    const source = fs.readFileSync(path.join(process.cwd(), 'src', 'config', 'parse.ts'), 'utf8')
      .replaceAll('\r\n', '\n')

    const groupsOf = (fn: string): string[] => {
      const start = source.indexOf(`export function ${fn}(`)
      const end = source.indexOf('\n}\n', start)
      if (start === -1 || end === -1)
        throw new Error(`could not isolate ${fn} in src/config/parse.ts`)
      const scoped = source.slice(start, end)
      return [...scoped.matchAll(/\['([a-z]+)', [a-zA-Z]+Schema/g)].map(m => m[1]!)
    }

    for (const group of groupsOf('parseGlobalSettings')) {
      if (group === 'meta')
        continue
      expect(GLOBAL_SETTINGS_KEYS as readonly string[], `global group '${group}'`).toContain(group)
    }

    for (const group of groupsOf('parseWorkspaceSettings')) {
      if (group === 'meta')
        continue
      expect(WORKSPACE_SETTINGS_KEYS as readonly string[], `workspace group '${group}'`).toContain(group)
    }

    expect(groupsOf('parseGlobalSettings').length).toBeGreaterThan(0)
    expect(groupsOf('parseWorkspaceSettings').length).toBeGreaterThan(0)
  })
})
