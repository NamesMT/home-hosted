// @vitest-environment happy-dom
import type { BackupsView, ControlView, HostView, SettingsView, UiStatus } from '@shared/contracts'
import type { AppStateView, WorkspaceState } from '@/lib/api'
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'

/** Pages mounted whole with sections stubbed: the shell and each page's wiring are under test. */

const calls: Array<{ kind: string, args: unknown[] }> = []

/** `/api/settings` is held until released: the real panel serves the state frame first. */
const gate = vi.hoisted(() => {
  let release: () => void = () => {}
  let opened = Promise.resolve()
  return {
    reset() {
      opened = new Promise<void>((resolve) => {
        release = () => resolve()
      })
    },
    opened: () => opened,
    release: () => release(),
  }
})

const CONTROL: ControlView = {
  label: 'home-hosted',
  port: 3999,
  host: 'local',
  bindHost: '127.0.0.1',
  url: 'http://127.0.0.1:3999',
  openBrowser: false,
  restartRequired: false,
  protocol: 'http',
  auth: {
    enabled: true,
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

const BACKUPS: BackupsView = { enabled: true, dir: '/tmp/.backups', keep: 5, schedule: { intervalMs: 0, keep: 7 }, lastAutomaticAt: null, includePaths: [], entries: [], files: [] }

const UI_STATUS: UiStatus = { custom: false, dir: '/tmp/.ui', meta: null }

/** Lives outside the state frame, so it arrives after the first frame. */
function hostView(): HostView {
  return {
    enabled: true,
    // Deliberately unlike the form's schema defaults: a block that never fills is visible.
    intervalMs: 20_000,
    diskPaths: ['.'],
    diskUsedPercent: 80,
    memoryUsedPercent: 90,
    swapUsedPercent: 50,
    loadPerCpu: 2,
    tempCelsius: 85,
    alerts: [],
  } as unknown as HostView
}

const settingsView = {
  control: CONTROL,
  host: hostView(),
  backups: BACKUPS,
  ui: UI_STATUS,
} as unknown as SettingsView

function workspaceState(): WorkspaceState {
  return {
    id: 'default',
    label: 'Default',
    configPath: '/tmp/.hh/default/servers.config.json',
    settingsPath: '/tmp/.hh/default/settings.json',
    configError: null,
    configWarnings: [],
    logsDir: '/tmp/.hh/default/.logs',
    serverCount: 0,
    runningCount: 0,
    crashedCount: 0,
    defaults: {
      enabled: true,
      autostart: false,
      bind: 'local',
      onPortConflict: 'block',
      logBufferLines: 500,
      restart: { enabled: true, maxRetries: 3, baseDelayMs: 1000, factor: 2, maxDelayMs: 30_000, resetAfterMs: 60_000 },
      health: {
        enabled: true,
        mode: 'port',
        http: { path: '/', method: 'GET', expectStatusBelow: 400, expectBody: '' },
        intervalMs: 5000,
        timeoutMs: 1500,
        unhealthyThreshold: 3,
        forceRestartAfterMs: 0,
        startTimeoutMs: 20_000,
      },
      stop: { signal: 'SIGTERM', killGroup: true, graceMs: 5000, killPortHolders: false },
    },
    logs: { persist: true, maxBytes: 2_000_000, keep: 3 },
    notifications: {
      telegram: {
        enabled: false,
        tokenSet: false,
        chatId: '',
        onCrash: true,
        onUnhealthy: true,
        onForcedRestart: true,
        onRecovered: false,
        onHost: true,
        onDdns: true,
        cooldownMs: 120_000,
        lastResult: null,
        lastResultAt: null,
      },
    },
    servers: [],
  } as unknown as WorkspaceState
}

const liveControl = ref<ControlView>(CONTROL)

const STATE = {
  control: CONTROL,
  host: null,
  backups: BACKUPS,
  proxy: null,
  projectDir: '/tmp/proj',
  dataRoot: '/tmp/.hh',
  version: '0.0.0-test',
  workspaces: [workspaceState()],
} as unknown as AppStateView

vi.mock('@/lib/api', async (importOriginal) => {
  // Spread the real module: a bare object has no module namespace (see logs-stream-filter.test.ts).
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    fetchSettings: async () => {
      await gate.opened()
      return { ...settingsView, host: hostView() }
    },
    saveDdns: async (...args: unknown[]) => {
      calls.push({ kind: 'saveDdns', args })
      return { config: {}, status: {}, providers: [], credentials: [] }
    },
    fetchDdns: async () => ({
      config: { enabled: false, intervalMs: 300_000, ttl: 300, accounts: [], domains: [] },
      status: { enabled: false, lastRunAt: null, records: [] },
      providers: [],
      credentials: [],
    }),
  }
})

vi.mock('@/composables/useControlPlane', () => ({
  useControlPlane: () => ({
    appState: ref(STATE),
    workspaces: computed(() => STATE.workspaces),
    control: computed(() => liveControl.value),
    host: computed(() => null),
    backups: computed(() => BACKUPS),
    projectDir: computed(() => '/tmp/proj'),
    dataRoot: computed(() => '/tmp/.hh'),
    settingsPath: computed(() => '/tmp/.hh/settings.json'),
    update: computed(() => null),
    version: computed(() => '0.0.0-test'),
    now: computed(() => 1),
    lastError: computed(() => null),
    refresh: async () => {},
    saveGlobalSettings: async (patch: unknown) => {
      calls.push({ kind: 'saveGlobalSettings', args: [patch] })
      return { ...settingsView, rebinding: false, targetUrl: null }
    },
    saveWorkspaceSettings: async (...args: unknown[]) => {
      calls.push({ kind: 'saveWorkspaceSettings', args })
      return { ...workspaceState() }
    },
  }),
  useServerLogs: () => ({ lines: () => [], version: ref(0) }),
}))

vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: computed(() => 'default'),
    selected: computed(() => workspaceState()),
    workspaces: computed(() => [workspaceState()]),
    defaults: computed(() => workspaceState().defaults),
    logsConfig: computed(() => workspaceState().logs),
    notifications: computed(() => workspaceState().notifications),
    configError: computed(() => null),
    configWarnings: computed(() => []),
    logsDir: computed(() => '/tmp/.hh/default/.logs'),
  }),
}))

/** Only sections this file does not drive are stubbed; the edited field groups mount for real. */
const stubs = {
  HostSection: false,
  BackupsSection: true,
  TlsSection: true,
  PathsSection: true,
  NotificationsSection: true,
  DdnsSection: true,
}

/** The router of the page mounted last, so a test can navigate away from it. */
let lastRouter: ReturnType<typeof createRouter> | null = null

enableAutoUnmount(afterEach)

async function mountPage(which: 'global' | 'workspace', options: { holdSettings?: boolean, at?: string, tls?: boolean, routed?: boolean } = {}) {
  const Page = which === 'global'
    ? (await import('@/views/GlobalSettingsView.vue')).default
    : (await import('@/views/SettingsView.vue')).default
  // `routed` renders the page through a RouterView, as the app does: the leave guard needs one.
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:p(.*)*', component: options.routed === true ? Page : { template: '<div />' } }],
  })
  const View = options.routed === true ? defineComponent({ render: () => h(RouterView) }) : Page
  await router.push(options.at ?? '/')
  await router.isReady()
  lastRouter = router
  // `tls` mounts the real TLS section; every other test stubs it.
  const sections: Record<string, unknown> = options.tls === true ? { ...stubs, TlsSection: false } : { ...stubs }
  // Discard reloads the DDNS block through its exposed handle, which a bare stub does not have.
  if (options.routed === true)
    sections.DdnsSection = defineComponent({ setup: (_, { expose }) => { expose({ reload: async () => {} }); return () => h('div') } })
  const wrapper = mount(View, { global: { plugins: [router], stubs: sections as never }, attachTo: document.body })
  await flushPromises()
  // Every other test wants the settings payload present; the guard test drives the ordering itself.
  if (!options.holdSettings)
    gate.release()
  await flushPromises()
  return wrapper
}

function inputFor(wrapper: Awaited<ReturnType<typeof mountPage>>, label: string) {
  const node = wrapper.findAll('label').find(entry => entry.text().trim() === label)
  if (!node)
    throw new Error(`no field labelled ${label}`)
  return wrapper.get(`#${node.attributes('for')}`)
}

function saveButton(wrapper: Awaited<ReturnType<typeof mountPage>>) {
  const button = wrapper.findAll('button').find(node => node.text() === 'Save settings')
  if (!button)
    throw new Error('the shell rendered no Save button')
  return button
}

beforeEach(() => {
  calls.length = 0
  document.body.innerHTML = ''
  liveControl.value = CONTROL
  gate.reset()
})

describe('the shared settings shell', () => {
  it('renders its rail and footer for the global page', async () => {
    const wrapper = await mountPage('global')

    for (const title of ['Listener', 'Authentication', 'Host vitals', 'Backups', 'TLS', 'Interface', 'Paths'])
      expect(wrapper.findAll('button').some(button => button.text() === title), title).toBe(true)

    expect(wrapper.text()).toContain('No unsaved changes')
    expect(wrapper.text()).toContain('Discard changes')
    expect(wrapper.find('nav').attributes('aria-label')).toBe('Global settings sections')
  })

  it('renders its rail and footer for the workspace page, with its own label', async () => {
    const wrapper = await mountPage('workspace')

    for (const title of ['Server defaults', 'Logs', 'Notifications', 'Dynamic DNS'])
      expect(wrapper.findAll('button').some(button => button.text() === title), title).toBe(true)

    expect(wrapper.find('nav').attributes('aria-label')).toBe('Workspace settings sections')
    expect(wrapper.text()).toContain('Discard changes')
  })

  it('sends the panel-wide patch to saveGlobalSettings', async () => {
    const wrapper = await mountPage('global')

    await inputFor(wrapper, 'Panel name').setValue('My panel')
    await flushPromises()

    expect(wrapper.text()).toContain('1 field changed')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(calls.map(call => call.kind)).toEqual(['saveGlobalSettings'])
    expect(calls[0]!.args[0]).toEqual({ control: { label: 'My panel' } })
  })

  it('offers the update check, saves only it, and keeps the edit through a live frame', async () => {
    liveControl.value = { ...CONTROL, updateCheck: false }
    const wrapper = await mountPage('global')
    const text = wrapper.findAll('label').find(node => node.text().startsWith('Tell me when a new release is out'))
    expect(text?.text(), 'the sentence naming what is sent where').toContain('registry.npmjs.org')
    await text!.trigger('click')
    liveControl.value = { ...CONTROL, updateCheck: false }
    await flushPromises()
    await saveButton(wrapper).trigger('click')
    await flushPromises()
    expect(calls).toEqual([{ kind: 'saveGlobalSettings', args: [{ control: { updateCheck: true } }] }])
  })

  it('hides the update check on a panel that predates it', async () => {
    expect((await mountPage('global')).text()).not.toContain('Tell me when a new release is out')
  })

  it('sends the workspace patch to saveWorkspaceSettings, with the workspace id', async () => {
    const wrapper = await mountPage('workspace')

    await inputFor(wrapper, 'Keep rotated files').setValue('7')
    await flushPromises()

    expect(wrapper.text()).toContain('1 field changed')
    await saveButton(wrapper).trigger('click')
    await flushPromises()

    expect(calls.map(call => call.kind)).toEqual(['saveWorkspaceSettings'])
    expect(calls[0]!.args[0], 'the workspace id travels with the patch').toBe('default')
    expect(calls[0]!.args[1]).toEqual({ logs: { keep: 7 } })
  })
})

function bodyButton(label: string): HTMLButtonElement {
  const button = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === label)
  if (button === undefined)
    throw new Error(`no button "${label}"`)
  return button
}

describe('leaving with unsaved edits', () => {
  it.each(['global', 'workspace'] as const)('asks on the %s page, and stays unless told to leave', async (which) => {
    const wrapper = await mountPage(which, { at: '/settings', routed: true })
    const field = which === 'global' ? 'Panel name' : 'Keep rotated files'
    await inputFor(wrapper, field).setValue(which === 'global' ? 'Renamed' : '9')
    await flushPromises()

    const router = lastRouter!
    const stayed = router.push('/elsewhere')
    await vi.waitFor(() => expect(document.body.textContent).toContain('Leave this page?'))
    bodyButton('Stay on this page').click()
    await stayed
    await flushPromises()
    expect(router.currentRoute.value.path, 'Stay keeps the page and its edits').toBe('/settings')
    expect(wrapper.text()).toContain('1 field changed')

    const left = router.push('/elsewhere')
    await vi.waitFor(() => expect(document.body.textContent).toContain('Leave this page?'))
    bodyButton('Discard and leave').click()
    await left
    expect(router.currentRoute.value.path).toBe('/elsewhere')
    expect(calls, 'leaving writes nothing').toEqual([])
  })

  it('lets a section deep link through, and a clean page leave without asking', async () => {
    const wrapper = await mountPage('global', { at: '/settings', routed: true })
    const router = lastRouter!
    await inputFor(wrapper, 'Panel name').setValue('Renamed')
    await flushPromises()
    await router.push('/settings?section=tls')
    expect(router.currentRoute.value.fullPath).toBe('/settings?section=tls')

    await wrapper.findAll('button').find(button => button.text() === 'Discard changes')!.trigger('click')
    await flushPromises()
    await router.push('/elsewhere')
    expect(router.currentRoute.value.path).toBe('/elsewhere')
  })

  it('arms the browser prompt only while something is unsaved', async () => {
    const wrapper = await mountPage('global')
    const fire = () => {
      const event = new Event('beforeunload', { cancelable: true })
      window.dispatchEvent(event)
      return event.defaultPrevented
    }
    expect(fire()).toBe(false)
    await inputFor(wrapper, 'Panel name').setValue('Renamed')
    await flushPromises()
    expect(fire()).toBe(true)
    wrapper.unmount()
    expect(fire(), 'an unmounted page no longer holds the tab').toBe(false)
  })
})

describe('the section deep link', () => {
  it('opens on the section the URL names, and ignores one that does not exist', async () => {
    const linked = await mountPage('workspace', { at: '/?section=notifications' })
    const current = () => linked.findAll('button').find(button => button.attributes('aria-current') === 'true')?.text()

    expect(current()).toBe('Notifications')
    expect(linked.findAll('nav button').some(button => button.text() === 'Dynamic DNS')).toBe(true)

    const bogus = await mountPage('workspace', { at: '/?section=nope' })
    expect(bogus.findAll('button').find(button => button.attributes('aria-current') === 'true')?.text()).toBe('Server defaults')
  })
})

/** `TlsSection` mounts for real: the flip happened in the page's fill loop. */
describe('the TLS toggle is not reverted by a state frame', () => {
  it('keeps the switch on while the panel still serves http', async () => {
    const wrapper = await mountPage('global', { tls: true })

    const tlsSwitch = () => wrapper.findAll('[role="switch"]')
      .find(node => node.attributes('aria-labelledby') !== undefined
        && wrapper.find(`#${node.attributes('aria-labelledby')}`).text() === 'Serve the panel over HTTPS')

    expect(tlsSwitch(), 'the TLS section rendered no HTTPS switch').toBeTruthy()
    expect(tlsSwitch()!.attributes('data-state')).toBe('unchecked')

    await tlsSwitch()!.trigger('click')
    await flushPromises()
    expect(tlsSwitch()!.attributes('data-state')).toBe('checked')

    liveControl.value = { ...CONTROL, label: 'Renamed elsewhere' }
    await flushPromises()

    expect(
      tlsSwitch()!.attributes('data-state'),
      'a state frame reverted the HTTPS toggle',
    ).toBe('checked')
    expect((inputFor(wrapper, 'Panel name').element as HTMLInputElement).value).toBe('Renamed elsewhere')
  })
})

describe('the copy-from-live guard stays per block', () => {
  it('fills the late host block even while another block is being edited', async () => {
    const wrapper = await mountPage('global', { holdSettings: true })

    // The state frame has landed; `/api/settings` has not. Start editing a *different* block.
    await inputFor(wrapper, 'Panel name').setValue('My panel')
    await flushPromises()
    // Still on the schema default (15000 ms, shown in seconds).
    expect((inputFor(wrapper, 'Interval (s)').element as HTMLInputElement).value).toBe('15')

    gate.release()
    await flushPromises()

    expect((inputFor(wrapper, 'Interval (s)').element as HTMLInputElement).value).toBe('20')
    expect((inputFor(wrapper, 'Panel name').element as HTMLInputElement).value).toBe('My panel')
  })
})

describe('the unsaved-changes list', () => {
  it('opens from the footer and lists what Save would write', async () => {
    const wrapper = await mountPage('global')

    await inputFor(wrapper, 'Panel name').setValue('Renamed')
    await flushPromises()

    await wrapper.findAll('button').find(button => button.text().includes('field changed'))!.trigger('click')
    await flushPromises()

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('control.label')
    })
    expect(document.body.textContent).toContain('Unsaved changes')
    expect(document.body.textContent).toContain('Renamed')
  })

  it('names the live value of the HTTPS toggle, not "unset"', async () => {
    const wrapper = await mountPage('global', { tls: true })

    await wrapper.findAll('[role="switch"]')
      .find(node => wrapper.find(`#${node.attributes('aria-labelledby')}`).text() === 'Serve the panel over HTTPS')!
      .trigger('click')
    await flushPromises()

    await wrapper.findAll('button').find(button => button.text().includes('field changed'))!.trigger('click')
    await flushPromises()

    await vi.waitFor(() => {
      expect(document.body.textContent).toContain('control.tls.enabled')
    })
    const row = Array.from(document.body.querySelectorAll('li'))
      .find(node => node.textContent?.includes('control.tls.enabled'))
    expect(row?.textContent).not.toContain('unset')
    expect(row?.textContent).toContain('false')
  })
})

/** `DdnsSection` is mounted for real here; every other test stubs it. */
describe('the DDNS block counts only what it changed', () => {
  const DDNS_CONFIG = {
    enabled: true,
    intervalMs: 300_000,
    ttl: 1,
    ipv4: { enabled: true, url: '' },
    ipv6: { enabled: true, url: '' },
    accounts: [{ id: 'main', provider: 'cloudflare', label: '' }],
    domains: [
      { host: 'one.example.com', account: 'main', types: ['A'], proxied: false, enabled: true },
      { host: 'two.example.com', account: 'main', types: ['A'], proxied: false, enabled: true },
    ],
  }

  async function mountWithDdns() {
    const original = await import('@/lib/api')
    vi.spyOn(original, 'fetchDdns').mockResolvedValue({
      config: DDNS_CONFIG,
      status: { enabled: true, running: false, lastRunAt: null, lastResult: null, ipv4: null, ipv6: null, records: [] },
      providers: [{ id: 'cloudflare', label: 'Cloudflare', docsUrl: '', families: ['A', 'AAAA'], fields: [], ttl: true, proxied: true, txt: false }],
      credentials: [],
    } as never)

    const View = (await import('@/views/SettingsView.vue')).default
    const router = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)*', component: { template: '<div />' } }] })
    await router.push('/')
    await router.isReady()
    const wrapper = mount(View, { global: { plugins: [router], stubs: { ...stubs, DdnsSection: false } }, attachTo: document.body })
    await flushPromises()
    gate.release()
    await flushPromises()
    return wrapper
  }

  it('reports one field for turning IPv6 off, not the whole block', async () => {
    const wrapper = await mountWithDdns()

    const labels = wrapper.findAll('label').filter(node => node.text().startsWith('Detect IPv6'))
    expect(labels.length, 'the DDNS section did not render its IPv6 switch').toBeGreaterThan(0)
    await labels[0]!.trigger('click')
    await flushPromises()

    expect(wrapper.text()).toContain('1 field changed')
    expect(wrapper.text()).not.toContain('9 fields changed')

    await wrapper.findAll('button').find(button => button.text().includes('field changed'))!.trigger('click')
    await flushPromises()

    const list = await vi.waitFor(() => {
      const text = document.body.textContent ?? ''
      expect(text).toContain('ddns.ipv6.enabled')
      return text
    })
    for (const untouched of ['ddns.enabled', 'ddns.ttl', 'ddns.intervalMs', 'ddns.accounts', 'ddns.domains'])
      expect(list, `${untouched} was reported for a toggle that never touched it`).not.toContain(untouched)
    expect(list).not.toContain('ddns-row-')

    wrapper.unmount()
  })
})

/**
 * happy-dom lays nothing out, so this asserts the order: re-scroll while the host grows,
 * stop once it holds still or the person scrolls.
 */
describe('a section deep link follows the page as it grows', () => {
  function trackScrolls(heights: number[]) {
    const scrolled: string[] = []
    const original = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element) {
      scrolled.push(this.id)
    }
    let index = 0
    const scrollHeight = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(() => {
      const value = heights[Math.min(index, heights.length - 1)] ?? 0
      index += 1
      return value
    })
    return {
      scrolled,
      restore() {
        Element.prototype.scrollIntoView = original
        scrollHeight.mockRestore()
      },
    }
  }

  it('re-issues the scroll while the page keeps growing, then stops', async () => {
    vi.useFakeTimers()
    const tracker = trackScrolls([500, 1200, 1800, 1800, 1800])
    try {
      const wrapper = await mountPage('global', { at: '/?section=paths' })
      await flushPromises()

      expect(tracker.scrolled.length, 'the deep link must scroll at least once').toBeGreaterThan(0)
      expect(tracker.scrolled.every(id => id === 'paths'), 'it must follow the section the URL named').toBe(true)

      const afterFirst = tracker.scrolled.length
      await vi.advanceTimersByTimeAsync(150)
      await flushPromises()
      expect(tracker.scrolled.length, 'growth must be followed by another scroll').toBeGreaterThan(afterFirst)

      await vi.advanceTimersByTimeAsync(2000)
      await flushPromises()
      const settled = tracker.scrolled.length
      await vi.advanceTimersByTimeAsync(5000)
      await flushPromises()
      expect(tracker.scrolled.length, 'a settled page must not keep scrolling').toBe(settled)

      wrapper.unmount()
    }
    finally {
      tracker.restore()
      vi.useRealTimers()
    }
  })
})
