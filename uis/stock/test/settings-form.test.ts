import type { ControlView } from '@shared/contracts'
import type { GlobalSettingsForm, WorkspaceSettingsForm } from '../src/components/settings/settingsForm'
import { defaultsSchema } from '@shared/contracts'
import { countLeaves, isBlockEdited } from '@shared/patch-diff'
import { type } from 'arktype'
import { describe, expect, it } from 'vitest'
import {
  authBaseline,
  controlPartEdited,
  controlPatch,
  createGlobalForm,
  createWorkspaceForm,
  defaultsPatch,
  globalBlockSnapshot,
  listenerBaseline,
  numberModel,
  rememberControlPart,
  workspaceBlockSnapshot,
} from '../src/components/settings/settingsForm'

function controlView(enabled: boolean): ControlView {
  return {
    label: 'Stock UI',
    port: 3999,
    host: 'local',
    bindHost: '127.0.0.1',
    url: 'http://127.0.0.1:3999',
    protocol: 'http',
    openBrowser: false,
    restartRequired: false,
    auth: {
      enabled,
      passwordSet: true,
      passwordUpdatedAt: 1,
      apiTokenSet: false,
      usingDefaultPassword: false,
      exposed: false,
      blockedReason: null,
      sessionTtlMs: 604_800_000,
      cookieSecure: 'auto',
      trustProxy: false,
      maxLoginAttempts: 5,
      lockoutMs: 60_000,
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
  }
}

/** Fills the form the way `syncFromLive()` does once a frame has arrived. */
function hydrate(form: GlobalSettingsForm, view: ControlView): void {
  Object.assign(form.control, listenerBaseline(view))
  Object.assign(form.auth, authBaseline(view.auth))
}

describe('settings form versus the live config', () => {
  /** `auth.enabled` defaults to `true` in the config but `false` in the form. */
  it('shows the mismatch an un-hydrated form would offer to revert', () => {
    const form = createGlobalForm()
    // The view's label starts from the form's own default so it cannot drift from it.
    const view = controlView(true)
    view.label = form.control.label

    expect(countLeaves(controlPatch(view, form) as Record<string, unknown>)).toBe(1)
    expect(controlPatch(view, form)).toEqual({ auth: { enabled: false } })
  })

  it('has nothing pending once the frame has filled the form', () => {
    const form = createGlobalForm()
    hydrate(form, controlView(true))

    expect(controlPatch(controlView(true), form)).toEqual({})
    expect(form.auth.enabled).toBe(true)
  })

  it('still offers the change when the user actually flips the toggle', () => {
    const form = createGlobalForm()
    hydrate(form, controlView(true))
    form.auth.enabled = false

    expect(controlPatch(controlView(true), form)).toEqual({ auth: { enabled: false } })
  })

  it('keeps a change another client made while this block was being edited', () => {
    const view = controlView(true)
    view.allowedHosts = ['a.example']
    const form = createGlobalForm()
    hydrate(form, view)
    const snapshots = {}
    rememberControlPart(form, snapshots, 'listener')
    rememberControlPart(form, snapshots, 'auth')
    rememberControlPart(form, snapshots, 'tls')

    form.control.label = 'mine'
    const moved = { ...controlView(true), allowedHosts: ['a.example', 'b.example'], port: 4000 }

    expect(controlPatch(moved, form, (snapshots as { control?: unknown }).control)).toEqual({ label: 'mine' })

    form.control.allowedHosts = 'a.example\nc.example'
    expect(controlPatch(moved, form, (snapshots as { control?: unknown }).control)).toEqual({
      label: 'mine',
      allowedHosts: ['a.example', 'c.example', 'b.example'],
    })
  })

  it('reports to the shell whether it may be overwritten', () => {
    const view = controlView(true)
    const form = createGlobalForm()

    // The defaults differ from the config (`auth.enabled`), which must not read as an edit.
    expect(isBlockEdited(undefined, globalBlockSnapshot(form, 'control'))).toBe(false)

    hydrate(form, view)
    const snapshot = globalBlockSnapshot(form, 'control')
    expect(isBlockEdited(snapshot, globalBlockSnapshot(form, 'control'))).toBe(false)

    form.auth.enabled = false
    expect(isBlockEdited(snapshot, globalBlockSnapshot(form, 'control'))).toBe(true)
  })

  /** `/api/settings` lands after the state stream, so each block fills on its own. */
  it('fills each block on its own, whatever another block is doing', () => {
    const form = createGlobalForm()
    const control = globalBlockSnapshot(form, 'control')
    const backups = globalBlockSnapshot(form, 'backups')
    form.backups.enabled = false

    expect(isBlockEdited(backups, globalBlockSnapshot(form, 'backups'))).toBe(true)
    expect(isBlockEdited(undefined, globalBlockSnapshot(form, 'host'))).toBe(false)
    expect(isBlockEdited(control, globalBlockSnapshot(form, 'control'))).toBe(false)
  })

  it('guards the workspace blocks separately from the global ones', () => {
    const global = createGlobalForm()
    const workspace: WorkspaceSettingsForm = createWorkspaceForm()

    expect(isBlockEdited(undefined, workspaceBlockSnapshot(workspace, 'defaults'))).toBe(false)

    const defaults = workspaceBlockSnapshot(workspace, 'defaults')
    expect(isBlockEdited(defaults, workspaceBlockSnapshot(workspace, 'defaults'))).toBe(false)

    global.backups.enabled = false
    expect(isBlockEdited(defaults, workspaceBlockSnapshot(workspace, 'defaults'))).toBe(false)
    expect(isBlockEdited(undefined, workspaceBlockSnapshot(workspace, 'logs'))).toBe(false)

    workspace.defaults.health.intervalMs = 1234
    expect(isBlockEdited(defaults, workspaceBlockSnapshot(workspace, 'defaults'))).toBe(true)
    expect(isBlockEdited(undefined, workspaceBlockSnapshot(workspace, 'logs'))).toBe(false)
  })
})

describe('numberModel', () => {
  function model(initial: number, fallback: number) {
    let stored = initial
    const field = numberModel(() => stored, (value) => {
      stored = value
    }, fallback)
    return { field, get: () => stored }
  }

  it('stores a number the field reported', () => {
    const m = model(3999, 3999)
    m.field.value = 4123
    expect(m.get()).toBe(4123)
  })

  it('falls back when the field is emptied or left invalid', () => {
    const m = model(3999, 3999)
    m.field.value = null
    expect(m.get()).toBe(3999)
    m.field.value = Number.NaN
    expect(m.get()).toBe(3999)
  })

  it('reads the stored number back out', () => {
    const m = model(4321, 3999)
    expect(m.field.value).toBe(4321)
  })
})

/** Health is the one nested group: compare members by value, and snapshot a deep copy (`cloneHealth`). */
describe('nested policy groups', () => {
  function liveDefaults() {
    const parsed = defaultsSchema({ health: { mode: 'http' } })
    if (parsed instanceof type.errors)
      throw new Error(parsed.summary)
    return parsed
  }

  it('reports nothing for an untouched group, object member included', () => {
    const live = liveDefaults()
    const form: WorkspaceSettingsForm = createWorkspaceForm()
    form.defaults = {
      ...form.defaults,
      ...live,
      restart: { ...live.restart },
      health: { ...live.health, http: { ...live.health.http } },
      stop: { ...live.stop },
    }

    expect(defaultsPatch(live, form.defaults)).toEqual({})
  })

  it('reports the sub-key that changed', () => {
    const live = liveDefaults()
    const form: WorkspaceSettingsForm = createWorkspaceForm()
    form.defaults = {
      ...form.defaults,
      ...live,
      restart: { ...live.restart },
      health: { ...live.health, intervalMs: 1234, http: { ...live.health.http } },
      stop: { ...live.stop },
    }

    expect(defaultsPatch(live, form.defaults)).toEqual({ health: { intervalMs: 1234 } })
  })

  it('keeps a snapshot detached from the nested group it was taken from', () => {
    const form = createWorkspaceForm()
    const snapshot = workspaceBlockSnapshot(form, 'defaults') as { health: { http: { expectStatusBelow: number } } }

    form.defaults.health.http.expectStatusBelow = 500

    expect(snapshot.health.http.expectStatusBelow).toBe(400)
    expect(isBlockEdited(snapshot, workspaceBlockSnapshot(form, 'defaults'))).toBe(true)
  })
})

/** Listeners, Authentication and TLS share one `control` block, but each has its own Reset and snapshot. */
describe('the control sub-groups', () => {
  it('keeps a pending listener edit when another group is reset', () => {
    const form = createGlobalForm()
    const snapshots: Record<string, unknown> = {}
    for (const part of ['listener', 'auth', 'tls'] as const)
      rememberControlPart(form, snapshots, part)

    form.control.label = 'My panel'
    expect(controlPartEdited(form, snapshots.control, 'listener')).toBe(true)

    form.auth.sessionTtlMs = 123_456
    Object.assign(form.auth, authBaseline(controlView(true).auth))
    rememberControlPart(form, snapshots, 'auth')

    expect(controlPartEdited(form, snapshots.control, 'listener')).toBe(true)
    expect(form.control.label).toBe('My panel')
    expect(controlPartEdited(form, snapshots.control, 'auth')).toBe(false)
  })

  it('does not report an untouched group as edited', () => {
    const form = createGlobalForm()
    const snapshots: Record<string, unknown> = {}
    for (const part of ['listener', 'auth', 'tls'] as const)
      rememberControlPart(form, snapshots, part)

    for (const part of ['listener', 'auth', 'tls'] as const)
      expect(controlPartEdited(form, snapshots.control, part), part).toBe(false)

    form.control.tlsEnabled = !form.control.tlsEnabled
    expect(controlPartEdited(form, snapshots.control, 'tls')).toBe(true)
    expect(controlPartEdited(form, snapshots.control, 'listener')).toBe(false)
    expect(controlPartEdited(form, snapshots.control, 'auth')).toBe(false)
  })
})

/** The form holds `trustProxy` as a string (a select cannot carry a boolean); the wire takes a boolean or `'loopback'`. */
describe('the three-way trustProxy', () => {
  const withProxy = (trustProxy: boolean | 'loopback') => ({
    enabled: true,
    passwordSet: true,
    passwordUpdatedAt: 1,
    apiTokenSet: false,
    usingDefaultPassword: false,
    sessionTtlMs: 604_800_000,
    cookieSecure: 'auto' as const,
    trustProxy,
    exposed: false,
    blockedReason: null,
    maxLoginAttempts: 5,
    lockoutMs: 60_000,
  })

  function viewFor(trustProxy: boolean | 'loopback') {
    const form = createGlobalForm()
    return {
      form,
      view: { label: form.control.label, port: form.control.port, host: form.control.host, openBrowser: false, auth: withProxy(trustProxy), tls: { enabled: false } } as never,
    }
  }

  it('sends nothing when the value is unchanged', () => {
    for (const value of [false, true, 'loopback'] as const) {
      const { form, view } = viewFor(value)
      Object.assign(form.auth, authBaseline(withProxy(value)))
      expect(controlPatch(view, form), `unchanged ${String(value)}`).toEqual({})
    }
  })

  it('sends the wire value the user picked', () => {
    const { form, view } = viewFor(false)
    Object.assign(form.auth, authBaseline(withProxy(false)))

    form.auth.trustProxy = 'loopback'
    expect(controlPatch(view, form)).toEqual({ auth: { trustProxy: 'loopback' } })

    form.auth.trustProxy = 'any'
    expect(controlPatch(view, form)).toEqual({ auth: { trustProxy: true } })
  })
})

describe('a block snapshot covers the whole block', () => {
  it('marks the notifications block edited when only a destination changed', () => {
    const form = createWorkspaceForm()
    const filled = workspaceBlockSnapshot(form, 'notifications')
    expect(isBlockEdited(filled, workspaceBlockSnapshot(form, 'notifications')), 'an untouched block').toBe(false)

    form.destinations = [{
      id: 'hook',
      kind: 'webhook',
      url: 'https://ntfy.sh/topic',
      enabled: true,
      useOwnSettings: false,
      chatId: '',
      tokenSet: false,
      method: 'POST',
      format: 'json',
      headers: '',
      policy: { ...form.policy },
    }]

    expect(
      isBlockEdited(filled, workspaceBlockSnapshot(form, 'notifications')),
      'a new destination must block the next re-fill, or a state frame erases it',
    ).toBe(true)
  })

  /** Snapshot after the row exists, or an empty-vs-one-row comparison answers `true` on its own. */
  it('marks the block edited when only a destination policy changed', () => {
    const form = createWorkspaceForm()
    form.destinations = [{
      id: 'tg',
      kind: 'telegram',
      enabled: true,
      useOwnSettings: true,
      chatId: '42',
      tokenSet: true,
      url: '',
      method: 'POST',
      format: 'json',
      headers: '',
      policy: { ...form.policy },
    }]
    const filled = workspaceBlockSnapshot(form, 'notifications')
    expect(isBlockEdited(filled, workspaceBlockSnapshot(form, 'notifications')), 'an untouched block').toBe(false)

    form.destinations[0]!.policy.onCrash = false
    expect(
      isBlockEdited(filled, workspaceBlockSnapshot(form, 'notifications')),
      'a nested policy edit must block the next re-fill',
    ).toBe(true)

    form.destinations[0]!.policy.onCrash = true
    form.policy.onCrash = false
    expect(isBlockEdited(filled, workspaceBlockSnapshot(form, 'notifications')), 'a general-policy edit').toBe(true)
  })
})

describe('every block snapshots every field it owns', () => {
  it('covers each workspace block, key for key', () => {
    const form = createWorkspaceForm()
    const parts: Record<'defaults' | 'logs' | 'notifications', Record<string, unknown>> = {
      defaults: { ...form.defaults, restart: form.defaults.restart, health: form.defaults.health, stop: form.defaults.stop },
      logs: { ...form.logs },
      notifications: { policy: form.policy, quiet: form.quiet, destinations: form.destinations },
    }

    for (const [block, owned] of Object.entries(parts)) {
      const snapshot = workspaceBlockSnapshot(form, block as 'defaults' | 'logs' | 'notifications') as Record<string, unknown>
      expect(Object.keys(snapshot).sort(), `${block} is missing a field its form owns`)
        .toEqual(Object.keys(owned).sort())
    }
  })
})
