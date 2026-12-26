// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'
import { createMemoryHistory, createRouter } from 'vue-router'

/** Mounted rather than helper-tested: the defect was the page consulting the wrong signal. */
const fixture = vi.hoisted(() => ({
  files: [] as Array<{ name: string, sizeBytes: number }>,
  /** The in-memory buffer size the old gate read. Non-zero on purpose: it is not the signal. */
  logBufferLines: 500,
  fetchCalls: [] as string[],
}))

vi.mock('@/lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/api')>()
  return {
    ...actual,
    // The usage panel reads the panel as it mounts; there is none here.
    fetchServerUsage: async () => null,
    fetchLogServers: async (workspace: string) => {
      fixture.fetchCalls.push(workspace)
      return [{
        serverId: 'gateway',
        label: 'Gateway',
        status: 'stopped',
        enabled: true,
        sizeBytes: fixture.files.reduce((sum, file) => sum + file.sizeBytes, 0),
        files: fixture.files,
      }]
    },
  }
})
vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: computed(() => 'default'),
    serverById: () => ({
      id: 'gateway',
      workspaceId: 'default',
      bindHost: '127.0.0.1',
      url: 'http://127.0.0.1:4991',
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
      adopted: false,
      config: {
        id: 'gateway',
        label: 'Gateway',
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
        logBufferLines: fixture.logBufferLines,
      },
      history: { events: [], crashes: 0, lastCrashAt: null, uptimeRatio: 1, restarts: 0 },
    }),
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
  useControlPlane: () => ({
    appState: ref(null),
    workspaces: computed(() => []),
    host: computed(() => null),
    now: ref(1),
  }),
  useServerLogs: () => ({ lines: () => [], version: ref(0) }),
}))

async function mountDetail() {
  const View = (await import('../src/views/ServerDetailView.vue')).default
  const router = createRouter({
    history: createMemoryHistory(),
    // The page reads `route.params.id`, so the route must carry one.
    routes: [{ path: '/w/:workspaceId/servers/:id', component: { template: '<div />' } }],
  })
  await router.push('/w/default/servers/gateway')
  await router.isReady()
  const wrapper = mount(View, {
    global: {
      plugins: [router],
      stubs: {
        // The real viewer turns the prop into the link, so it is not stubbed.
        ServerConfigEditor: true,
        RouterLink: { template: '<a><slot /></a>' },
        Tip: { template: '<span><slot /></span>' },
      },
    },
  })
  await flushPromises()
  return wrapper
}

afterEach(() => {
  fixture.files = []
  fixture.logBufferLines = 500
  fixture.fetchCalls.length = 0
})

describe('the detail page log download', () => {
  it('does not render the LogViewer’s download when the panel holds no file', async () => {
    fixture.files = []
    const wrapper = await mountDetail()

    expect(
      wrapper.findAll('a').find(node => (node.attributes('href') ?? '').includes('/download')),
      'no file on disk means no download link',
    ).toBeUndefined()
    expect(fixture.fetchCalls.length, 'the page must ask the panel what exists').toBeGreaterThan(0)

    wrapper.unmount()
  })

  it('names the listed file when one exists', async () => {
    fixture.files = [{ name: 'gateway.log', sizeBytes: 7 }]
    const wrapper = await mountDetail()

    const link = wrapper.findAll('a').find(node => (node.attributes('href') ?? '').includes('/download'))
    expect(link, 'a listed file must be downloadable').toBeDefined()
    expect(link!.attributes('href')).toContain('file=gateway.log')
    expect(link!.attributes('download')).toBe('gateway.log')

    wrapper.unmount()
  })

  it('keeps the gate about disk, not the in-memory buffer', async () => {
    fixture.logBufferLines = 0
    fixture.files = [{ name: 'gateway.log', sizeBytes: 7 }]
    const wrapper = await mountDetail()
    const link = wrapper.findAll('a').find(node => (node.attributes('href') ?? '').includes('/download'))
    expect(link, 'the gate is about disk, not the in-memory buffer').toBeDefined()
    wrapper.unmount()
  })
})
