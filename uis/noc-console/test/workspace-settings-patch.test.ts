import type { DestinationStatusView, NotificationView, ServerDefaults, WorkspaceView } from '@shared/contracts'
import { describe, expect, it } from 'vitest'
import { quietHoursForm } from '#src/shared/quiet-hours-form'
import {
  buildWorkspacePatch,
  destinationConfig,
  destinationWire,
  filledDestinations,
  policyConfig,
  repairWorkspaceForm,
} from '../src/lib/workspaceSettingsPatch'

/** `buildWorkspacePatch` decides what a workspace Save writes; extracted so it can be tested without a mount. */

function defaults(): ServerDefaults {
  return {
    enabled: true,
    autostart: false,
    bind: 'local',
    onPortConflict: 'block',
    logBufferLines: 500,
    restart: { enabled: true, maxRetries: 3, baseDelayMs: 1000, factor: 2, maxDelayMs: 30_000, resetAfterMs: 60_000 },
    health: {
      enabled: true,
      mode: 'port',
      http: { scheme: 'http', allowInvalidCert: false, path: '/', method: 'GET', expectStatusBelow: 400, expectBody: '' },
      intervalMs: 5000,
      timeoutMs: 1500,
      unhealthyThreshold: 3,
      forceRestartAfterMs: 0,
      startTimeoutMs: 20_000,
    },
    stop: { signal: 'SIGTERM', killGroup: true, graceMs: 5000, killPortHolders: false },
  }
}

function destination(overrides: Partial<DestinationStatusView> = {}): DestinationStatusView {
  return {
    id: 'ops',
    kind: 'webhook',
    enabled: true,
    useOwnSettings: false,
    onCrash: true,
    onUnhealthy: true,
    onForcedRestart: true,
    onRecovered: false,
    onHost: true,
    onDdns: true,
    cooldownMs: 120_000,
    chatId: null,
    tokenSet: false,
    url: 'https://example.test/hook',
    method: 'POST',
    format: 'json',
    headers: '',
    ...overrides,
  } as DestinationStatusView
}

function live(overrides: { notifications?: NotificationView } = {}): { logs: WorkspaceView['logs'], notifications: NotificationView } {
  return {
    logs: { persist: true, maxBytes: 2_000_000, keep: 3 },
    notifications: overrides.notifications ?? {
      defaults: { onCrash: true, onUnhealthy: true, onForcedRestart: true, onRecovered: false, onHost: true, onDdns: true, onBackup: true, onCertificate: true, onAccess: true, cooldownMs: 120_000 },
      destinations: [destination()],
    },
  }
}

/** The form as the page holds it after being filled from `live`. */
function formFrom(source = live()) {
  return {
    defaults: { ...defaults() },
    logs: { ...source.logs },
    notifications: {
      policy: policyConfig(source.notifications.defaults ?? policyConfig(destination() as never)),
      quiet: quietHoursForm(),
      destinations: (source.notifications.destinations ?? []).map(destinationConfig),
    },
  }
}

it('sends quiet hours beside the policy, once they are switched on', () => {
  const form = formFrom()
  form.notifications.quiet.enabled = true
  expect(buildWorkspacePatch({ form, defaults: defaults(), live: live(), snapshots: {} } as never).notifications).toMatchObject({ quietHours: { from: '22:00', to: '07:00' } })
})

describe('policyConfig', () => {
  it.each(['onBackup', 'onCertificate', 'onAccess'] as const)('reads an absent %s as on, and sends it only when off', (toggle) => {
    const own = destinationConfig({ ...destination(), useOwnSettings: true } as never)
    expect(own[toggle]).toBe(true)
    expect(destinationWire(own)).not.toHaveProperty(toggle)
    expect(destinationWire({ ...own, [toggle]: false })).toMatchObject({ [toggle]: false })
  })

  it('reads an absent onDdns as on', () => {
    // A panel from before DDNS sends no flag; absent must not read as "off".
    expect(policyConfig({ ...destination(), onDdns: undefined } as never).onDdns).toBe(true)
    expect(policyConfig({ ...destination(), onDdns: false } as never).onDdns).toBe(false)
  })
})

describe('destinationConfig', () => {
  it('resolves the nullable columns a Telegram row carries', () => {
    const telegram = destination({ kind: 'telegram', url: null, method: null, format: null, headers: null, chatId: '42' })
    const draft = destinationConfig(telegram)
    expect(draft.url).toBe('')
    expect(draft.method).toBe('POST')
    expect(draft.format).toBe('json')
    expect(draft.headers).toBe('')
    expect(draft.chatId).toBe('42')
  })
})

describe('destinationWire', () => {
  it('writes the policy columns only for a destination that owns its settings', () => {
    // An inheriting destination sends no policy, or every untouched row would look edited.
    const inheriting = destinationWire({ ...destinationConfig(destination({ useOwnSettings: false })) })
    expect(inheriting).not.toHaveProperty('onCrash')
    expect(inheriting).not.toHaveProperty('cooldownMs')

    const owning = destinationWire({ ...destinationConfig(destination({ useOwnSettings: true })) })
    expect(owning).toHaveProperty('onCrash', true)
    expect(owning).toHaveProperty('cooldownMs', 120_000)
  })

  it('never writes the derived tokenSet', () => {
    expect(destinationWire(destinationConfig(destination()))).not.toHaveProperty('tokenSet')
  })
})

describe('an untouched form', () => {
  it('writes nothing', () => {
    const source = live()
    const form = formFrom(source)
    const patch = buildWorkspacePatch({
      form,
      defaults: defaults(),
      live: source,
      snapshots: {
        defaults: { ...form.defaults },
        logs: { ...form.logs },
        notifications: { policy: { ...form.notifications.policy }, destinations: form.notifications.destinations.map(entry => ({ ...entry })) },
      },
    })
    expect(patch).toEqual({})
  })
})

describe('a form left open while someone else saves', () => {
  it('sends only its own change to the alerts', () => {
    const source = live()
    const form = formFrom(source)
    const filled = { policy: { ...form.notifications.policy }, quiet: { ...form.notifications.quiet }, destinations: form.notifications.destinations.map(entry => ({ ...entry })) }
    form.notifications.policy.onHost = !form.notifications.policy.onHost
    const now = live()
    now.notifications.defaults!.onCrash = !now.notifications.defaults!.onCrash
    now.notifications.quietHours = { from: '23:00', to: '06:00' }

    const patch = buildWorkspacePatch({ form, defaults: defaults(), live: now, snapshots: { notifications: filled } })
    expect(patch).toEqual({ notifications: { defaults: { onHost: form.notifications.policy.onHost } } })
  })
})

describe('a cleared number box', () => {
  it('is repaired to the live value, so it drops out of the diff', () => {
    const source = live()
    const form = formFrom(source)
    ;(form.logs as unknown as Record<string, unknown>).keep = ''

    repairWorkspaceForm(form, defaults(), source)
    expect(form.logs.keep).toBe(3)

    const patch = buildWorkspacePatch({ form, defaults: defaults(), live: source, snapshots: {} })
    expect(patch.logs).toBeUndefined()
  })
})

describe('the destination list', () => {
  it('is replaced only when this form changed it', () => {
    const source = live()
    const form = formFrom(source)
    const filled = form.notifications.destinations.map(entry => ({ ...entry }))

    // An untouched list is not re-sent; removing one must travel, since a merge cannot express an absence.
    const untouched = buildWorkspacePatch({
      form,
      defaults: defaults(),
      live: source,
      snapshots: { notifications: { policy: { ...form.notifications.policy }, destinations: filled } },
    })
    expect(untouched.notifications).toBeUndefined()

    form.notifications.destinations = []
    const removed = buildWorkspacePatch({
      form,
      defaults: defaults(),
      live: source,
      snapshots: { notifications: { policy: { ...form.notifications.policy }, destinations: filled } },
    })
    expect(removed.notifications).toMatchObject({ destinations: [] })
  })

  it('keeps a destination another client added while the page was open', () => {
    const filledWith = live()
    const form = formFrom(filledWith)
    const filled = form.notifications.destinations.map(entry => ({ ...entry }))

    form.notifications.destinations = [...form.notifications.destinations, destinationConfig(destination({ id: 'added-here' }))]
    const current = live({ notifications: { ...filledWith.notifications, destinations: [destination(), destination({ id: 'added-elsewhere' })] } })

    const patch = buildWorkspacePatch({
      form,
      defaults: defaults(),
      live: current,
      snapshots: { notifications: { policy: { ...form.notifications.policy }, destinations: filled } },
    })
    const sent = (patch.notifications as { destinations?: Array<{ id: string }> } | undefined)?.destinations ?? []
    expect(sent.map(entry => entry.id).sort()).toEqual(['added-elsewhere', 'added-here', 'ops'])
  })
})

describe('filledDestinations', () => {
  it('reports undefined for a block that was never filled', () => {
    // Absent is not empty: reading it as `[]` would make every save delete every destination.
    expect(filledDestinations(undefined)).toBeUndefined()
    expect(filledDestinations({})).toBeUndefined()
    expect(filledDestinations({ destinations: 'nope' })).toBeUndefined()
  })
})
