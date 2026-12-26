// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'
import { t } from '../src/i18n'

/** The page reads its server from the workspace selection, mocked to one entry; heavy children are stubbed. */

/** Hoisted with the mock factories, which run before this module's own top level. */
const fixture = vi.hoisted(() => ({
  server: {
    id: 'gateway',
    workspaceId: 'default',
    bindHost: '0.0.0.0',
    url: 'http://192.168.1.20:4991',
    status: 'running',
    health: 'healthy',
    portState: 'free',
    pid: 1,
    startedAt: 1,
    exitCode: null,
    exitSignal: null,
    restarts: 0,
    maxRetries: 3,
    lastError: null,
    nextRetryAt: null,
    unhealthySince: null,
    bufferedLines: 0,
    responseMs: 1,
    resources: null,
    adopted: false,
    config: {
      id: 'gateway',
      label: null,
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
      bind: 'lan',
      onPortConflict: 'block',
      logBufferLines: 500,
    },
    history: { events: [], crashes: 0, lastCrashAt: null, uptimeRatio: 1, restarts: 0 },
  },
}))

vi.mock('@/lib/api', () => ({ logDownloadUrl: () => '/api/x', fetchServerUsage: async () => null }))
vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: computed(() => 'default'),
    serverById: () => fixture.server,
    seriesOf: () => ({ cpu: [], rss: [], probe: [], ts: [] }),
    select: () => {},
    removeServer: async () => {},
    setEnabled: async () => {},
    setAutostart: async () => {},
    setBind: async () => {},
    clearLogs: async () => {},
    freePort: async () => {},
  }),
}))
vi.mock('@/composables/useControlPlane', () => ({
  /** The page reads `host` for the CPU chart's ceiling, so the stub must declare it. */
  useControlPlane: () => ({
    appState: ref(null),
    workspaces: computed(() => []),
    host: computed(() => null),
    now: ref(1),
  }),
  useServerLogs: () => ({ lines: () => [], version: ref(0) }),
}))

function atPage(url: string): void {
  (window as unknown as { happyDOM: { setURL: (value: string) => void } }).happyDOM.setURL(url)
}

async function mountDetail() {
  const View = (await import('../src/views/ServerDetailView.vue')).default
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [{ path: '/:p(.*)', component: { template: '<div />' } }],
  })
  await router.push('/servers/gateway')
  await router.isReady()

  const wrapper = mount(View, {
    global: {
      plugins: [router],
      stubs: {
        LogViewer: true,
        ServerConfigEditor: true,
        RouterLink: { template: '<a><slot /></a>' },
        // `Tip` renders a reka-ui tooltip, which needs a provider the test does not mount.
        Tip: { template: '<span><slot /></span>' },
      },
    },
  })
  const link = wrapper.findAll('a').find(node => node.attributes('target') === '_blank')
  if (!link)
    throw new Error('the detail page rendered no external link')
  return link
}

afterEach(() => atPage('http://localhost:4999/'))

describe('the stock detail page link', () => {
  it('uses the hostname the page was reached at, keeping the server’s port', async () => {
    atPage('http://evox1.isthe.top:4999/w/default/servers/gateway')
    const link = await mountDetail()

    expect(link.attributes('href')).toBe('http://evox1.isthe.top:4991')
    expect(link.text()).toBe('http://evox1.isthe.top:4991')
  })

  it('keeps the LAN address when the viewer is on the machine', async () => {
    atPage('http://localhost:4999/')
    expect((await mountDetail()).attributes('href')).toBe('http://192.168.1.20:4991')
  })
})

/** Mounted rather than scanned: the sentence depends on `config.enabled`. */
describe('the stock detail page explains a disabled entry', () => {
  afterEach(() => {
    fixture.server.config.enabled = true
  })

  async function mountWith(enabled: boolean) {
    fixture.server.config.enabled = enabled
    const View = (await import('../src/views/ServerDetailView.vue')).default
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/:p(.*)', component: { template: '<div />' } }],
    })
    await router.push('/servers/gateway')
    await router.isReady()
    return mount(View, {
      global: {
        plugins: [router],
        stubs: {
          LogViewer: true,
          ServerConfigEditor: true,
          RouterLink: { template: '<a><slot /></a>' },
          Tip: { template: '<span><slot /></span>' },
        },
      },
    })
  }

  it('says why Start and Restart are refused, and where to change it', async () => {
    const wrapper = await mountWith(false)
    const note = wrapper.text()
    expect(note).toContain(t('views.serverDetail.disabledNote'))
  })

  it('does not say it for a normal entry', async () => {
    const wrapper = await mountWith(true)
    expect(wrapper.text()).not.toContain(t('views.serverDetail.disabledNote'))
  })
})
