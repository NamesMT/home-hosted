import type { NotificationEvent } from '#src/services/notifications'
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { cleanPanelHarness, makeHarness, portAcceptsOn, resetPanelModules, twoWorkspacePortFixture, waitFor } from '../support/panel-harness'

beforeEach(resetPanelModules)
afterEach(cleanPanelHarness)

describe('panelService', () => {
  it('builds one isolated runtime per registered workspace', async () => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      expect(panel.workspaces().map(runtime => runtime.id)).toEqual(['default', 'staging'])

      const [first, second] = panel.workspaces()
      expect(first!.store.path).not.toBe(second!.store.path)
      expect(first!.secrets.path).not.toBe(second!.secrets.path)
      expect(first!.logsDir).not.toBe(second!.logsDir)
      expect(second!.logsDir.startsWith(second!.store.path)).toBe(false)
      expect(first!.supervisor).not.toBe(second!.supervisor)
      // Cancelled first, then deleted: the order resolveDeleteTarget's guards exercise.
      expect(first!.notifications).not.toBe(second!.notifications)
      for (const runtime of [first!, second!])
        runtime.store.updateNotifications({ destinations: [{ kind: 'webhook', id: 'hook', enabled: true, url: 'https://hooks.example.com/a', useOwnSettings: true, cooldownMs: 60_000 }] })
      const flap: NotificationEvent = { serverId: 'api', label: 'api', reason: 'crash', detail: 'boom' }
      vi.stubGlobal('fetch', async () => new Response('ok'))
      expect(await first!.notifications.dispatch(flap)).toBe(true)
      expect(first!.notifications.shouldNotify(flap), 'the same workspace is cooled down').toBe(false)
      expect(second!.notifications.shouldNotify(flap), 'another workspace must not be').toBe(true)

      expect(panel.workspace('staging')?.label).toBe('Staging')
      expect(panel.workspace('ghost')).toBeUndefined()
    }
    finally {
      vi.unstubAllGlobals()
      await dispose()
    }
  })

  it('resolves the default workspace lazily, and refuses an unknown id', async () => {
    const { panel, registry, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      expect(panel.defaultId()).toBe('default')
      expect(panel.requireWorkspace().id).toBe('default')
      expect(panel.requireWorkspace('staging').id).toBe('staging')
      expect(panel.requireWorkspace('').id).toBe('default')
      expect(() => panel.requireWorkspace('nope')).toThrow(/unknown workspace/)

      registry.remove('default')
      expect(panel.defaultId()).toBe('staging')
    }
    finally {
      await dispose()
    }
  })

  it('creates and renames a workspace through the registry, not beside it', async () => {
    const { panel, registry, dispose } = await makeHarness()

    try {
      const created = panel.create({ id: 'media', label: 'Media' })
      expect(created.id).toBe('media')
      expect(panel.workspace('media')).toBeDefined()
      expect(registry.all().map(entry => entry.id)).toContain('media')
      expect(fs.readFileSync(registry.path, 'utf8')).toContain('"media"')

      const runtime = panel.workspace('media')!
      expect(fs.existsSync(runtime.store.path)).toBe(true)
      expect(runtime.store.servers).toEqual([])

      const renamed = panel.rename('media', 'Media Server')
      expect(renamed.label).toBe('Media Server')
      expect(panel.workspace('media')?.label).toBe('Media Server')
      expect(registry.get('media')?.label).toBe('Media Server')

      expect(() => panel.rename('ghost', 'x')).toThrow(/unknown workspace/)
    }
    finally {
      await dispose()
    }
  })

  it('registers a new workspace only once its directory exists', async () => {
    const { panel, registry, hhDir, dispose } = await makeHarness()

    try {
      const blocker = path.join(hhDir, 'blocked')
      fs.writeFileSync(blocker, 'not a directory')
      expect(() => panel.create({ id: 'blocked', label: 'Blocked' })).toThrow()
      expect(registry.has('blocked')).toBe(false)
      expect(fs.readFileSync(registry.path, 'utf8')).not.toContain('"blocked"')
      expect(panel.workspace('blocked')).toBeUndefined()
      expect(fs.readFileSync(blocker, 'utf8')).toBe('not a directory')

      expect(() => panel.create({ id: 'a'.repeat(300) })).toThrow(/at most 40/)
      expect(() => panel.create({ id: 'nul' })).toThrow(/Windows device name/)
      expect(registry.all().map(entry => entry.id)).toEqual(['default'])
    }
    finally {
      await dispose()
    }
  })

  it('removes a workspace with its directory, and never the last one', async () => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const dir = path.dirname(panel.requireWorkspace('staging').store.path)
      expect(fs.existsSync(dir)).toBe(true)

      await panel.remove('staging')
      expect(panel.workspace('staging')).toBeUndefined()
      expect(panel.workspaces().map(runtime => runtime.id)).toEqual(['default'])
      expect(fs.existsSync(dir)).toBe(false)

      await expect(panel.remove('default')).rejects.toThrow(/only workspace/)
    }
    finally {
      await dispose()
    }
  })

  it('never lets two concurrent removals leave the panel with no workspace', async () => {
    const { panel, registry, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      for (const id of ['default', 'staging']) {
        const runtime = panel.requireWorkspace(id)
        fs.writeFileSync(runtime.store.path, JSON.stringify({ $schema: './servers.config.schema.json', meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [{ id: 'web', command: process.execPath, args: ['-e', 'null'] }] }, null, 2))
        runtime.store.reloadFromDisk()
        vi.spyOn(runtime.supervisor, 'stop').mockImplementation(async () => {
          await new Promise(resolve => setTimeout(resolve, 50))
          return { ok: true }
        })
      }

      const results = await Promise.allSettled([panel.remove('default'), panel.remove('staging')])
      expect(results.map(result => result.status).sort()).toEqual(['fulfilled', 'rejected'])
      expect(panel.workspaces()).toHaveLength(1)
      expect(registry.all()).toHaveLength(1)
      expect(registry.all()[0]!.id).toBe(panel.workspaces()[0]!.id)
    }
    finally {
      await dispose()
    }
  })

  it('takes no new work while a workspace is being removed, and stops its persistent entries', async () => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const runtime = panel.requireWorkspace('staging')
      fs.writeFileSync(runtime.store.path, JSON.stringify({ $schema: './servers.config.schema.json', meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [{ id: 'web', command: process.execPath, args: ['-e', 'null'] }] }, null, 2))
      runtime.store.reloadFromDisk()
      let release!: () => void
      vi.spyOn(runtime.supervisor, 'stop').mockImplementation(async () => {
        await new Promise<void>((resolve) => {
          release = resolve
        })
        return { ok: true }
      })
      const disposeSpy = vi.spyOn(runtime.supervisor, 'dispose')

      const removal = panel.remove('staging')
      await waitFor(() => release !== undefined)
      expect(() => panel.requireWorkspace('staging')).toThrow(/being removed/)
      release()
      await removal

      expect(disposeSpy).toHaveBeenCalledWith({ withPersistent: true })
    }
    finally {
      await dispose()
    }
  })

  it('leaves the workspace intact when the registry refuses the removal', async () => {
    const { panel, registry, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const runtime = panel.requireWorkspace('staging')
      const dir = path.dirname(runtime.store.path)
      const removeSpy = vi.spyOn(registry, 'remove').mockImplementation(() => {
        throw new Error('disk full')
      })

      await expect(panel.remove('staging')).rejects.toThrow(/disk full/)
      expect(panel.workspace('staging')).toBe(runtime)
      expect(fs.existsSync(dir)).toBe(true)
      expect(runtime.watches.length).toBeGreaterThan(0)
      fs.writeFileSync(runtime.store.path, JSON.stringify({ $schema: './servers.config.schema.json', meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [{ id: 'after', command: process.execPath, args: ['-e', 'null'] }] }, null, 2))
      await waitFor(() => runtime.store.servers.some(server => server.id === 'after'))

      removeSpy.mockRestore()
      await panel.remove('staging')
      expect(panel.workspace('staging')).toBeUndefined()
    }
    finally {
      await dispose()
    }
  })

  it('refuses to remove a workspace whose process survived the stop', async () => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const runtime = panel.requireWorkspace('staging')
      const dir = path.dirname(runtime.store.path)
      expect(fs.existsSync(dir)).toBe(true)

      const stuck = { id: 'stuck', command: process.execPath, args: ['-e', 'null'] }
      fs.writeFileSync(runtime.store.path, JSON.stringify({ $schema: './servers.config.schema.json', meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [stuck] }, null, 2))
      runtime.store.reloadFromDisk()
      expect(runtime.store.servers, 'the workspace must have a server to stop').toHaveLength(1)

      vi.spyOn(runtime.supervisor, 'stop').mockResolvedValue({ ok: false, error: 'pid 4242 survived the stop' })

      await expect(panel.remove('staging')).rejects.toThrow(/survived the stop/)
      expect(panel.workspace('staging')).toBeDefined()
      expect(fs.existsSync(dir), 'the state file that finds the process must survive').toBe(true)
    }
    finally {
      await dispose()
    }
  })

  it.each([
    ['a stop that threw', () => Promise.reject(new Error('docker hung'))],
    ['a stack whose containers stayed up', () => Promise.resolve({ ok: false, error: 'the stack "stuck" is still running: container stuck-db-1', reason: 'lingering-stack' as const })],
  ])('refuses to remove a workspace after %s', async (_label, stop) => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const runtime = panel.requireWorkspace('staging')
      const dir = path.dirname(runtime.store.path)
      fs.writeFileSync(runtime.store.path, JSON.stringify({ $schema: './servers.config.schema.json', meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [{ id: 'stuck', command: process.execPath, args: ['-e', 'null'] }] }, null, 2))
      runtime.store.reloadFromDisk()
      vi.spyOn(runtime.supervisor, 'stop').mockImplementation(stop)

      await expect(panel.remove('staging')).rejects.toThrow(/stuck did not stop/)
      expect(panel.workspace('staging')).toBeDefined()
      expect(fs.existsSync(dir), 'the state that finds what still runs must survive').toBe(true)
    }
    finally {
      await dispose()
    }
  })

  it('never runs two panel ticks at once', async () => {
    // The guard is in the interval callback, so drive that callback rather than waiting four seconds
    // for the real one: only `setInterval` is intercepted, so the tick's own work still runs on real async.
    const realSetInterval = setInterval
    let armed: (() => void) | null = null
    vi.stubGlobal('setInterval', (fn: () => void, ms?: number) => {
      if (ms === 1000)
        armed = fn
      return realSetInterval(fn, ms)
    })
    const { panel, dispose } = await makeHarness()
    try {
      expect(armed, 'the panel must arm one tick interval').not.toBeNull()

      let running = 0
      let most = 0
      // A slow tick: the callback fires again while this one is still pending, which the guard drops.
      vi.spyOn(panel as unknown as { tick: () => Promise<void> }, 'tick').mockImplementation(() => {
        running += 1
        most = Math.max(most, running)
        return new Promise<void>(resolve => setTimeout(resolve, 250)).then(() => {
          running -= 1
        })
      })

      armed!()
      armed!()
      armed!()
      await new Promise(resolve => setTimeout(resolve, 400))

      expect(most, 'a second tick must wait for the first').toBe(1)
    }
    finally {
      await dispose()
      vi.unstubAllGlobals()
    }
  })

  it('resolves a server by its (workspace, server) pair, never by id alone', async () => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
      servers: [{ id: 'shared', command: process.execPath, args: ['-e', 'null'] }],
    })

    try {
      const found = panel.findServer('default', 'shared')
      expect(found?.config.id).toBe('shared')
      expect(found?.workspace.id).toBe('default')

      expect(panel.findServer('staging', 'shared')).toBeNull()
      expect(panel.findServer('ghost', 'shared')).toBeNull()
      expect(panel.findServer('default', 'ghost')).toBeNull()
    }
    finally {
      await dispose()
    }
  })

  it('never frees a port held by another workspace', async () => {
    const { owner, borrower, ownerPid, port, dispose } = await twoWorkspacePortFixture({ policy: 'block' })

    try {
      const freed = await borrower.freePort('borrower')
      expect(freed.ok, 'freeing a sibling workspace\'s port is a refusal, not a success').toBe(false)
      expect(freed.terminated).toEqual([])
      expect(freed.error).toContain('which this panel supervises')
      expect(freed.error).toContain('default/owner')

      const ownerView = owner.views().find(view => view.id === 'owner')!
      expect(ownerView.status).toBe('running')
      expect(ownerView.pid).toBe(ownerPid)
      expect(await portAcceptsOn(port), 'the sibling must still be serving its port').toBe(true)
    }
    finally {
      await dispose()
    }
  })

  it('never adopts another workspace\'s process, even under `follow`', async () => {
    const { owner, borrower, ownerPid, dispose } = await twoWorkspacePortFixture({ policy: 'follow' })

    try {
      const started = await borrower.start('borrower')
      expect(started.ok, 'a sibling workspace\'s process must not be adopted as this entry').toBe(false)
      expect(borrower.views().find(view => view.id === 'borrower')!.pid).toBeNull()
      expect(owner.views().find(view => view.id === 'owner')!.pid).toBe(ownerPid)
    }
    finally {
      await dispose()
    }
  })

  it('lists every workspace DDNS account, with the credentials that belong to it', async () => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const defaults = panel.requireWorkspace('default')
      const staging = panel.requireWorkspace('staging')

      defaults.store.updateDdns({
        accounts: [{ id: 'cf', provider: 'cloudflare', label: 'Cloudflare' }],
        domains: [{ host: 'home.example.co.uk', account: 'cf', types: ['A' as const], proxied: false, enabled: true }, { host: 'www.example.co.uk', account: 'cf', types: ['A' as const], proxied: false, enabled: true }, { host: 'x.pinned.dev', account: 'cf', zone: 'x.pinned.dev', types: ['A' as const], proxied: false, enabled: true }],
      })
      staging.store.updateDdns({ accounts: [{ id: 'noip', provider: 'noip', label: 'No-IP' }] })

      const accounts = panel.listDnsAccounts()
      expect(accounts).toEqual([
        { workspace: 'default', account: 'cf', provider: 'cloudflare', label: 'Cloudflare', writesTxt: true, hasCredentials: false, zones: ['example.co.uk', 'x.pinned.dev'] },
        { workspace: 'staging', account: 'noip', provider: 'noip', label: 'No-IP', writesTxt: false, hasCredentials: false, zones: [] },
      ])

      defaults.secrets.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'secret-token' })
      expect(panel.listDnsAccounts()[0]!.hasCredentials).toBe(true)
      expect(panel.findDnsAccount('default', 'cf')?.credentials).toEqual({ apiToken: 'secret-token' })
      expect(panel.findDnsAccount('staging', 'cf')).toBeNull()
      expect(panel.findDnsAccount('ghost', 'cf')).toBeNull()
      expect(panel.findDnsAccount('default', 'ghost')).toBeNull()
    }
    finally {
      await dispose()
    }
  })

  it('scopes server views to one workspace, or flattens them all', async () => {
    const { panel, dispose } = await makeHarness()

    try {
      expect(panel.serverViews()).toEqual([])
      expect(panel.serverViews('default')).toEqual([])
      expect(panel.serverViews('ghost')).toEqual([])
    }
    finally {
      await dispose()
    }
  })

  it('frames the whole panel in one state object', async () => {
    const { panel, hhDir, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const state = panel.getState()
      expect(state.control.port).toBe(3999)
      expect(state.workspaces.map(workspace => workspace.id)).toEqual(['default', 'staging'])
      expect(state.dataRoot).toBe(path.join(hhDir, '..').replace(/\/$/, ''))
      expect(state.settingsPath, 'the file lives under .hh, not beside it').toBe(path.join(hhDir, 'settings.json'))
      expect(state.projectDir.length).toBeGreaterThan(0)
      expect(typeof state.version).toBe('string')

      expect(state.proxy).toBeUndefined()
    }
    finally {
      await dispose()
    }
  })

  it('carries the proxy in the frame when the panel has one', async () => {
    const { panel, dispose } = await makeHarness({ withProxy: true })

    try {
      const state = panel.getState()
      expect(state.proxy).toBeDefined()
      expect(state.proxy?.status.state).toBe('off')
      expect(state.proxy?.engine.installed).toBe(false)
      expect(state.proxy?.routes).toEqual([])
    }
    finally {
      await dispose()
    }
  })

  it('reports the sources a backup is built from', async () => {
    const { panel, hhDir, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
      servers: [{ id: 'web', command: process.execPath, args: ['-e', 'null'] }],
    })

    try {
      const sources = panel.backupSources()
      expect(sources.globalSecretsPath).toContain('.control-secrets.json')
      expect(sources.globalSettingsPath).toContain('settings.json')
      expect(sources.tlsDir).toContain('.tls')
      expect(sources.includePaths).toEqual(panel.settings.backups.includePaths)

      expect(sources.workspaces.map(workspace => workspace.id)).toEqual(['default', 'staging'])
      const first = sources.workspaces[0]!
      expect(first.serversPath).toBe(panel.requireWorkspace('default').store.path)
      expect(first.settingsPath).toBe(panel.requireWorkspace('default').store.settingsPath)
      expect(first.secretsPath).toBe(panel.requireWorkspace('default').secrets.path)
      expect(first.servers.map(server => server.id)).toEqual(['web'])
      expect(sources.workspaces[1]!.servers).toEqual([])

      expect(fs.existsSync(sources.globalSecretsPath)).toBe(false)
      expect(path.dirname(sources.globalSettingsPath)).toBe(hhDir)
    }
    finally {
      await dispose()
    }
  })

  it('publishes one frame per turn, and only when something actually changed', async () => {
    const { panel, frames, dispose } = await makeHarness()

    try {
      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      const first = frames.length

      panel.notifyStateChange()
      panel.notifyStateChange()
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(frames.length).toBeLessThanOrEqual(first + 1)

      const settled = frames.length
      panel.notifyStateChange()
      await new Promise(resolve => setTimeout(resolve, 150))
      expect(frames.length).toBe(settled)
    }
    finally {
      await dispose()
    }
  })

  /** The sample's own frame is published first, so only the switch can move the signature. */
  it('carries a switch of host sampling into a published frame', async () => {
    const { panel, settings, frames, dispose } = await makeHarness()
    const hostMonitor = (panel as unknown as {
      options: { hostMonitor: { tick: (now?: number) => Promise<void> } }
    }).options.hostMonitor
    const realTick = hostMonitor.tick.bind(hostMonitor)
    /** The panel's timer ticks HostMonitor on the real clock, so only the ticks allowed below get through. */
    let allowed = false
    hostMonitor.tick = async (now?: number) => {
      if (allowed)
        await realTick(now)
    }

    try {
      // Past the 15 s default interval, or the tick skips and there is no sample to go stale.
      allowed = true
      await realTick(20_000)
      allowed = false
      panel.notifyStateChange()
      await waitFor(() => frames.some(frame => frame.host.sampledAt !== null))
      const sampled = frames.at(-1)!
      const sampledAt = sampled.host.sampledAt
      expect(sampled.host.enabled, 'the sample itself should report sampling on').toBe(true)

      settings.updateHost({ enabled: false })
      allowed = true
      await realTick(20_000)
      allowed = false
      expect(panel.getState().host.enabled, 'the monitor did not record the switch').toBe(false)

      const before = frames.length
      panel.notifyStateChange()
      await waitFor(() => frames.length > before)

      const last = frames.at(-1)!
      expect(last.host.enabled, 'a switched-off sampler was published as sampling').toBe(false)
      expect(last.host.sampledAt).toBe(sampledAt)
    }
    finally {
      await dispose()
    }
  })

  /** Asserts on frame contents, not count: the host sample is in the signature too and moves the count. */
  it('carries the served UI change into a published frame', async () => {
    const { panel, frames, dispose } = await makeHarness()

    try {
      const patched = panel as unknown as { options: { ui: { status: () => unknown } } }
      let custom = false
      patched.options.ui.status = () => (custom
        ? { custom: true, dir: '/tmp/custom-ui', meta: { name: 'mine', version: '1.0.0' } }
        : { custom: false, dir: '/tmp/stock-ui', meta: null })

      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      expect(frames.at(-1)?.ui).toMatchObject({ custom: false })

      // Freeze what the signature already tracks, so only `ui` can make this frame new.
      const host = (patched as unknown as { options: { hostMonitor: { current: unknown, tick: () => Promise<void> } } }).options.hostMonitor
      const fixed = { ...(host.current as object) }
      host.tick = async () => { host.current = fixed }

      const before = frames.length
      custom = true
      panel.notifyStateChange()
      await new Promise(resolve => setTimeout(resolve, 200))

      expect(frames.length, 'a UI change published no frame').toBeGreaterThan(before)
      expect(frames.at(-1)?.ui).toMatchObject({ custom: true, meta: { name: 'mine' } })
    }
    finally {
      await dispose()
    }
  })
})
