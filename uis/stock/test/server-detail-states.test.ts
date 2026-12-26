// @vitest-environment happy-dom
import { serverSchema } from '@shared/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, defineComponent, h, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

/** The detail page's states a person reads first: a crash's cause, a disabled entry, the port word. */
const fixture = vi.hoisted(() => ({
  server: {} as Record<string, unknown>,
  enabledCalls: [] as Array<[string, boolean]>,
}))

function baseServer(overrides: Record<string, unknown> = {}, config: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'api',
    workspaceId: 'default',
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
    config: {
      id: 'api',
      label: 'API',
      enabled: true,
      autostart: false,
      persistent: false,
      command: 'node',
      args: [],
      cwd: '.',
      env: {},
      dataEnvs: {},
      envFile: null,
      port: 4991,
      bind: 'local',
      onPortConflict: 'block',
      logBufferLines: 500,
      resources: { maxRssBytes: 0 },
      health: { enabled: false },
      restart: { enabled: true, maxRetries: 3, factor: 2 },
      stop: { signal: 'SIGTERM', graceMs: 5000 },
      bootstrap: null,
      backupPaths: [],
      dependsOn: [],
      ...config,
    },
    history: { events: [], crashes: 0, lastCrashAt: null, uptimeRatio: 1, restarts: 0 },
    ...overrides,
  }
}

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    // The usage panel reads the panel as it mounts; there is none here.
    fetchServerUsage: async () => null,
    fetchLogServers: async () => [{ serverId: 'api', label: 'API', status: 'stopped', enabled: true, sizeBytes: 7, files: [{ name: 'api.log', sizeBytes: 7 }] }],
  }
})
vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: computed(() => 'default'),
    serverById: () => fixture.server,
    seriesOf: () => ({ cpu: [], rss: [], probe: [], ts: [] }),
    select: () => {},
    removeServer: async () => {},
    setEnabled: async (id: string, enabled: boolean) => {
      fixture.enabledCalls.push([id, enabled])
    },
    setAutostart: async () => {},
    setBind: async () => {},
    clearLogs: async () => {},
    freePort: async () => {},
  }),
}))
vi.mock('@/composables/useControlPlane', () => ({
  useControlPlane: () => ({
    appState: ref(null),
    workspaces: computed(() => []),
    host: computed(() => null),
    now: ref(1),
    refresh: async () => {},
  }),
  useServerLogs: () => ({ lines: () => [], version: ref(0) }),
}))

/** An editor that always holds unsaved edits, exposing what the real one exposes. */
const DirtyEditor = defineComponent({
  emits: ['saved', 'cancel'],
  setup(_props, { expose }) {
    expose({ isDirty: () => true })
    return () => h('div', { class: 'editor-stub' })
  },
})

async function mountDetail(stubs: Record<string, unknown> = { ServerConfigEditor: DirtyEditor }) {
  const View = (await import('../src/views/ServerDetailView.vue')).default
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/w/:workspaceId/servers/:id', component: { template: '<div />' } },
      { path: '/elsewhere', component: { template: '<div />' } },
    ],
  })
  await router.push('/w/default/servers/api')
  await router.isReady()
  const wrapper = mount(View, {
    attachTo: document.body,
    global: {
      plugins: [router],
      stubs: {
        ...stubs,
        RouterLink: { template: '<a><slot /></a>' },
        Tip: { template: '<span><slot /></span>' },
      },
    },
  })
  await flushPromises()
  return { wrapper, router }
}

afterEach(() => {
  fixture.enabledCalls.length = 0
  document.body.innerHTML = ''
})

function statValue(wrapper: Awaited<ReturnType<typeof mountDetail>>['wrapper'], label: string): string | undefined {
  const row = wrapper.findAll('dl div').find(node => node.find('dt').text() === label)
  return row?.find('dd').text()
}

describe('the crash banner', () => {
  it('quotes the failed run\'s stderr beside the summary, with a way to the output', async () => {
    fixture.server = baseServer({
      status: 'crashed',
      lastError: 'gave up after 3 retries (code 1)',
      lastStderr: ['Error: boom: missing env DATABASE_URL', '    at main (/srv/app.js:1:1)', 'Node.js v24.4.0'],
    })
    const { wrapper } = await mountDetail()

    expect(wrapper.text()).toContain('gave up after 3 retries (code 1)')
    expect(wrapper.find('pre').text(), 'the cause is buried in the log again').toBe('Error: boom: missing env DATABASE_URL')
    expect(wrapper.findAll('button').some(node => node.text() === 'Jump to output')).toBe(true)
    wrapper.unmount()
  })
})

describe('a disabled entry', () => {
  it('says so in the header and offers Enable where the reason is given', async () => {
    fixture.server = baseServer({}, { enabled: false })
    const { wrapper } = await mountDetail()

    const header = wrapper.find('header')
    expect(header.text(), 'the header reads only "Stopped"').toContain('Disabled')
    const enable = wrapper.findAll('button').find(node => node.text().includes('Enable server'))
    expect(enable, 'Enable lives only in the overflow menu').toBeDefined()
    await enable!.trigger('click')
    expect(fixture.enabledCalls).toEqual([['api', true]])
    wrapper.unmount()
  })
})

describe('the port reading', () => {
  it('reads "no port" for an entry without one, not "unknown"', async () => {
    fixture.server = baseServer({ portState: 'unknown' }, { port: null })
    const { wrapper } = await mountDetail()
    expect(statValue(wrapper, 'Port state')).toBe('no port')
    wrapper.unmount()
  })

  it('reads "listening" for the entry\'s own process, not "in use"', async () => {
    fixture.server = baseServer({ status: 'running', portState: 'in-use', pid: 42, startedAt: 1 })
    const { wrapper } = await mountDetail()
    expect(statValue(wrapper, 'Port state')).toBe('listening')
    wrapper.unmount()
  })
})

describe('the section switcher and the download link', () => {
  it('is a tab list whose tabs control their panel', async () => {
    fixture.server = baseServer()
    const { wrapper } = await mountDetail()

    const list = wrapper.find('[role="tablist"]')
    expect(list.exists(), 'Live output / Configuration / History is not a tab list').toBe(true)
    const tabs = list.findAll('[role="tab"]')
    expect(tabs.map(tab => tab.attributes('aria-selected'))).toEqual(['true', 'false', 'false'])
    const panel = wrapper.find(`#${tabs[0]!.attributes('aria-controls')}`)
    expect(panel.attributes('role')).toBe('tabpanel')
    wrapper.unmount()
  })

  it('gives the download link its own accessible name, with no button inside it', async () => {
    fixture.server = baseServer()
    const { wrapper } = await mountDetail()
    const link = wrapper.findAll('a').find(node => (node.attributes('href') ?? '').includes('/download'))!
    expect(link.attributes('aria-label')).toBe('Download the log file')
    expect(link.find('button').exists()).toBe(false)
    wrapper.unmount()
  })
})

describe('unsaved edits in the config editor', () => {
  it('asks before closing the editor, and keeps it when the person keeps editing', async () => {
    fixture.server = baseServer()
    const { wrapper } = await mountDetail()

    const editButton = () => wrapper.findAll('button').find(node => /^(?:Edit|Close editor)$/.test(node.text()))!
    await editButton().trigger('click')
    await flushPromises()
    expect(wrapper.find('.editor-stub').exists()).toBe(true)

    await editButton().trigger('click')
    await flushPromises()
    expect(document.body.textContent, 'closing a dirty editor did not ask').toContain('Discard unsaved changes?')
    expect(wrapper.find('.editor-stub').exists()).toBe(true)

    const keep = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Keep editing')!
    keep.click()
    await flushPromises()
    expect(wrapper.find('.editor-stub').exists(), 'keep editing closed the editor anyway').toBe(true)

    await editButton().trigger('click')
    await flushPromises()
    const discard = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === 'Discard changes')!
    discard.click()
    await flushPromises()
    expect(wrapper.find('.editor-stub').exists()).toBe(false)
    wrapper.unmount()
  })

  it('holds a route change until the person chooses', async () => {
    fixture.server = baseServer()
    // A leave guard only exists for a component the router rendered, so this one goes through `RouterView`.
    const View = (await import('../src/views/ServerDetailView.vue')).default
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/w/:workspaceId/servers/:id', component: View },
        { path: '/elsewhere', component: { template: '<div />' } },
      ],
    })
    await router.push('/w/default/servers/api')
    await router.isReady()
    const wrapper = mount({ template: '<RouterView />' }, {
      attachTo: document.body,
      global: {
        plugins: [router],
        stubs: { ServerConfigEditor: DirtyEditor, RouterLink: { template: '<a><slot /></a>' }, Tip: { template: '<span><slot /></span>' } },
      },
    })
    await flushPromises()
    await wrapper.findAll('button').find(node => node.text() === 'Edit')!.trigger('click')
    await flushPromises()

    void router.push('/elsewhere')
    await flushPromises()
    expect(router.currentRoute.value.path, 'navigating away dropped the edits silently').toBe('/w/default/servers/api')
    expect(document.body.textContent).toContain('Discard unsaved changes?')
    wrapper.unmount()
  })
})

describe('a secret stored while the config form is open', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps the form with its other edits, and says a restart is needed', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })))
    fixture.server = baseServer({ status: 'running', pid: 4242, config: serverSchema({ id: 'api', label: 'API', command: 'node', secretEnv: ['API_KEY'] }) })
    // The real editor: only the page decides whether it stays open.
    const { wrapper } = await mountDetail({})
    await wrapper.findAll('button').find(node => node.text() === 'Edit')!.trigger('click')
    const command = () => wrapper.findAll('input').find(node => node.element.value.startsWith('node'))
    await command()!.setValue('node-edited')

    const box = wrapper.get('input[aria-label="API_KEY"]')
    await box.setValue('v')
    await box.trigger('keydown', { key: 'Enter' })
    await flushPromises()

    expect(wrapper.text()).toContain('API_KEY was stored')
    expect(wrapper.text()).toContain('until you restart')
    expect(command()?.element.value).toBe('node-edited')
    wrapper.unmount()
  })
})
