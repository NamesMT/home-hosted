import type { AuthStatus, BackupsView, ControlView } from '@shared/contracts'
import { offsiteForm } from '@shared/backup-offsite-form'
import { describe, expect, it } from 'vitest'
import { authConfig, buildGlobalPatch, repairGlobalForm, toWireTrustProxy } from '../src/lib/settingsPatch'

/** `buildGlobalPatch` decides what a Save writes; extracted so it can be tested without mounting the view. */

/** A control view with only the fields the patch reads. */
function controlView(overrides: Partial<ControlView> = {}): ControlView {
  return {
    label: 'home-hosted',
    port: 3999,
    host: 'local',
    bindHost: '127.0.0.1',
    url: 'http://127.0.0.1:3999',
    openBrowser: false,
    allowedHosts: [],
    restartRequired: false,
    protocol: 'http',
    auth: {
      enabled: false,
      passwordSet: true,
      passwordUpdatedAt: 1,
      sessionTtlMs: 604_800_000,
      cookieSecure: 'auto',
      trustProxy: false,
      maxLoginAttempts: 5,
      lockoutMs: 60_000,
      exposed: false,
      usingDefaultPassword: false,
      blockedReason: null,
      apiTokenSet: false,
    },
    tls: { enabled: false, state: 'none', message: null },
    ...overrides,
  } as ControlView
}

function authStatus(overrides: Partial<AuthStatus> = {}): AuthStatus {
  return { ...controlView().auth, ...overrides } as AuthStatus
}

function hostConfig() {
  return {
    enabled: true,
    intervalMs: 15_000,
    diskPaths: ['.'],
    diskUsedPercent: 90,
    memoryUsedPercent: 90,
    swapUsedPercent: 50,
    loadPerCpu: 2,
    tempCelsius: 85,
    tempCommand: '',
    tempCommandTimeoutMs: 5000,
  }
}

function backupsView(overrides: Partial<BackupsView> = {}): BackupsView {
  return {
    enabled: true,
    dir: '.backups',
    keep: 5,
    includePaths: [],
    files: [],
    schedule: { intervalMs: 0, keep: 7 },
    ...overrides,
  } as BackupsView
}

/** The form as the page holds it after being filled from `view`. */
function formFrom(view: ControlView, backups = backupsView()) {
  return {
    control: {
      label: view.label,
      port: view.port,
      host: view.host,
      openBrowser: view.openBrowser,
      updateCheck: view.updateCheck ?? false,
      allowedHosts: (view.allowedHosts ?? []).join(', '),
      tlsEnabled: view.tls.enabled,
    },
    auth: authConfig(view.auth),
    host: { ...hostConfig(), diskPaths: '.' },
    backups: {
      enabled: backups.enabled,
      keep: backups.keep,
      includePaths: backups.includePaths.join(', '),
      scheduleEnabled: (backups.schedule?.intervalMs ?? 0) > 0,
      scheduleHours: Math.round((backups.schedule?.intervalMs ?? 0) / 3_600_000),
      scheduleKeep: backups.schedule?.keep ?? 7,
      scheduleScope: backups.schedule?.scope ?? null,
      scheduleEncrypt: backups.schedule?.encrypt === true,
      offsite: offsiteForm(backups.offsite),
    },
  }
}

describe('toWireTrustProxy', () => {
  it('reads each of the three states', () => {
    // The select holds a string and the wire `boolean
    // 'loopback'`; comparing them untranslated reports a change.
    expect(toWireTrustProxy('any')).toBe(true)
    expect(toWireTrustProxy('off')).toBe(false)
    expect(toWireTrustProxy('loopback')).toBe('loopback')
    expect(toWireTrustProxy(true)).toBe(true)
    expect(toWireTrustProxy(false)).toBe(false)
  })
})

describe('the update check in the global patch', () => {
  const patchFor = (view: ControlView, updateCheck: boolean) => {
    const form = formFrom(view)
    form.control.updateCheck = updateCheck
    return buildGlobalPatch({ form, view, configured: null, snapshots: {} })
  }

  it('writes only that setting when it is switched', () => {
    expect(patchFor(controlView({ updateCheck: false }), true)).toEqual({ control: { updateCheck: true } })
    expect(patchFor(controlView({ updateCheck: true }), false)).toEqual({ control: { updateCheck: false } })
  })

  it('sends nothing to a panel that predates it', () => {
    expect(patchFor(controlView(), false)).toEqual({})
  })
})

describe('authConfig', () => {
  it('turns the wire trustProxy into the three-way the select binds', () => {
    expect(authConfig(authStatus({ trustProxy: true })).trustProxy).toBe('any')
    expect(authConfig(authStatus({ trustProxy: false })).trustProxy).toBe('off')
    expect(authConfig(authStatus({ trustProxy: 'loopback' })).trustProxy).toBe('loopback')
  })

  it('carries only the fields the form edits', () => {
    // Derived fields such as `passwordSet` stay out of the form, or the diff sees a field no box can clear.
    const form = authConfig(authStatus())
    expect(Object.keys(form).sort()).toEqual([
      'cookieSecure',
      'enabled',
      'lockoutMs',
      'maxLoginAttempts',
      'sessionTtlMs',
      'trustProxy',
    ])
  })
})

describe('an untouched form', () => {
  it('writes nothing', () => {
    const view = controlView()
    const backups = backupsView()
    const patch = buildGlobalPatch({
      form: formFrom(view, backups),
      view,
      configured: { host: hostConfig(), backups },
      snapshots: {
        control: formFrom(view, backups).control,
        auth: formFrom(view, backups).auth,
        host: formFrom(view, backups).host,
        backups: formFrom(view, backups).backups,
      },
    })
    expect(patch).toEqual({})
  })
})

describe('an edited block', () => {
  it('sends only the field that changed', () => {
    const view = controlView()
    const backups = backupsView()
    const form = formFrom(view, backups)
    form.control.label = 'renamed here'

    const patch = buildGlobalPatch({
      form,
      view,
      configured: { host: hostConfig(), backups },
      snapshots: {
        control: formFrom(view, backups).control,
        auth: formFrom(view, backups).auth,
        host: formFrom(view, backups).host,
        backups: formFrom(view, backups).backups,
      },
    })
    expect(patch.control).toEqual({ label: 'renamed here' })
  })

  it('does not write back another client\'s change to a block it left alone', () => {
    // Another tab added a host after the page was filled; the diff is against the snapshot, so it is not removed.
    const filled = controlView({ allowedHosts: [] })
    const live = controlView({ allowedHosts: ['panel.example.com'] })
    const backups = backupsView()
    const form = formFrom(filled, backups)
    form.control.label = 'renamed here'

    const patch = buildGlobalPatch({
      form,
      view: live,
      configured: { host: hostConfig(), backups },
      snapshots: { control: formFrom(filled, backups).control, auth: formFrom(filled, backups).auth },
    })
    expect(patch.control).toEqual({ label: 'renamed here' })
    expect(patch.control).not.toHaveProperty('allowedHosts')
  })
})

describe('the off-site copy', () => {
  it('travels as its changed fields only, under `backups.offsite`', () => {
    const view = controlView()
    const backups = backupsView()
    const form = formFrom(view, backups)
    const filled = formFrom(view, backups)
    Object.assign(form.backups.offsite, { command: 'rclone', args: 'copy\n{archive}\nremote:b' })
    const patch = buildGlobalPatch({ form, view, configured: { host: hostConfig(), backups }, snapshots: { backups: filled.backups } })
    expect(patch).toEqual({ backups: { offsite: { command: 'rclone', args: ['copy', '{archive}', 'remote:b'] } } })
  })
})

describe('a cleared number box', () => {
  it('falls back to the live value instead of refusing the whole body', () => {
    // A cleared number box reports `''`; `repairGlobalForm` puts the live value back so the field drops out.
    const view = controlView()
    const backups = backupsView()
    const form = formFrom(view, backups)
    ;(form.host as unknown as Record<string, unknown>).loadPerCpu = ''

    repairGlobalForm(form, view, hostConfig(), backups)
    expect(form.host.loadPerCpu).toBe(2)

    const patch = buildGlobalPatch({
      form,
      view,
      configured: { host: hostConfig(), backups },
      snapshots: {},
    })
    expect(patch.host).toBeUndefined()
  })
})

describe('the schedule', () => {
  it('sends an interval when the hours box changes on an enabled schedule', () => {
    const view = controlView()
    const backups = backupsView({ schedule: { intervalMs: 3_600_000, keep: 7 } })
    const filled = formFrom(view, backups)
    const form = formFrom(view, backups)
    form.backups.scheduleHours = 6

    const patch = buildGlobalPatch({
      form,
      view,
      configured: { host: hostConfig(), backups },
      snapshots: { backups: filled.backups },
    })
    expect(patch.backups).toMatchObject({ schedule: { intervalMs: 21_600_000 } })
  })

  it('sends nothing when the hours change while the schedule is off', () => {
    // The switch and the hours are one stored field (`intervalMs`), so hours on an off schedule decide nothing.
    const view = controlView()
    const backups = backupsView()
    const filled = formFrom(view, backups)
    const form = formFrom(view, backups)
    form.backups.scheduleHours = 6

    const patch = buildGlobalPatch({
      form,
      view,
      configured: { host: hostConfig(), backups },
      snapshots: { backups: filled.backups },
    })
    expect(patch.backups).toBeUndefined()
  })
})
