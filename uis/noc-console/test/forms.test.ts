import type { DdnsConfig } from '@shared/contracts'
import { readFileSync } from 'node:fs'
import { clonePlain } from '@shared/clone'
import { ddnsConfigSchema, settingsPatchSchema, workspaceSettingsPatchSchema } from '@shared/contracts'
import { cloneDdnsConfig, ddnsConfigPatch, newDraftDomainKey } from '@shared/ddns-form'
import { isLiveConfigChange } from '@shared/server-form'
import { describe, expect, it } from 'vitest'
import { repairNumbers, secondsOf } from '../src/lib/forms'

/**
 * `v-model.number` writes `''` when a number input is cleared, and the patch schema refuses the whole save.
 * Repaired centrally so a newly added field cannot reopen it.
 */
const EMPTY = '' as never

describe('repairNumbers', () => {
  it('puts the live value back for an emptied box', () => {
    const form = { port: EMPTY, intervalMs: '15000', diskUsedPercent: 90 }
    repairNumbers(form, { port: 3999, intervalMs: 15000, diskUsedPercent: 90 })

    expect(form.port).toBe(3999)
    expect(form.intervalMs).toBe('15000')
    expect(form.diskUsedPercent).toBe(90)
  })

  it('treats null, undefined and NaN as emptied too', () => {
    const form = { a: null as never, b: undefined as never, c: Number.NaN }
    repairNumbers(form, { a: 1, b: 2, c: 3 })
    expect([form.a, form.b, form.c]).toEqual([1, 2, 3])
  })

  it('leaves non-numeric fields alone', () => {
    const form = { label: '', host: '', enabled: false, host_: '0.0.0.0', openBrowser: true }
    repairNumbers(form, { label: 'home-hosted', host: 'local', enabled: true, host_: '127.0.0.1', openBrowser: false })

    // An emptied *text* field is the person clearing a name, not a box to repair.
    expect(form.label).toBe('')
    expect(form.host).toBe('')
    expect(form.openBrowser).toBe(true)
  })

  it('recurses into the nested groups and their sub-objects', () => {
    const form = {
      restart: { maxRetries: EMPTY, factor: EMPTY },
      health: { intervalMs: EMPTY, http: { expectStatusBelow: EMPTY } },
    }
    repairNumbers(form, {
      restart: { maxRetries: 3, factor: 2 },
      health: { intervalMs: 15000, http: { expectStatusBelow: 400 } },
    })

    expect(form.restart).toEqual({ maxRetries: 3, factor: 2 })
    expect(form.health.intervalMs).toBe(15000)
    expect(form.health.http.expectStatusBelow).toBe(400)
  })

  it('leaves a value with no live counterpart alone', () => {
    const form = { newField: EMPTY }
    repairNumbers(form, {})
    expect(form.newField).toBe('')
  })

  it('does not clobber a boolean or a list against a number', () => {
    const form = { enabled: true, paths: ['.'] }
    repairNumbers(form, { enabled: 1, paths: 0 })
    expect(form.enabled).toBe(true)
    expect(form.paths).toEqual(['.'])
  })

  it('repairs a list of objects element-wise', () => {
    const form = { domains: [{ ttl: EMPTY, host: 'a.example.com' }] }
    repairNumbers(form, { domains: [{ ttl: 3600, host: 'a.example.com' }] })
    expect(form.domains[0]!.ttl).toBe(3600)
    expect(form.domains[0]!.host).toBe('a.example.com')
  })

  it('produces bodies both settings schemas accept', () => {
    const control = { port: EMPTY, label: 'mine' }
    repairNumbers(control, { port: 3999, label: 'home-hosted' })
    const global = settingsPatchSchema({ control })
    expect(Array.isArray(global), `rejected: ${JSON.stringify(control)}`).toBe(false)

    const logs = { maxBytes: EMPTY, keep: EMPTY }
    repairNumbers(logs, { maxBytes: 10_000_000, keep: 5 })
    const workspace = workspaceSettingsPatchSchema({ logs })
    expect(Array.isArray(workspace), `rejected: ${JSON.stringify(logs)}`).toBe(false)
  })
})

/** `saveDdns` has no client schema and the server requires `intervalMs` and `ttl`, so an emptied box refused the save. */
describe('the DDNS draft', () => {
  it('repairs the two required numbers against the live config', () => {
    const draft = {
      enabled: true,
      intervalMs: EMPTY,
      ttl: EMPTY,
      ipv4: { enabled: true, url: '' },
      ipv6: { enabled: false, url: '' },
      accounts: [],
      domains: [],
    }
    const live = { ...draft, intervalMs: 300000, ttl: 1 }
    repairNumbers(draft as unknown as Record<string, unknown>, live as unknown as Record<string, unknown>)

    expect(draft.intervalMs).toBe(300000)
    expect(draft.ttl).toBe(1)
  })

  it('produces a body the server schema accepts', () => {
    const body = { enabled: true, intervalMs: 300000, ttl: 1, ipv4: { enabled: true, url: '' }, ipv6: { enabled: false, url: '' }, accounts: [], domains: [] }
    expect(Array.isArray(ddnsConfigSchema(body)), 'the repaired body was rejected').toBe(false)
  })
})

/** The guard deciding whether a state frame may replace what the user typed, extracted to test without the view. */
describe('isLiveConfigChange', () => {
  const live = { label: 'web', port: 3000, restart: { maxRetries: 3 } }

  it('treats a re-sent but equal config as no change, so typed edits survive', () => {
    // The control plane re-creates every object each frame: equal by value is not a change.
    expect(isLiveConfigChange({ ...live, restart: { maxRetries: 3 } }, clonePlain(live))).toBe(false)
  })

  it('treats a real server-side change as one', () => {
    expect(isLiveConfigChange({ ...live, label: 'renamed-elsewhere' }, clonePlain(live))).toBe(true)
  })

  it('ignores a null or absent config rather than reloading on it', () => {
    expect(isLiveConfigChange(null, clonePlain(live))).toBe(false)
    expect(isLiveConfigChange(undefined, clonePlain(live))).toBe(false)
  })

  it('compares by value, so mutating the snapshot shape is still detected', () => {
    const snapshot = clonePlain(live)
    expect(isLiveConfigChange({ ...live, port: null }, snapshot)).toBe(true)
  })
})

describe('the snapshot the guard compares against', () => {
  /** A snapshot that aliased live state would move with an in-place mutation and hide a real change. */
  it('returns a copy that does not move with the original', () => {
    const original = { label: 'web', restart: { maxRetries: 3 } }
    const snapshot = clonePlain(original)
    original.restart.maxRetries = 9
    expect(snapshot.restart.maxRetries).toBe(3)
    expect(isLiveConfigChange(original, snapshot)).toBe(true)
  })
})

/** `label ?? id` reads `''` as no name without falling back to the id; only `null` removes the key. */
describe('clearing the label', () => {
  it('sends null, in both UIs', () => {
    const shared = readFileSync(new URL('../../../src/shared/server-form.ts', import.meta.url), 'utf8')
    expect(shared, 'the shared form must send null for an emptied label').toMatch(/label: .*\? null :/)
    expect(shared, 'the shared form must not send a bare blank label').not.toMatch(/label: form\.label\.trim\(\),/)
    for (const file of ['../src/views/ServerConfigView.vue', '../../stock/src/components/server/ServerConfigEditor.vue']) {
      const source = readFileSync(new URL(file, import.meta.url), 'utf8')
      expect(source, `${file} must build its payload through the shared form`).toMatch(/serverEditPayload\(/)
    }
  })
})

/** Counts only the fields that changed (one IPv6 toggle is one field), matching `uis/stock`'s page test. */
describe('the DDNS patch', () => {
  /** Parsed through the schema, so this fixture is the shape the route actually receives. */
  const live = ddnsConfigSchema({
    enabled: true,
    intervalMs: 300000,
    ttl: 1,
    ipv4: { enabled: true, url: '' },
    ipv6: { enabled: true, url: '' },
    accounts: [{ id: 'main', provider: 'cloudflare', label: '' }],
    domains: [{ host: 'one.example.com', account: 'main', types: ['A'], proxied: false, enabled: true }],
  }) as DdnsConfig

  it('reports the one field a single toggle moved', () => {
    const draft = cloneDdnsConfig(live)
    draft.ipv6.enabled = false

    expect(ddnsConfigPatch(live, draft)).toEqual({ ipv6: { enabled: false } })
  })

  it('reports nothing for a form nobody touched, row keys aside', () => {
    const draft = cloneDdnsConfig(live)
    draft.domains = draft.domains.map(domain => ({ ...domain, key: newDraftDomainKey() }))

    expect(ddnsConfigPatch(live, draft)).toBeNull()
  })
})

/** `Number('')` is `0`, which would store "every 0 seconds" or disable a throttle whose off sentinel is `0`. */
describe('secondsOf', () => {
  const fromValue = (value: string): Event => ({ target: { value } }) as unknown as Event

  it('reads the seconds a box reports', () => {
    expect(secondsOf(fromValue('60'))).toBe(60)
    expect(secondsOf(fromValue(' 120 '))).toBe(120)
    expect(secondsOf(fromValue('0'))).toBe(0)
  })

  it('reports a cleared or blank box as NaN, never as zero', () => {
    expect(secondsOf(fromValue(''))).toBeNaN()
    expect(secondsOf(fromValue('   '))).toBeNaN()
  })

  it('reports text it cannot read as NaN, so the field keeps its value', () => {
    expect(secondsOf(fromValue('soon'))).toBeNaN()
  })
})
