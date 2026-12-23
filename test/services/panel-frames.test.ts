import type { WorkspaceView } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { appStateSchema } from '#src/shared/contracts'
import { cleanPanelHarness, makeHarness, resetPanelModules, runningServer, waitFor } from '../support/panel-harness'
import { stubRegistry } from '../support/stub-registry'

const repo = path.resolve(import.meta.dirname, '..', '..')

beforeEach(resetPanelModules)
afterEach(cleanPanelHarness)

describe('panelService', () => {
  it('skips queued snapshots for log-only viewers and resumes after a dashboard connects', async () => {
    const { panel, hub, stopFrames, dispose } = await makeHarness()
    try {
      const state = vi.spyOn(panel, 'getState')
      panel.notifyStateChange()
      stopFrames()
      hub.subscribe('default/web', vi.fn())
      await new Promise(resolve => setImmediate(resolve))
      panel.notifyStateChange()
      await new Promise(resolve => setImmediate(resolve))
      expect(state).not.toHaveBeenCalled()
      const listener = vi.fn()
      hub.subscribe(null, listener)
      panel.notifyStateChange()
      await new Promise(resolve => setImmediate(resolve))
      expect(listener).toHaveBeenCalledWith(expect.objectContaining({ type: 'state' }), expect.any(Number))
    }
    finally {
      await dispose()
    }
  })

  it('publishes a frame when only a destination policy value changes', async () => {
    const { panel, frames, dispose } = await makeHarness()

    try {
      const runtime = panel.requireWorkspace('default')
      runtime.store.updateNotifications({ destinations: [{ kind: 'webhook', id: 'hook', url: 'https://ntfy.sh/a', useOwnSettings: true }] })

      const patched = panel as unknown as { options: { hostMonitor: { current: unknown, tick: () => Promise<void> } } }
      const host = patched.options.hostMonitor
      const fixed = { ...(host.current as object) }
      host.tick = async () => { host.current = fixed }

      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      const before = frames.length

      runtime.store.updateNotifications({ destinations: [{ kind: 'webhook', id: 'hook', url: 'https://ntfy.sh/a', useOwnSettings: true, onCrash: false }] })
      panel.notifyStateChange()
      await waitFor(() => frames.length > before)

      expect(frames.length, 'a policy-only edit published no frame').toBeGreaterThan(before)
      expect(frames.at(-1)?.workspaces[0]?.notifications.destinations?.[0]).toMatchObject({ id: 'hook', onCrash: false })
    }
    finally {
      await dispose()
    }
  })

  /** Not pinned: the frame-rate cap, which drops some frames by design. */
  it('publishes a frame when an orphan appears or goes', async () => {
    const { panel, frames, dispose } = await makeHarness()

    try {
      const runtime = panel.requireWorkspace('default')
      const patched = panel as unknown as { options: { hostMonitor: { current: unknown, tick: () => Promise<void> } } }
      const host = patched.options.hostMonitor
      const fixed = { ...(host.current as object) }
      host.tick = async () => { host.current = fixed }
      let orphans: Array<{ serverId: string, pid: number, startedAt: number | null }> = []
      ;(runtime.supervisor as unknown as { orphans: () => unknown }).orphans = () => orphans

      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      await new Promise(resolve => setTimeout(resolve, 150))

      const before = frames.length
      orphans = [{ serverId: 'gone', pid: 4242, startedAt: 1 }]
      panel.notifyStateChange()
      await waitFor(() => frames.length > before)
      expect(frames.length, 'a new orphan published no frame').toBeGreaterThan(before)
      expect(frames.at(-1)?.workspaces[0]?.orphans).toEqual(orphans)

      const after = frames.length
      orphans = []
      panel.notifyStateChange()
      await waitFor(() => frames.length > after)
      expect(frames.length, 'a cleared orphan published no frame').toBeGreaterThan(after)
      expect(frames.at(-1)?.workspaces[0]?.orphans).toEqual([])
    }
    finally {
      await dispose()
    }
  })

  it('publishes a frame when a credential changes, so every tab sees it', async () => {
    const { panel, frames, secrets, dispose } = await makeHarness()

    try {
      const patched = panel as unknown as { options: { hostMonitor: { current: unknown, tick: () => Promise<void> } } }
      const host = patched.options.hostMonitor
      const fixed = { ...(host.current as object) }
      host.tick = async () => { host.current = fixed }

      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      await new Promise(resolve => setTimeout(resolve, 150))

      const before = frames.length
      secrets.createAccount({ id: 'script', scopes: ['read'] })
      panel.notifyStateChange()
      await waitFor(() => frames.length > before)
      expect(frames.length, 'a new account published no frame').toBeGreaterThan(before)
      expect(frames.at(-1)?.control.auth.apiTokenSet).toBe(true)
    }
    finally {
      await dispose()
    }
  })

  it('sees a hand edit through its own watchers, without a restart', async () => {
    const { panel, frames, dispose } = await makeHarness()

    try {
      const runtime = panel.requireWorkspace('default')
      fs.writeFileSync(runtime.store.path, JSON.stringify({
        $schema: './servers.config.schema.json',
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ id: 'added', command: process.execPath, args: ['-e', 'null'] }],
      }, null, 2))

      await waitFor(() => runtime.store.servers.some(server => server.id === 'added'))
      await waitFor(() => frames.some(frame => frame.workspaces.some(workspace => workspace.serverCount === 1)))
    }
    finally {
      await dispose()
    }
  })

  it('keeps running what it has when a hand edit is unreadable', async () => {
    const { panel, dispose } = await makeHarness({
      servers: [{ id: 'web', command: process.execPath, args: ['-e', 'null'] }],
    })

    try {
      const runtime = panel.requireWorkspace('default')
      expect(runtime.store.servers.map(server => server.id)).toEqual(['web'])

      fs.writeFileSync(runtime.store.path, '{ this is not json')

      await waitFor(() => runtime.store.configError !== null)
      expect(runtime.store.servers.map(server => server.id)).toEqual(['web'])
      expect(panel.getState().workspaces[0]!.configError).not.toBeNull()

      // Not before startServer: start() still records the orphaned pid.
      fs.writeFileSync(runtime.store.path, JSON.stringify({
        $schema: './servers.config.schema.json',
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ id: 'web', command: process.execPath, args: ['-e', 'null'] }],
      }, null, 2))
      await waitFor(() => runtime.store.configError === null)
    }
    finally {
      await dispose()
    }
  })

  it('sees a hand edit of the global settings, and the next save keeps it', async () => {
    const { settings, frames, dispose } = await makeHarness()

    try {
      const onDisk = JSON.parse(fs.readFileSync(settings.path, 'utf8')) as Record<string, any>
      onDisk.host = { ...onDisk.host, tempCommand: 'cat /tmp/temp' }
      onDisk.control = { ...onDisk.control, label: 'edited by hand' }
      fs.writeFileSync(settings.path, JSON.stringify(onDisk, null, 2))

      await waitFor(() => settings.host.tempCommand === 'cat /tmp/temp')
      await waitFor(() => frames.some(frame => frame.control.label === 'edited by hand'))

      settings.updateBackups({ keep: 2 })
      const after = JSON.parse(fs.readFileSync(settings.path, 'utf8')) as Record<string, any>
      expect(after.host.tempCommand).toBe('cat /tmp/temp')
    }
    finally {
      await dispose()
    }
  })

  it('keeps the running global settings when a hand edit is unreadable', async () => {
    const { settings, dispose } = await makeHarness()

    try {
      settings.updateControl({ label: 'running' })
      fs.writeFileSync(settings.path, '{ not json')

      await waitFor(() => settings.configError !== null)
      expect(settings.configError).toContain('cannot parse')
      expect(settings.control.label).toBe('running')

      const onDisk = { control: { label: 'fixed' }, meta: { writtenBy: 'test', schema: CONFIG_SCHEMA } }
      fs.writeFileSync(settings.path, JSON.stringify(onDisk, null, 2))
      await waitFor(() => settings.configError === null && settings.control.label === 'fixed')
    }
    finally {
      await dispose()
    }
  })

  it('tells every client the global settings are broken, and when they are fixed', async () => {
    const { settings, frames, dispose } = await makeHarness()

    try {
      fs.writeFileSync(settings.path, '{ not json')
      await waitFor(() => frames.at(-1)?.settingsError ? true : undefined)
      expect(frames.at(-1)?.settingsError).toMatchObject({ path: settings.path })
      expect(frames.at(-1)?.settingsError?.message).toContain('cannot parse')

      const onDisk = { control: { label: 'fixed' }, meta: { writtenBy: 'test', schema: CONFIG_SCHEMA } }
      fs.writeFileSync(settings.path, JSON.stringify(onDisk, null, 2))
      await waitFor(() => frames.at(-1)?.settingsError === null ? true : undefined)
    }
    finally {
      await dispose()
    }
  })

  it('carries the update check only while it is on, and asks nothing before', async () => {
    const registry = await stubRegistry()
    const { panel, settings, frames, dispose } = await makeHarness({ registryUrl: registry.url })
    try {
      // Longer than one tick, so an off check that asked anyway is caught.
      await new Promise(resolve => setTimeout(resolve, 1500))
      expect(registry.requests).toEqual([])
      expect(panel.getState()).not.toHaveProperty('update')
      expect(panel.getState().control.updateCheck).toBe(false)

      settings.updateControl({ updateCheck: true })
      const state = await waitFor(() => frames.find(frame => frame.update?.available === true))
      expect(appStateSchema(state) instanceof type.errors).toBe(false)
      expect(state.update?.latest).toBe('0.25.0')
      expect(registry.requests).toHaveLength(1)

      settings.updateControl({ updateCheck: false })
      expect(panel.getState()).not.toHaveProperty('update')
    }
    finally {
      await dispose()
      await registry.close()
    }
  })

  it('refuses a hand edit that would serve the panel through the proxy with no password', async () => {
    const { settings, dispose } = await makeHarness()

    try {
      const onDisk = JSON.parse(fs.readFileSync(settings.path, 'utf8')) as Record<string, any>
      onDisk.proxy = { ...onDisk.proxy, enabled: true, routes: [{ id: 'panel', host: 'panel.example.com', target: 'panel' }] }
      fs.writeFileSync(settings.path, JSON.stringify(onDisk, null, 2))

      await waitFor(() => settings.configError !== null)
      expect(settings.configError).toContain('not applied')
      expect(settings.proxy.enabled).toBe(false)
    }
    finally {
      await dispose()
    }
  })

  it('stops the engine when a hand edit switches the proxy off', async () => {
    const { panel, settings, dispose } = await makeHarness({ withProxy: true })

    try {
      settings.updateProxy({ enabled: true })
      const proxy = (panel as unknown as { options: { proxy: () => import('#src/services/proxy').ProxyService } }).options.proxy()
      const stopped = vi.spyOn(proxy, 'stopIfDisabled').mockResolvedValue(true)
      const onDisk = JSON.parse(fs.readFileSync(settings.path, 'utf8')) as Record<string, any>
      onDisk.proxy = { ...onDisk.proxy, enabled: false }
      fs.writeFileSync(settings.path, JSON.stringify(onDisk, null, 2))

      await waitFor(() => stopped.mock.calls.length > 0 ? true : undefined)
      expect(settings.proxy.enabled).toBe(false)
    }
    finally {
      await dispose()
    }
  })

  it('reloads every workspace, e.g. after a restore', async () => {
    const { panel, settings, dispose } = await makeHarness({
      servers: [{ id: 'web', command: process.execPath, args: ['-e', 'null'] }],
    })

    try {
      const runtime = panel.requireWorkspace('default')
      const raw = JSON.parse(fs.readFileSync(runtime.store.path, 'utf8')) as { servers: unknown[] }
      raw.servers = [{ id: 'restored', command: process.execPath, args: ['-e', 'null'] }]
      fs.writeFileSync(runtime.store.path, JSON.stringify(raw, null, 2))

      panel.reloadAll()
      expect(runtime.store.servers.map(server => server.id)).toEqual(['restored'])

      const onDisk = JSON.parse(fs.readFileSync(settings.path, 'utf8')) as { control?: { label?: string } }
      onDisk.control = { ...onDisk.control, label: 'restored-panel' }
      fs.writeFileSync(settings.path, JSON.stringify(onDisk, null, 2))

      panel.reloadAll()
      expect(settings.control.label, 'reloadAll must re-read the global settings file').toBe('restored-panel')
    }
    finally {
      await dispose()
    }
  })

  it('refuses restored settings that would serve the panel through the proxy with no password', async () => {
    const { panel, settings, dispose } = await makeHarness()

    try {
      const onDisk = JSON.parse(fs.readFileSync(settings.path, 'utf8')) as Record<string, any>
      onDisk.proxy = { ...onDisk.proxy, enabled: true, routes: [{ id: 'panel', host: 'panel.example.com', target: 'panel' }] }
      fs.writeFileSync(settings.path, JSON.stringify(onDisk, null, 2))

      panel.reloadAll()
      expect(settings.configError).toContain('not applied')
      expect(settings.proxy.enabled).toBe(false)
    }
    finally {
      await dispose()
    }
  })

  it('starts an added autostart entry only when autostart is on', async () => {
    const { panel, dispose } = await makeHarness({ autostart: true })

    try {
      const runtime = panel.requireWorkspace('default')
      const before = panel.serverViews().length
      expect(before).toBe(0)

      fs.writeFileSync(runtime.store.path, JSON.stringify({
        $schema: './servers.config.schema.json',
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ ...runningServer, id: 'auto', autostart: true, enabled: true }],
      }, null, 2))

      const started = await waitFor(() => {
        const view = panel.serverViews()[0]
        return view !== undefined && view.status !== 'stopped' ? view : undefined
      }, 20000)
      expect(started.id).toBe('auto')
      expect(started.config.autostart).toBe(true)
    }
    finally {
      await dispose()
    }
  })

  it('prunes the rotations a hand-lowered `keep` no longer covers', async () => {
    const { panel, dispose } = await makeHarness()

    try {
      const runtime = panel.requireWorkspace('default')
      const logsDir = runtime.logsDir
      fs.mkdirSync(logsDir, { recursive: true })
      for (let index = 1; index <= 5; index++)
        fs.writeFileSync(path.join(logsDir, `web.log.${index}`), '{}\n')
      fs.writeFileSync(path.join(logsDir, 'web.log'), '{}\n')

      fs.writeFileSync(runtime.store.settingsPath, JSON.stringify({
        $schema: './settings.schema.json',
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        logs: { persist: true, maxBytes: 10000, keep: 2 },
      }, null, 2))

      panel.reloadAll()

      const left = fs.readdirSync(logsDir).filter(name => name.startsWith('web.log.')).sort()
      expect(left, `rotations left after a hand edit: ${left.join(', ')}`).toEqual(['web.log.1', 'web.log.2'])
    }
    finally {
      await dispose()
    }
  })

  it('starts an autostart entry that a restore revealed, without waiting for a restart', async () => {
    const { panel, dispose } = await makeHarness({ autostart: true })

    try {
      const runtime = panel.requireWorkspace('default')
      expect(runtime.store.servers).toHaveLength(0)

      fs.writeFileSync(runtime.store.path, JSON.stringify({
        $schema: './servers.config.schema.json',
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ ...runningServer, id: 'restored', autostart: true, enabled: true }],
      }, null, 2))
      panel.reloadAll()

      const started = await waitFor(() => {
        const view = panel.serverViews()[0]
        return view !== undefined && view.status !== 'stopped' ? view : undefined
      }, 20000)
      expect(started.id).toBe('restored')
    }
    finally {
      await dispose()
    }
  })

  it('starts the autostart entries of a workspace a restore created', async () => {
    const { panel, hhDir, dispose } = await makeHarness({ autostart: true })

    try {
      const staging = path.join(hhDir, 'staging')
      fs.mkdirSync(staging, { recursive: true })
      fs.writeFileSync(path.join(staging, 'servers.config.json'), JSON.stringify({
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ ...runningServer, id: 'restored', autostart: true, enabled: true }],
      }, null, 2))

      panel.ensureWorkspace({ id: 'staging', label: 'Staging' })

      const started = await waitFor(() => {
        const view = panel.requireWorkspace('staging').supervisor.views()[0]
        return view !== undefined && view.status !== 'stopped' ? view : undefined
      }, 20000)
      expect(started.id).toBe('restored')
    }
    finally {
      await dispose()
    }
  })

  it('starts nothing on its own when autostart is off', async () => {
    const { panel, dispose } = await makeHarness({ autostart: false })

    try {
      const runtime = panel.requireWorkspace('default')
      fs.writeFileSync(runtime.store.path, JSON.stringify({
        $schema: './servers.config.schema.json',
        meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
        servers: [{ ...runningServer, id: 'auto', autostart: true, enabled: true }],
      }, null, 2))

      await waitFor(() => runtime.store.servers.some(server => server.id === 'auto'))
      // The claim is "nothing starts them": give the panel's own timer a tick to prove it never does.
      await new Promise(resolve => setTimeout(resolve, 1200))
      expect(panel.serverViews().every(view => view.status === 'stopped')).toBe(true)
    }
    finally {
      await dispose()
    }
  })

  it('gives every workspace its own servers file under the state root', async () => {
    const { panel, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      const { workspaceServersPath } = await import('#src/helpers/paths')
      for (const id of ['default', 'staging'])
        expect(panel.requireWorkspace(id).store.path).toBe(workspaceServersPath(id))
      expect(panel.requireWorkspace('default').store.path).not.toBe(panel.requireWorkspace('staging').store.path)
    }
    finally {
      await dispose()
    }
  })

  it('tears down what it started, and stops publishing', async () => {
    const { panel, frames, dispose } = await makeHarness({
      workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
    })

    try {
      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      const settled = frames.length

      await panel.dispose()

      panel.notifyStateChange()
      // A disposed panel publishes nothing; waiting for a change that must not happen is the point.
      await new Promise(resolve => setTimeout(resolve, 300))
      expect(frames.length).toBe(settled)
    }
    finally {
      await dispose()
    }
  })

  it('drives host sampling from its own tick, without throwing out of the interval', async () => {
    const { panel, settings, dispose } = await makeHarness({ withProxy: true })

    try {
      expect(panel.getState().host.sampledAt).toBeNull()

      settings.updateHost({ enabled: true, intervalMs: 5000 })
      const sampled = await waitFor(() => panel.getState().host.sampledAt ?? undefined, 20000)
      expect(typeof sampled).toBe('number')

      const state = panel.getState()
      expect(state.workspaces).toHaveLength(1)
      expect(state.proxy).toBeDefined()
    }
    finally {
      await dispose()
    }
  })
})

describe('the state frame a UI actually reads', () => {
  it('keeps a workspace view whole across a create', async () => {
    const { panel, frames, dispose } = await makeHarness()

    try {
      panel.create({ id: 'media', label: 'Media' })
      const frame = await waitFor(() => frames.find(entry => entry.workspaces.some(workspace => workspace.id === 'media')))
      const view = frame.workspaces.find(workspace => workspace.id === 'media') as WorkspaceView

      expect(view.label).toBe('Media')
      expect(view.serverCount).toBe(0)
      expect(view.runningCount).toBe(0)
      expect(view.configError).toBeNull()
      // Not called in production: unlinking .hh/ui while the panel serves from it races in-flight requests.
      expect(view.notifications.defaults?.onCrash).toBe(true)
      expect(view.notifications.destinations).toEqual([])
      expect(view.logsDir).toContain('media')
    }
    finally {
      await dispose()
    }
  })

  it('publishes a frame when the settings file is edited by hand', async () => {
    const { panel, frames, dispose } = await makeHarness()

    try {
      const settings = panel.settings
      const path_ = settings.path
      const patched = panel as unknown as { options: { hostMonitor: { current: unknown, tick: () => Promise<void> } } }
      const host = patched.options.hostMonitor
      const fixed = { ...(host.current as object) }
      host.tick = async () => { host.current = fixed }

      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      const before = frames.length

      // The extra key proves the item came from the stub's version, not a second, matching store.
      const onDisk = JSON.parse(fs.readFileSync(path_, 'utf8')) as Record<string, unknown>
      onDisk.backups = { ...(onDisk.backups as Record<string, unknown> ?? {}), keep: 9 }
      fs.writeFileSync(path_, JSON.stringify(onDisk, null, 2))

      await waitFor(() => frames.length > before, 8000)
      expect(frames.at(-1)?.backups.keep, 'a hand edit to settings.json published no frame').toBe(9)
    }
    finally {
      await dispose()
    }
  })

  it('publishes a frame when a certificate is stored while the engine is off', async () => {
    const { panel, frames, proxy, dispose } = await makeHarness({ withProxy: true })

    try {
      expect(proxy, 'the harness must build a proxy for this case').not.toBeNull()

      const patched = panel as unknown as { options: { hostMonitor: { current: unknown, tick: () => Promise<void> } } }
      const host = patched.options.hostMonitor
      const fixed = { ...(host.current as object) }
      host.tick = async () => { host.current = fixed }

      panel.notifyStateChange()
      await waitFor(() => frames.length > 0)
      const before = frames.length

      const pair = await selfSignedPair()
      const saved = proxy!.saveCertificate('probe', 'probe label', pair.certificate, pair.key)
      expect(saved.ok, `the certificate was refused: ${saved.error ?? '?'}`).toBe(true)
      panel.notifyStateChange()

      await waitFor(() => frames.length > before, 8000)
      const certificates = frames.at(-1)?.proxy?.config.certificates ?? []
      expect(certificates.map(entry => entry.id), 'a stored certificate published no frame').toContain('probe')
    }
    finally {
      await dispose()
    }
  })

  it('publishes a frame when the same UI is installed twice', async () => {
    const { panel, frames, ui, dispose } = await makeHarness()

    try {
      const zip = path.join(repo, 'uis', 'dist', 'home-hosted-ui-noc-console.zip')
      if (!fs.existsSync(zip))
        return

      const patched = panel as unknown as { options: { hostMonitor: { current: unknown, tick: () => Promise<void> } } }
      const host = patched.options.hostMonitor
      const fixed = { ...(host.current as object) }
      host.tick = async () => { host.current = fixed }

      expect((await ui.install(zip, 'noc-console', 'v1')).ok).toBe(true)
      panel.notifyStateChange()
      const firstMeta = ui.status().meta
      await waitFor(() => frames.length > 0 && frames.at(-1)?.ui.meta?.uploadedAt === firstMeta?.uploadedAt)
      const before = frames.length

      expect((await ui.install(zip, 'noc-console', 'v1')).ok).toBe(true)
      panel.notifyStateChange()
      const secondMeta = ui.status().meta
      // A background frame can arrive during extraction, still describing the previous install.
      expect(secondMeta?.uploadedAt).not.toBe(firstMeta?.uploadedAt)
      await waitFor(() => frames.length > before && frames.at(-1)?.ui.meta?.uploadedAt === secondMeta?.uploadedAt, 8000)

      expect(secondMeta?.name).toBe(firstMeta?.name)
      expect(frames.at(-1)?.ui.meta, 're-installing the same UI published no frame').toMatchObject({ name: secondMeta?.name })
      expect(frames.at(-1)?.ui.meta?.uploadedAt).toBe(secondMeta?.uploadedAt)
    }
    finally {
      await dispose()
    }
  })
})

async function selfSignedPair(): Promise<{ certificate: string, key: string }> {
  const { execFileSync } = await import('node:child_process')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-cert-'))
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '1', '-subj', '/CN=probe.local'], { stdio: 'ignore' })
    return { certificate: fs.readFileSync(path.join(dir, 'c.pem'), 'utf8'), key: fs.readFileSync(path.join(dir, 'k.pem'), 'utf8') }
  }
  finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}
