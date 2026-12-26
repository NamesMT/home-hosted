import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import { API_TOKEN_SCOPES, PANEL_WIDE_SCOPES, scopeCatalogue } from '#src/config/secrets'
import {
  accountCreateSchema,
  accountPatchSchema,
  accountSecretSchema,
  apiTokenScopeSchema,
  appStateSchema,
  authSchema,
  backupCreatedResponseSchema,
  backupCreateSchema,
  backupEntrySchema,
  backupLocalResponseSchema,
  backupScheduleSchema,
  backupsViewSchema,
  bootstrapOrNullSchema,
  controlSchema,
  ddnsConfigSchema,
  ddnsDomainSchema,
  ddnsStatusSchema,
  defaultsSchema,
  duplicateWebhookIds,
  healthResponseSchema,
  healthSchema,
  hostSchema,
  jobCreateSchema,
  jobPatchSchema,
  jobSchema,
  logBufferLinesSchema,
  logLineSchema,
  logPageQuerySchema,
  logsSchema,
  nannyStateSchema,
  notificationDefaultsSchema,
  notificationsSchema,
  onPortConflictSchema,
  passwordValueSchema,
  portSchema,
  proxyCertificateSchema,
  proxyConfigSchema,
  proxyEngineStatusSchema,
  proxyPatchSchema,
  proxyRouteSchema,
  proxyRouteViewSchema,
  proxyStatusSchema,
  proxyViewSchema,
  restartSchema,
  restoreItemSchema,
  restorePlanSchema,
  restoreRequestSchema,
  restoreSkipSchema,
  serverCreateSchema,
  serverPatchSchema,
  serverSchema,
  serverViewSchema,
  settingsPatchSchema,
  settingsViewSchema,
  telegramChatsSchema,
  usageViewSchema,
  workspaceCreateSchema,
  workspaceIdSchema,
  workspaceSettingsPatchSchema,
  workspaceViewSchema,
} from '#src/shared/contracts'
import { contractsSource } from '../support/uis'

const packageRoot = fileURLToPath(new URL('../../', import.meta.url))

type JsonProperties = Record<string, { properties?: Record<string, unknown> }>

function properties(schema: { toJsonSchema: () => unknown }): JsonProperties {
  return (schema.toJsonSchema() as { properties: JsonProperties }).properties
}

function unwrap<T>(value: T | type.errors): T {
  if (value instanceof type.errors)
    throw new Error(value.summary)
  return value
}

describe('manual jobs', () => {
  it('accepts a missing schedule and distinguishes clearing from an untouched patch', () => {
    const input = { id: 'cleanup', command: 'cleanup' }
    expect(unwrap(jobCreateSchema(input))).toEqual(input)
    expect(unwrap(jobSchema(input)).schedule).toBe('')
    expect(unwrap(jobPatchSchema({}))).toEqual({})
    expect(unwrap(jobPatchSchema({ schedule: null }))).toEqual({ schedule: null })
    expect(jobCreateSchema({ ...input, schedule: 'bad' }) instanceof type.errors).toBe(true)
  })
})

describe('server schema', () => {
  it('accepts a port, and null for "no port"', () => {
    expect(portSchema(4000)).toBe(4000)
    expect(portSchema(null)).toBeNull()
    expect(portSchema(0) instanceof type.errors).toBe(true)
    expect(portSchema(70000) instanceof type.errors).toBe(true)
  })

  it('rejects a malformed env map', () => {
    const parsed = serverSchema({ id: 'a', command: 'node', env: { FINE: 'x', BAD: 1 } })
    expect(parsed instanceof type.errors).toBe(true)
  })

  it('accepts a data env map and rejects a non-string path', () => {
    const parsed = serverSchema({ id: 'a', command: 'node', dataEnvs: { DATA_DIR: '/srv/a' } })
    expect(parsed).toMatchObject({ dataEnvs: { DATA_DIR: '/srv/a' } })
    expect(serverSchema({ id: 'a', command: 'node', dataEnvs: { DATA_DIR: 1 } }) instanceof type.errors).toBe(true)
    expect(unwrap(serverSchema({ id: 'a', command: 'node' })).dataEnvs).toEqual({})
  })

  it('accepts null bootstrap and enforces its numeric bounds', () => {
    expect(bootstrapOrNullSchema(null)).toBeNull()
    expect(bootstrapOrNullSchema({ command: 'node' })).toMatchObject({ command: 'node', runOnce: true })
    expect(bootstrapOrNullSchema({ command: 'node', timeoutMs: 10 }) instanceof type.errors).toBe(true)
  })

  it('carries the dump and load hooks through both the schema and the patch', () => {
    const hooks = {
      dump: { command: 'mongodump', args: ['--archive={dumpDir}/db.archive'] },
      load: { command: 'mongorestore', args: ['--archive={dumpDir}/db.archive'] },
    }
    const parsed = unwrap(serverSchema({ id: 'db', command: 'node', ...hooks }))
    expect(parsed.dump?.command).toBe('mongodump')
    expect(parsed.load?.command).toBe('mongorestore')
    expect(parsed.dump?.timeoutMs).toBe(600000)

    // The patch is what the editor sends, so a missing key here is an uneditable field.
    const patched = unwrap(serverPatchSchema(hooks))
    expect(patched.dump?.command).toBe('mongodump')
    expect(patched.load?.command).toBe('mongorestore')

    expect(unwrap(serverPatchSchema({ dump: null })).dump).toBeNull()
    expect(serverSchema({ id: 'db', command: 'node', dump: { command: 'x', nope: 1 } }) instanceof type.errors).toBe(true)
  })

  it('rejects an unknown bind host but accepts local/lan/ipv4', () => {
    expect(unwrap(serverSchema({ id: 'a', command: 'node', bind: 'lan' })).bind).toBe('lan')
    expect(unwrap(serverSchema({ id: 'a', command: 'node', bind: '10.0.0.5' })).bind).toBe('10.0.0.5')
    expect(serverSchema({ id: 'a', command: 'node', bind: 'not a host' }) instanceof type.errors).toBe(true)
  })

  it('bounds logBufferLines', () => {
    expect(logBufferLinesSchema(500)).toBe(500)
    expect(logBufferLinesSchema(10) instanceof type.errors).toBe(true)
  })

  it('pins every onPortConflict value, and defaults to block', () => {
    for (const value of ['block', 'warn', 'follow', 'reclaim', 'kill'] as const)
      expect(onPortConflictSchema(value)).toBe(value)

    expect(onPortConflictSchema('nuke') instanceof type.errors).toBe(true)
    expect(unwrap(serverSchema({ id: 'a', command: 'node' })).onPortConflict).toBe('block')
    expect(unwrap(serverPatchSchema({}))).toEqual({})
    expect(unwrap(serverPatchSchema({ onPortConflict: 'kill' }))).toEqual({ onPortConflict: 'kill' })
  })
})

describe('nanny files', () => {
  it('ignore a key another release added, at both levels', () => {
    const state = { serverId: 'a', nannyPid: 1, childPid: null, startedAt: 1, logFile: 'x', heartbeatAt: 1, extra: 1, lastExit: { code: 0, signal: null, at: 1, runtimeMs: 1, extra: 1 } }
    expect(nannyStateSchema(state) instanceof type.errors).toBe(false)
    expect(nannyStateSchema({ ...state, proof: { version: 1, port: 65536, key: 'bad' } })).toBeInstanceOf(type.errors)
    expect(nannyStateSchema({ ...state, nannyPid: 'x' })).toBeInstanceOf(type.errors)
  })
})

describe('workspace ids', () => {
  it('caps a new id at 40 characters and refuses a Windows device name', () => {
    expect(workspaceCreateSchema({ id: 'a'.repeat(40) }) instanceof type.errors).toBe(false)
    expect(workspaceCreateSchema({ id: 'a'.repeat(41) })).toBeInstanceOf(type.errors)
    for (const reserved of ['con', 'prn', 'aux', 'nul', 'com1', 'com9', 'lpt1', 'lpt9'])
      expect(workspaceCreateSchema({ id: reserved }), reserved).toBeInstanceOf(type.errors)
    for (const allowed of ['console', 'com10', 'nul-2', 'com', 'lpt'])
      expect(workspaceCreateSchema({ id: allowed }) instanceof type.errors, allowed).toBe(false)
  })

  it('still reads an id an older release registered', () => {
    expect(workspaceIdSchema('a'.repeat(60)) instanceof type.errors).toBe(false)
    expect(workspaceIdSchema('con') instanceof type.errors).toBe(false)
  })
})

describe('patch surface', () => {
  it('covers every editable field of the server schema, and only those', () => {
    const full = Object.keys(properties(serverSchema)).sort()
    const patch = Object.keys(properties(serverPatchSchema)).sort()
    expect([...patch, 'id'].sort()).toEqual(full)
  })

  it('mirrors each nested group field for field', () => {
    const full = properties(serverSchema)
    const patch = properties(serverPatchSchema)
    for (const group of ['restart', 'health', 'stop'] as const) {
      expect(Object.keys(patch[group]?.properties ?? {}).sort(), group)
        .toEqual(Object.keys(full[group]?.properties ?? {}).sort())
    }

    // `health.http` is one level deeper, so the loop above only compares the group's own key.
    const fullHttp = full.health?.properties?.http as { properties?: Record<string, unknown> } | undefined
    // The patch also takes `null` for the group (it clears it), so its object branch is the one compared.
    const patchHttpNode = patch.health?.properties?.http as { properties?: Record<string, unknown>, anyOf?: Array<{ properties?: Record<string, unknown> }> } | undefined
    const patchHttp = patchHttpNode?.anyOf?.find(branch => branch.properties !== undefined) ?? patchHttpNode
    expect(Object.keys(patchHttp?.properties ?? {}).sort(), 'health.http')
      .toEqual(Object.keys(fullHttp?.properties ?? {}).sort())
  })

  it('keeps the nested patch groups free of defaults', () => {
    const patch = serverPatchSchema({ restart: { maxRetries: 9 } })
    expect(patch).toEqual({ restart: { maxRetries: 9 } })
    expect(unwrap(restartSchema({})).enabled).toBe(true)
  })

  /**
   * `applyPatch` replaces these groups whole, so a default in their patch overwrites stored siblings.
   * Populate the group: an empty patch is default-free under either shape.
   */
  it('fills no default into a replaced group, so a partial edit keeps the siblings', () => {
    for (const group of ['bootstrap', 'dump', 'load'] as const) {
      expect(unwrap(serverPatchSchema({ [group]: { command: 'x' } } as never)), group)
        .toEqual({ [group]: { command: 'x' } })
    }
    expect(unwrap(serverPatchSchema({ load: { command: 'mongorestore', waitMs: 9000 } } as never)))
      .toEqual({ load: { command: 'mongorestore', waitMs: 9000 } })

    // The full config schema still seeds them, or a hand-written entry loses its documented defaults.
    expect(unwrap(serverSchema({ id: 'a', command: 'node', bootstrap: { command: 'x' } } as never)))
      .toMatchObject({ bootstrap: { command: 'x', args: [], env: {}, timeoutMs: 120000, runOnce: true } })
    expect(unwrap(serverPatchSchema({ bootstrap: null } as never))).toEqual({ bootstrap: null })
  })

  it('rejects unknown keys instead of keeping them', () => {
    expect(serverSchema({ id: 'a', command: 'node', typo: true } as unknown) instanceof type.errors).toBe(true)
    expect(serverPatchSchema({ dataDir: '/tmp/x' } as unknown) instanceof type.errors).toBe(true)
    expect(serverPatchSchema({ restart: { maxRetries: 1, typo: 2 } } as unknown) instanceof type.errors).toBe(true)
    expect(serverCreateSchema({ id: 'a', command: 'node', autostartt: true } as unknown) instanceof type.errors).toBe(true)
    expect(unwrap(serverPatchSchema({ restart: { maxRetries: 1 } }))).toEqual({ restart: { maxRetries: 1 } })
  })

  /** Existing files carry no `scope`, so it stays optional with no default: one would rewrite every home on save. */
  it('keeps the schedule scope optional, bounded, and free of defaults', () => {
    const schedule = unwrap(backupScheduleSchema({}))
    expect('scope' in schedule, 'an untouched config must not grow a scope').toBe(false)
    expect('encrypt' in schedule, 'nor an encryption switch').toBe(false)
    expect(schedule).toMatchObject({ intervalMs: 0, keep: 7 })

    expect(unwrap(backupScheduleSchema({ scope: { mode: 'only', ids: ['global:settings'] } })).scope)
      .toEqual({ mode: 'only', ids: ['global:settings'] })

    expect(backupScheduleSchema({ scope: { mode: 'only', ids: [] } }) instanceof type.errors).toBe(true)
    expect(backupScheduleSchema({ scope: { mode: 'only', ids: [''] } }) instanceof type.errors).toBe(true)
    expect(backupScheduleSchema({ scope: { mode: 'maybe', ids: ['a'] } }) instanceof type.errors).toBe(true)
    expect(backupScheduleSchema({ scope: { mode: 'only', ids: ['a'], typo: 1 } }) instanceof type.errors).toBe(true)
  })

  it('mirrors dataEnvs and the backup payloads', () => {
    expect(unwrap(serverPatchSchema({ dataEnvs: { DATA_DIR: '/srv/a' } }))).toEqual({ dataEnvs: { DATA_DIR: '/srv/a' } })
    expect(backupCreateSchema({}) instanceof type.errors).toBe(false)
    expect(backupCreateSchema({ password: 'hunter2' }) instanceof type.errors).toBe(false)
    expect(backupCreateSchema({ password: '' }) instanceof type.errors).toBe(true)
    expect(backupCreateSchema({ include: ['config', 'data:/srv/a'] }) instanceof type.errors).toBe(false)
    expect(backupCreateSchema({ include: [] }) instanceof type.errors).toBe(true)
    expect(backupCreateSchema({ include: 'config' } as unknown) instanceof type.errors).toBe(true)

    expect(backupCreateSchema({ exclude: ['global:secrets'] }) instanceof type.errors).toBe(false)
    expect(backupCreateSchema({ exclude: [] }) instanceof type.errors).toBe(true)
    expect(backupCreateSchema({ exclude: 'global:secrets' } as unknown) instanceof type.errors).toBe(true)
    expect(backupCreateSchema({ include: ['workspace:default'], exclude: ['workspace:default:secrets'] }) instanceof type.errors).toBe(false)
    expect(backupCreateSchema({ excludes: ['global:secrets'] } as unknown) instanceof type.errors).toBe(true)
  })

  it('mirrors the restore payload, including the exclusion', () => {
    expect(restoreRequestSchema({}) instanceof type.errors).toBe(false)
    expect(restoreRequestSchema({ name: 'x.zip' }) instanceof type.errors).toBe(false)
    expect(restoreRequestSchema({ name: 'x.zip', include: ['global:settings'] }) instanceof type.errors).toBe(false)
    expect(restoreRequestSchema({ name: 'x.zip', exclude: ['global:secrets'] }) instanceof type.errors).toBe(false)
    expect(restoreRequestSchema({ name: 'x.zip', include: ['workspace:default'], exclude: ['workspace:default:secrets'] }) instanceof type.errors).toBe(false)
    expect(restoreRequestSchema({ name: 'x.zip', exclude: [] }) instanceof type.errors).toBe(true)
    expect(restoreRequestSchema({ name: 'x.zip', excludes: ['global:secrets'] } as unknown) instanceof type.errors).toBe(true)
  })

  it('requires id and command to create', () => {
    expect(serverCreateSchema({ id: 'a' }) instanceof type.errors).toBe(true)
    expect(serverCreateSchema({ id: 'a', command: 'node' })).toMatchObject({ id: 'a', command: 'node' })
    expect(serverCreateSchema({ id: 'Bad Id', command: 'node' }) instanceof type.errors).toBe(true)
  })
})

describe('view contracts', () => {
  it('parses a state payload that carries the full effective config', () => {
    const config = serverSchema({ id: 'web', command: 'node', port: null })
    const view = {
      id: 'web',
      config,
      bindHost: '127.0.0.1',
      url: null,
      status: 'stopped',
      health: 'unknown',
      portState: 'free',
      pid: null,
      startedAt: null,
      exitCode: null,
      exitSignal: null,
      restarts: 0,
      maxRetries: 3,
      lastError: null,
      nextRetryAt: null,
      unhealthySince: null,
      bufferedLines: 0,
      responseMs: null,
      resources: null,
      history: {
        windowMs: 86400000,
        uptimeRatio: null,
        restarts: 0,
        crashes: 0,
        forcedRestarts: 0,
        lastCrashAt: null,
        lastExitAt: null,
        lastRuntimeMs: null,
        events: [],
      },
    }

    expect(serverViewSchema(view) instanceof type.errors).toBe(false)
    const part = { processes: 1, cpuPercent: null, rssBytes: 123 }
    const resources = { processes: 2, cpuPercent: null, rssBytes: 246, sampledAt: 10, application: part, nanny: part }
    expect(serverViewSchema({ ...view, resources })).toMatchObject({ resources })
    expect(serverViewSchema({ ...view, resources: { ...resources, nanny: 'invalid' } })).toBeInstanceOf(type.errors)
    const usage = { id: 'app', workspaceId: 'default', label: 'App', status: 'running', application: part, nanny: part }
    expect(usageViewSchema({ servers: [usage] })).toMatchObject({ servers: [usage] })
    expect(usageViewSchema({ servers: [{ ...usage, application: 0 }] })).toBeInstanceOf(type.errors)

    expect(serverViewSchema(view), 'absent is valid').not.toBeInstanceOf(type.errors)
    expect(view).not.toHaveProperty('restartRequired')
    expect(serverViewSchema({ ...view, restartRequired: true }) instanceof type.errors, 'true is valid').toBe(false)
    expect(serverViewSchema({ ...view, restartRequired: 'yes' }) instanceof type.errors, 'a non-boolean is not').toBe(true)
    expect(view).not.toHaveProperty('lastStderr')
    expect(serverViewSchema({ ...view, lastStderr: ['boom'] }) instanceof type.errors, 'a crash\'s stderr lines are valid').toBe(false)
    expect(serverViewSchema({ ...view, lastStderr: 'boom' }) instanceof type.errors, 'a bare string is not').toBe(true)

    const workspace = {
      id: 'default',
      label: 'Default',
      configPath: '/repo/.home-hosted/.hh/default/servers.config.json',
      settingsPath: '/repo/.home-hosted/.hh/default/settings.json',
      configError: null,
      logsDir: '/repo/.home-hosted/.hh/default/.logs',
      defaults: unwrap(defaultsSchema({})),
      logs: unwrap(logsSchema({})),
      notifications: {
        defaults: { onCrash: true, onUnhealthy: true, onForcedRestart: true, onRecovered: false, onHost: true, onDdns: true, cooldownMs: 120000 },
        destinations: [{
          id: 'tg',
          kind: 'telegram',
          enabled: false,
          useOwnSettings: false,
          onCrash: true,
          onUnhealthy: true,
          onForcedRestart: true,
          onRecovered: false,
          onHost: true,
          onDdns: true,
          cooldownMs: 120000,
          chatId: '',
          tokenSet: false,
          url: null,
          method: null,
          format: null,
          headers: null,
          lastResult: null,
          lastResultAt: null,
        }],
      },
      serverCount: 1,
      runningCount: 0,
      crashedCount: 0,
      servers: [view],
    }

    expect(workspaceViewSchema(workspace) instanceof type.errors).toBe(false)

    const state = appStateSchema({
      control: {
        label: 'Stock UI',
        port: 3999,
        host: 'local',
        bindHost: '127.0.0.1',
        url: 'http://127.0.0.1:3999',
        openBrowser: false,
        restartRequired: false,
        auth: {
          enabled: false,
          passwordSet: false,
          passwordUpdatedAt: null,
          apiTokenSet: false,
          exposed: false,
          blockedReason: null,
          sessionTtlMs: 604800000,
          cookieSecure: 'auto',
          trustProxy: false,
          maxLoginAttempts: 5,
          lockoutMs: 60000,
          usingDefaultPassword: false,
        },
        tls: {
          enabled: false,
          certPresent: false,
          subject: null,
          issuer: null,
          validFrom: null,
          validTo: null,
          daysRemaining: null,
          fingerprint: null,
          keyMatches: null,
          error: null,
        },
        protocol: 'http',
      },
      host: {
        enabled: true,
        cpus: 4,
        loadAvg: [0.1, 0.2, 0.3],
        uptimeMs: 1000,
        memoryUsedPercent: 10,
        swapUsedPercent: 0,
        tempCelsius: null,
        disks: [],
        alerts: [],
        sampledAt: null,
      },
      /**
       * A frame from before the scheduled backup: do not add `schedule`/`lastAutomaticAt` here;
       * assert the newer shape separately.
       */
      backups: { enabled: true, dir: '/repo/.backups', keep: 5, includePaths: [], entries: [], files: [] },
      ui: { custom: false, dir: '/repo/.home-hosted/.hh/.ui', meta: null },
      workspaces: [workspace],
      projectDir: '/repo',
      dataRoot: '/repo/.home-hosted',
    })
    expect(state instanceof type.errors).toBe(false)
    if (!(state instanceof type.errors)) {
      const withLan = (lanAddress: unknown) => appStateSchema({ ...state, control: { ...state.control, lanAddress } })
      expect(withLan('192.168.1.201') instanceof type.errors).toBe(false)
      expect(withLan(null) instanceof type.errors).toBe(false)
      expect(withLan(201) instanceof type.errors).toBe(true)
    }
    expect(appStateSchema({ ...(state as Record<string, unknown>), version: '0.7.0' }) instanceof type.errors).toBe(false)
    expect(appStateSchema({ ...(state as Record<string, unknown>), settingsPath: '/repo/.home-hosted/.hh/settings.json' }) instanceof type.errors).toBe(false)
    expect(appStateSchema({ ...(state as Record<string, unknown>), settingsPath: 7 }) instanceof type.errors).toBe(true)

    const frame = state as Record<string, unknown>
    expect(appStateSchema({
      ...frame,
      backups: { ...(frame.backups as Record<string, unknown>), schedule: { intervalMs: 86_400_000, keep: 7 }, lastAutomaticAt: null },
    }) instanceof type.errors, 'a newer frame is still accepted').toBe(false)

    const host = frame.host as Record<string, unknown>
    expect(appStateSchema({ ...frame, host: { ...host, unmeasured: ['load', 'swap'] } }) instanceof type.errors).toBe(false)
    expect(appStateSchema({ ...frame, host: { ...host, unmeasured: ['gpu'] } }) instanceof type.errors).toBe(false)
    expect(appStateSchema({ ...frame, host: { ...host, unmeasured: 'load' } }) instanceof type.errors).toBe(true)
  })

  /** `onUndeclaredKey('ignore')` does not reach `schedule.scope`, one level down. */
  it('carries a schedule scope, and accepts fields it does not know at either level', () => {
    const backups = { enabled: true, dir: '/repo/.backups', keep: 5, includePaths: [], entries: [], files: [] }
    const scoped = { ...backups, schedule: { intervalMs: 86_400_000, keep: 7, scope: { mode: 'except', ids: ['global:secrets'] } } }
    expect(backupsViewSchema(scoped) instanceof type.errors, 'a scope is readable').toBe(false)

    expect(backupsViewSchema({
      ...scoped,
      futureTopLevel: 1,
      schedule: { ...scoped.schedule, futureMember: 2, scope: { ...scoped.schedule.scope, futureScopeMember: 3 } },
    }) instanceof type.errors, 'an unknown field at either level must not blank the page').toBe(false)
  })

  it('takes either answer of the local backup channel: the plan, or the archive written', () => {
    const file = { name: 'b.zip', sizeBytes: 1, createdAt: 1, encrypted: false }
    expect(backupLocalResponseSchema({ apply: false, entries: [], includePaths: [] }) instanceof type.errors).toBe(false)
    expect(backupLocalResponseSchema({ file, files: [file] }) instanceof type.errors).toBe(false)
    expect(backupLocalResponseSchema({ apply: true, entries: [], includePaths: [] }) instanceof type.errors).toBe(true)
  })

  it('gives every response schema the deep ignore, so a nested addition never blanks a client', () => {
    // The barrel and every submodule, so a split cannot shrink the scan.
    const source = contractsSource(packageRoot)

    /** A body ends at the first column-0 `\n})` after its start; one lazy regex would run on into the next schema. */
    function declarations(): Array<{ name: string, body: string, trailer: string }> {
      const found: Array<{ name: string, body: string, trailer: string }> = []
      for (const match of source.matchAll(/^export const (\w+) = lazy\(\(\) => type\(\{/gm)) {
        const start = match.index!
        const end = source.indexOf('\n})', start)
        if (end === -1)
          continue
        found.push({
          name: match[1]!,
          body: source.slice(start, end).replace(`export const ${match[1]!} = lazy(() => type({`, ''),
          trailer: source.slice(end, end + 40),
        })
      }
      return found
    }

    const all = declarations()
    const strict = new Set(all.filter(decl => decl.trailer.startsWith('\n}).onUndeclaredKey(\'reject\')')).map(decl => decl.name))
    expect(strict.size, 'the parser must find the config schemas, or this scan guards nothing').toBeGreaterThan(10)
    expect(all.length, 'the scan must cover the whole contracts directory, not only the barrel').toBeGreaterThan(100)

    const VIEW = /(?:View|State|Saved|Status|Message|Response)Schema$/
    const offenders: string[] = []
    let considered = 0

    for (const decl of all) {
      if (!VIEW.test(decl.name) || strict.has(decl.name))
        continue
      if (![...strict].some(name => new RegExp(`\\b${name}\\b`).test(decl.body)))
        continue
      considered += 1
      if (!decl.trailer.startsWith('\n}).onDeepUndeclaredKey(\'ignore\')'))
        offenders.push(decl.name)
    }

    expect(considered, 'the scan must find the views that embed a config group').toBeGreaterThan(5)
    expect(offenders, 'a response schema embedding a strict group must use onDeepUndeclaredKey').toEqual([])
  })

  it('accepts a nested unknown key on every view that embeds a config group', () => {
    const host = {
      enabled: true,
      intervalMs: 15_000,
      diskPaths: ['.'],
      diskUsedPercent: 90,
      memoryUsedPercent: 90,
      swapUsedPercent: 50,
      loadPerCpu: 2,
      tempCelsius: 80,
    }

    // The only error a nested addition may produce is a missing key, never "must be removed".
    const withFuture = settingsViewSchema({ control: {}, host: { ...host, futureKnob: 42 }, backups: {}, ui: {} } as never)
    const summary = withFuture instanceof type.errors ? withFuture.summary : ''
    expect(summary, 'a nested addition must not be named as removable').not.toContain('futureKnob')

    expect(hostSchema({ ...host, futureKnob: 42 } as never) instanceof type.errors, 'a config file still rejects').toBe(true)
  })
})

/** Core may not special-case a server entry; panel-owned infrastructure (proxy, docker, providers) is fine. */
describe('genericity', () => {
  async function sourceFiles(dir: string): Promise<string[]> {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true })
    const found: string[] = []
    for (const entry of entries) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory())
        found.push(...await sourceFiles(full))
      else if (entry.name.endsWith('.ts'))
        found.push(full)
    }
    return found
  }

  it('has no server-specific global config or placeholders', async () => {
    const files = await sourceFiles(path.join(packageRoot, 'src'))
    // Guard the guard: an empty or broken walk would make this pass vacuously.
    expect(files.length).toBeGreaterThan(100)

    for (const file of files) {
      const text = await fs.promises.readFile(file, 'utf8')
      const relative = path.relative(packageRoot, file)
      expect(text, `${relative} must not know about a particular server`).not.toMatch(/\b(omniroute|gitea|jellyfin|nextcloud|plex|sonarr|radarr)\b/i)
      expect(text, `${relative} must not define a dataDir/staticDir global`).not.toMatch(/\b(dataDir|staticDir)\b/)
    }
  })
})

describe('log cursors', () => {
  it('parses `<ts>` and `<ts>:<n>`, and refuses anything else', () => {
    expect(logPageQuerySchema({ after: '1700000000000:3' })).toEqual({ after: { ts: 1_700_000_000_000, n: 3 } })
    expect(logPageQuerySchema({ since: '42' })).toEqual({ since: { ts: 42, n: null } })
    for (const bad of ['', '1:', ':1', '-1', '1.5', '1:2:3', '12345678901234'])
      expect(logPageQuerySchema({ before: bad }) instanceof type.errors, bad).toBe(true)
  })

  it('carries a line\'s cursor as an optional field', () => {
    expect(logLineSchema({ ts: 1, stream: 'stdout', text: 'x' }) instanceof type.errors).toBe(false)
    expect(logLineSchema({ ts: 1, stream: 'stdout', text: 'x', cursor: '1:0' }) instanceof type.errors).toBe(false)
  })
})

describe('account payloads', () => {
  it('refuses an account with no scope, on create and on patch', () => {
    expect(accountCreateSchema({ id: 'a', scopes: [] }) instanceof type.errors).toBe(true)
    expect(accountCreateSchema({ id: 'a', scopes: ['read'] }) instanceof type.errors).toBe(false)
    expect(accountPatchSchema({ scopes: [] }) instanceof type.errors).toBe(true)
    expect(accountPatchSchema({}) instanceof type.errors).toBe(false)
  })
})

describe('account secret payload', () => {
  it('requires the current secret', () => {
    expect(accountSecretSchema({ newSecret: 'a-good-password' }) instanceof type.errors).toBe(true)
    expect(accountSecretSchema({ currentSecret: undefined, newSecret: 'a-good-password' } as unknown) instanceof type.errors).toBe(true)
    expect(accountSecretSchema({ currentSecret: 'old-one', newSecret: 'a-good-password' }) instanceof type.errors).toBe(false)
  })

  it('accepts any non-empty secret but rejects an empty one', () => {
    expect(accountSecretSchema({ currentSecret: 'x', newSecret: 'a' }) instanceof type.errors).toBe(false)
    expect(accountSecretSchema({ currentSecret: 'x', newSecret: 'hh' }) instanceof type.errors).toBe(false)
    expect(accountSecretSchema({ currentSecret: 'x', newSecret: '' }) instanceof type.errors).toBe(true)
  })
})

describe('numeric bounds', () => {
  const ok = (schema: (input: unknown) => unknown, input: unknown): boolean =>
    !(schema(input) instanceof type.errors)

  it('holds the server bounds', () => {
    expect(portSchema(1)).toBe(1)
    expect(portSchema(65535)).toBe(65535)
    expect(ok(portSchema, 0)).toBe(false)
    expect(ok(portSchema, 65536)).toBe(false)

    expect(ok(logBufferLinesSchema, 50)).toBe(true)
    expect(ok(logBufferLinesSchema, 100000)).toBe(true)
    expect(ok(logBufferLinesSchema, 49)).toBe(false)
    expect(ok(logBufferLinesSchema, 100001)).toBe(false)
  })

  it('holds the restart bounds', () => {
    expect(ok(restartSchema, { maxRetries: 0 })).toBe(true)
    expect(ok(restartSchema, { maxRetries: -1 })).toBe(false)
    expect(ok(restartSchema, { baseDelayMs: 0 })).toBe(true)
    expect(ok(restartSchema, { baseDelayMs: -1 })).toBe(false)
    expect(ok(restartSchema, { factor: 1 })).toBe(true)
    expect(ok(restartSchema, { factor: 3 })).toBe(true)
    expect(ok(restartSchema, { factor: 0 })).toBe(false)
    expect(ok(restartSchema, { factor: 0.5 })).toBe(false)
  })

  it('holds the health bounds', () => {
    expect(ok(healthSchema, { intervalMs: 500 })).toBe(true)
    expect(ok(healthSchema, { intervalMs: 499 })).toBe(false)
    expect(ok(healthSchema, { timeoutMs: 100 })).toBe(true)
    expect(ok(healthSchema, { timeoutMs: 99 })).toBe(false)
    expect(ok(healthSchema, { unhealthyThreshold: 1 })).toBe(true)
    expect(ok(healthSchema, { unhealthyThreshold: 0 })).toBe(false)
    expect(ok(healthSchema, { forceRestartAfterMs: 0 })).toBe(true)
    expect(ok(healthSchema, { forceRestartAfterMs: -1 })).toBe(false)
  })

  it('accepts both probe schemes, and defaults to the old http one', () => {
    const defaults = unwrap(healthSchema({}))
    expect(defaults.http.scheme, 'an existing config must not start probing https').toBe('http')
    expect(defaults.http.allowInvalidCert, 'a certificate is verified unless asked otherwise').toBe(false)

    expect(ok(healthSchema, { http: { scheme: 'https' } })).toBe(true)
    expect(ok(healthSchema, { http: { scheme: 'https', allowInvalidCert: true } })).toBe(true)
    expect(ok(healthSchema, { http: { scheme: 'ftp' } })).toBe(false)
    expect(ok(healthSchema, { http: { scheme: 'https', bogus: 1 } })).toBe(false)
  })

  /** Uniqueness is a separate predicate: a `narrow` cannot render to the JSON Schema every route's OpenAPI uses. */
  it('checks the destination list shape, and reports duplicate ids separately', () => {
    const parses = (destinations: unknown): boolean => !(notificationsSchema({ destinations } as unknown) instanceof type.errors)
    expect(parses([])).toBe(true)
    expect(parses([
      { kind: 'telegram', id: 'tg', chatId: '42' },
      { kind: 'webhook', id: 'phone', url: 'https://ntfy.sh/a' },
    ])).toBe(true)
    expect(parses([{ kind: 'webhook', id: 'Bad Id', url: 'https://a/' }]), 'the id pattern still rejects').toBe(false)
    expect(parses([{ id: 'nokind', url: 'https://a/' }]), 'a destination needs a kind').toBe(false)
    expect(parses([{ kind: 'email', id: 'x' }]), 'an unknown kind is not deliverable').toBe(false)

    expect(duplicateWebhookIds([{ id: 'a' }, { id: 'b' }]), 'a unique list reports nothing').toEqual([])
    expect(duplicateWebhookIds([{ id: 'a' }, { id: 'a' }, { id: 'b' }, { id: 'b' }])).toEqual(['a', 'b'])
  })

  it('holds the auth and log bounds', () => {
    expect(ok(authSchema, { sessionTtlMs: 60000 })).toBe(true)
    expect(ok(authSchema, { sessionTtlMs: 59999 })).toBe(false)
    expect(ok(authSchema, { maxLoginAttempts: 1 })).toBe(true)
    expect(ok(authSchema, { maxLoginAttempts: 0 })).toBe(false)
    expect(ok(logsSchema, { maxBytes: 10000 })).toBe(true)
    expect(ok(logsSchema, { maxBytes: 9999 })).toBe(false)
    expect(ok(logsSchema, { keep: 1 })).toBe(true)
    expect(ok(logsSchema, { keep: 10 })).toBe(true)
    expect(ok(logsSchema, { keep: 11 })).toBe(false)
  })

  it('treats the password as any non-empty string with a sane cap', () => {
    expect(passwordValueSchema('x')).toBe('x')
    expect(passwordValueSchema('hh')).toBe('hh')
    expect(passwordValueSchema('y'.repeat(512))).toHaveLength(512)
    expect(ok(passwordValueSchema, '')).toBe(false)
    expect(ok(passwordValueSchema, 'y'.repeat(513))).toBe(false)
  })
})

describe('dynamic DNS schema', () => {
  const ok = (schema: (input: unknown) => unknown, input: unknown): boolean => !(schema(input) instanceof type.errors)

  it('defaults every new block, and keeps IPv6 off until asked for', () => {
    const parsed = unwrap(ddnsConfigSchema({}))
    expect(parsed).toMatchObject({ enabled: false, intervalMs: 300000, ttl: 1 })
    expect(parsed.ipv4).toEqual({ enabled: true, url: '' })
    expect(parsed.ipv6).toEqual({ enabled: false, url: '' })
    expect(parsed.accounts).toEqual([])
    expect(parsed.domains).toEqual([])
  })

  it('defaults a hostname to an A record, not proxied', () => {
    const parsed = unwrap(ddnsConfigSchema({ accounts: [{ id: 'cf', provider: 'cloudflare' }], domains: [{ host: 'home.example.com', account: 'cf' }] }))
    expect(parsed.domains[0]).toMatchObject({ types: ['A'], enabled: true, proxied: false })
    expect(parsed).not.toHaveProperty('proxied')
  })

  it('rejects a hostname that is not one, and an unknown record family', () => {
    expect(ok(ddnsDomainSchema, { host: 'not a host', account: 'cf' })).toBe(false)
    expect(ok(ddnsDomainSchema, { host: 'home', account: 'cf' })).toBe(false)
    expect(ok(ddnsConfigSchema, { domains: [{ host: 'home.example.com', account: 'cf', types: ['TXT'] }] })).toBe(false)
  })

  it('keeps the interval sane', () => {
    expect(ok(ddnsConfigSchema, { intervalMs: 60000 })).toBe(true)
    expect(ok(ddnsConfigSchema, { intervalMs: 59999 })).toBe(false)
    expect(ok(ddnsConfigSchema, { ttl: 0 })).toBe(false)
  })

  it('carries DDNS into the general policy, defaulting on', () => {
    expect(unwrap(notificationDefaultsSchema({})).onDdns).toBe(true)
    const patch = unwrap(workspaceSettingsPatchSchema({ notifications: { defaults: { onDdns: false } } }))
    expect(patch.notifications?.defaults?.onDdns).toBe(false)
    expect(settingsPatchSchema({ notifications: { defaults: {} } } as unknown) instanceof type.errors).toBe(true)
  })

  it.each(['onBackup', 'onCertificate', 'onAccess'] as const)('carries %s into the general policy, defaulting on', (toggle) => {
    expect(unwrap(notificationDefaultsSchema({}))[toggle]).toBe(true)
    const patch = unwrap(workspaceSettingsPatchSchema({ notifications: { defaults: { [toggle]: false } } }))
    expect(patch.notifications?.defaults).toEqual({ [toggle]: false })
  })

  it('lets a state frame from a panel without DDNS still parse', () => {
    const withDdns = unwrap(ddnsStatusSchema({ enabled: true, running: false, lastRunAt: null, lastResult: null, ipv4: '203.0.113.7', ipv6: null, records: [] }))
    expect(withDdns.records).toEqual([])
    expect('ddns' in properties(workspaceViewSchema)).toBe(true)
    expect('ddns' in properties(appStateSchema)).toBe(false)
  })
})

describe('reverse proxy schema', () => {
  const ok = (schema: (input: unknown) => unknown, input: unknown): boolean => !(schema(input) instanceof type.errors)

  it('is off with no engine installed and nothing routed', () => {
    const parsed = unwrap(proxyConfigSchema({}))
    expect(parsed).toMatchObject({ enabled: false, engine: 'caddy', httpPort: 80, httpsPort: 443, email: '', staging: false })
    expect(parsed.routes).toEqual([])
  })

  it('defaults a route to the supervised entry, automatic TLS, whole host', () => {
    const route = unwrap(proxyRouteSchema({ id: 'gitea', host: 'git.example.com' }))
    expect(route).toMatchObject({ enabled: true, target: 'server', tls: 'auto', path: '', workspace: '', server: '', url: '' })
    expect(route).not.toHaveProperty('upstreamSkipVerify')
  })

  it('verifies an https upstream unless a route opts out, in the config and in a patch', () => {
    expect(unwrap(proxyRouteSchema({ id: 'a', host: 'a.lan', upstreamSkipVerify: true })).upstreamSkipVerify).toBe(true)
    expect(ok(proxyRouteSchema, { id: 'a', host: 'a.lan', upstreamSkipVerify: 'yes' })).toBe(false)
    expect(unwrap(proxyPatchSchema({ routes: [{ id: 'a', host: 'a.lan', upstreamSkipVerify: true }] })).routes?.[0]?.upstreamSkipVerify).toBe(true)
    expect(unwrap(proxyPatchSchema({ routes: [{ id: 'a', host: 'a.lan' }] })).routes?.[0]).not.toHaveProperty('upstreamSkipVerify')
  })

  it('accepts a single-label local name and refuses something that is not a host', () => {
    expect(ok(proxyRouteSchema, { id: 'a', host: 'gitea' })).toBe(true)
    expect(ok(proxyRouteSchema, { id: 'a', host: 'media.lan' })).toBe(true)
    expect(ok(proxyRouteSchema, { id: 'a', host: 'not a host' })).toBe(false)
    expect(ok(proxyRouteSchema, { id: 'a', host: '*.example.com' })).toBe(false)
    expect(ok(proxyRouteSchema, { id: 'Bad', host: 'git.example.com' })).toBe(false)
  })

  it('keeps both ports inside the range, and the mode set closed', () => {
    expect(ok(proxyConfigSchema, { httpPort: 1, httpsPort: 65535 })).toBe(true)
    expect(ok(proxyConfigSchema, { httpPort: 0 })).toBe(false)
    expect(ok(proxyConfigSchema, { httpsPort: 65536 })).toBe(false)
    expect(ok(proxyConfigSchema, { httpsPort: 443.5 })).toBe(false)
    expect(ok(proxyRouteSchema, { id: 'a', host: 'a.example.com', tls: 'letsencrypt' })).toBe(false)
    expect(ok(proxyConfigSchema, { engine: 'traefik' })).toBe(false)
  })

  it('keeps the uploaded pairs in the config, and replaces the list in a patch', () => {
    const parsed = unwrap(proxyConfigSchema({ certificates: [{ id: 'mine', label: 'Mine' }] }))
    expect(parsed.certificates).toEqual([{ id: 'mine', label: 'Mine' }])
    expect(unwrap(proxyConfigSchema({})).certificates).toEqual([])
    expect(ok(proxyCertificateSchema, { id: 'Bad Id' })).toBe(false)
    expect(unwrap(proxyPatchSchema({ certificates: [] })).certificates).toEqual([])
  })

  it('reports where a route certificate stands', () => {
    const route = unwrap(proxyRouteSchema({ id: 'a', host: 'a.example.com' }))
    const view = unwrap(proxyRouteViewSchema({
      route,
      status: 'ok',
      upstream: '127.0.0.1:3000',
      message: null,
      certificate: { state: 'pending', message: 'the engine is waiting for a certificate' },
    }))
    expect(view.certificate?.state).toBe('pending')
    expect(unwrap(proxyRouteViewSchema({ route, status: 'ok', upstream: null, message: null })).certificate).toBeUndefined()
    expect(ok(proxyRouteViewSchema, { route, status: 'ok', upstream: null, message: null, certificate: { state: 'nope', message: null } })).toBe(false)
  })

  it('carries no defaults in the patch, and replaces the route list', () => {
    const patch = unwrap(proxyPatchSchema({ httpPort: 4480 }))
    expect(patch).toEqual({ httpPort: 4480 })
    expect(unwrap(proxyPatchSchema({ routes: [] })).routes).toEqual([])
    expect(proxyPatchSchema({ engine: 'nginx' } as unknown) instanceof type.errors).toBe(true)
  })

  it('describes an engine that has not been installed yet', () => {
    const engine = unwrap(proxyEngineStatusSchema({ id: 'caddy', installed: false, version: null, source: null, path: null, bytes: null, error: null }))
    expect(engine.installed).toBe(false)
    const status = unwrap(proxyStatusSchema({ state: 'off', pid: null, urls: [], certExpiryDays: null, since: null, lastError: null }))
    expect(status.state).toBe('off')
  })

  it('reads without the optional live-state fields', () => {
    const view = unwrap(proxyViewSchema({
      config: {},
      engine: { id: 'caddy', installed: false, version: null, source: null, path: null, bytes: null, error: null },
      engines: [{ id: 'caddy', label: 'Caddy', docsUrl: 'https://caddyserver.com/docs/', releaseUrl: '', acme: true, internalCa: true, dns01: false, tcp: false }],
      status: { state: 'off', pid: null, urls: [], certExpiryDays: null, since: null, lastError: null },
      routes: [],
      certificates: [],
    }))
    expect(view.routes).toEqual([])
    expect(view.certificates).toEqual([])
  })
})

describe('schemas moved out of their routes', () => {
  it('healthResponseSchema accepts both statuses, and only its own fields', () => {
    // The 503 body shares this response's `content`, so `degraded` has to be allowed.
    for (const status of ['ok', 'degraded'] as const)
      expect(healthResponseSchema({ status, uptimeMs: 1 }) instanceof type.errors, status).toBe(false)

    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, servers: { total: 0, running: 0, crashed: 0, unhealthy: 0 } }) instanceof type.errors).toBe(false)
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, hostAlerts: ['disk'] }) instanceof type.errors).toBe(false)
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, home: '0123456789abcdef' }) instanceof type.errors).toBe(false)
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, home: 1 }) instanceof type.errors).toBe(true)

    expect(healthResponseSchema({ status: 'ok' }) instanceof type.errors).toBe(true)

    // Accepted deliberately: a response schema tolerates a newer panel's extra key.
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, extra: true }) instanceof type.errors).toBe(false)
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, defaultWorkspaceId: '../other' }) instanceof type.errors).toBe(true)
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, authRequired: false }) instanceof type.errors).toBe(false)
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, authRequired: 'false' }) instanceof type.errors).toBe(true)
    expect(healthResponseSchema({ status: 'ok', uptimeMs: 1, servers: { total: 1 } }) instanceof type.errors).toBe(true)
  })

  it('backupCreatedResponseSchema carries warnings optionally', () => {
    const file = { name: 'backup-x.zip', sizeBytes: 1, createdAt: 1, encrypted: false }
    expect(backupCreatedResponseSchema({ file, files: [file] }) instanceof type.errors).toBe(false)
    expect(backupCreatedResponseSchema({ file, files: [file], warnings: ['"/srv" was captured but holds no files'] }) instanceof type.errors).toBe(false)
    expect(backupCreatedResponseSchema({ file, files: [file], warnings: 'one' }) instanceof type.errors).toBe(true)
  })

  it('telegramChatsSchema matches what the provider returns', () => {
    // `id` is `number | string`: Telegram reports a numeric id for a group and a string for a channel.
    expect(telegramChatsSchema({ chats: [{ id: 12, title: 'ops' }, { id: '@chan', title: 'chan' }] }) instanceof type.errors).toBe(false)
    expect(telegramChatsSchema({ chats: [] }) instanceof type.errors).toBe(false)
    expect(telegramChatsSchema({ chats: [{ id: 1 }] }) instanceof type.errors).toBe(true)
    expect(telegramChatsSchema({}) instanceof type.errors).toBe(true)
    expect(telegramChatsSchema({ chats: [], note: 'newer panel' }) instanceof type.errors).toBe(false)
  })
})

/** The English is required (an older UI reads only that); the catalog keys are optional. */
describe('panel-supplied display text', () => {
  const entry = {
    id: 'global:settings',
    label: 'Global settings',
    kind: 'settings' as const,
    note: null,
    items: [],
  }

  it('accepts a backup entry that carries no key, which is the older panel', () => {
    expect(backupEntrySchema(entry) instanceof type.errors).toBe(false)
  })

  it('carries a label key and its values when the panel knows them', () => {
    const withKeys = { ...entry, labelKey: 'settings.backup.entryGlobalSettings', labelParams: { workspace: 'Default' } }
    expect(backupEntrySchema(withKeys) instanceof type.errors).toBe(false)
  })

  it('keeps the keys optional on a restore item and a skip row', () => {
    const item = {
      id: 'global:settings',
      label: 'Global settings',
      kind: 'settings' as const,
      restorable: true,
      selected: false,
      note: null,
    }
    expect(restoreItemSchema(item) instanceof type.errors).toBe(false)
    expect(restoreItemSchema({ ...item, labelKey: 'settings.backup.entryGlobalSettings', note: 'x', noteKey: 'k' }) instanceof type.errors).toBe(false)
    expect(restoreSkipSchema({ label: 'Global settings' }) instanceof type.errors).toBe(false)
    expect(restoreSkipSchema({ label: 'Global settings', labelKey: 'k', reasonKey: 'r', reasonParams: { a: 'b' } }) instanceof type.errors).toBe(false)
  })

  it('keeps the structured plan lists optional, so an older panel is still readable', () => {
    const old = {
      dryRun: true,
      encrypted: false,
      needsPassword: false,
      applied: ['Global settings'],
      skipped: [],
      items: [],
      restartRequired: false,
      reloaded: false,
    }
    expect(restorePlanSchema(old) instanceof type.errors).toBe(false)
    expect(restorePlanSchema({ ...old, appliedIds: ['global:settings'], skippedItems: [{ label: 'x', reasonKey: 'r' }] }) instanceof type.errors).toBe(false)
  })
})

/** Declared once in `api-scopes.ts`; the store, the request schema and the CLI help must all agree. */
describe('the API scope catalogue', () => {
  it('accepts exactly the scopes the store knows, in the request schema', () => {
    const accepted = ['read', 'logs', 'lifecycle', 'config', 'proxy', 'apps', 'admin']
    for (const scope of accepted) {
      const parsed = apiTokenScopeSchema(scope)
      expect(parsed instanceof type.errors, `${scope} must be accepted`).toBe(false)
    }
    expect([...API_TOKEN_SCOPES].sort()).toEqual([...accepted].sort())
    for (const scope of API_TOKEN_SCOPES) {
      const parsed = apiTokenScopeSchema(scope)
      expect(parsed instanceof type.errors, `${scope} is in the store so the schema must take it`).toBe(false)
    }
    expect(apiTokenScopeSchema('nonsense') instanceof type.errors, 'an unknown scope is refused').toBe(true)
  })

  it('marks exactly the panel-wide scopes as one a workspace limit cannot narrow', () => {
    const byscope = Object.fromEntries(scopeCatalogue().map(entry => [entry.scope, entry.workspaceLimited]))
    expect(byscope).toEqual({ read: true, logs: true, lifecycle: true, config: true, proxy: false, apps: true, admin: false })
    for (const scope of PANEL_WIDE_SCOPES)
      expect(byscope[scope], `${scope} is panel-wide`).toBe(false)
  })

  /** An unmatchable status reports unhealthy forever, and `forceRestartAfterMs` turns that into a restart loop. */
  it('refuses a health status expectation no server can meet', () => {
    // `ok` is declared inside the sibling describes, not at file scope: inline the check.
    const accepts = (input: unknown): boolean => !(healthSchema(input) instanceof type.errors)

    for (const value of [0, 99, 999, -1])
      expect(accepts({ mode: 'http', http: { expectStatus: value } }), `expectStatus ${value}`).toBe(false)
    for (const value of [0, 5000])
      expect(accepts({ mode: 'http', http: { expectStatusBelow: value } }), `below ${value}`).toBe(false)

    for (const value of [200, 204, 404, 599])
      expect(accepts({ mode: 'http', http: { expectStatus: value } }), `expectStatus ${value}`).toBe(true)
    expect(accepts({ mode: 'http', http: { expectStatusBelow: 600 } }), 'any status below 600').toBe(true)
  })
})

describe('the update check', () => {
  it('is off unless chosen, and a patch that omits it says nothing', () => {
    expect(controlSchema.assert({}).updateCheck).toBe(false)
    expect(settingsPatchSchema.assert({ control: {} }).control).toEqual({})
    expect(settingsPatchSchema({ control: { updateCheck: 'yes' } })).toBeInstanceOf(type.errors)
  })
})
