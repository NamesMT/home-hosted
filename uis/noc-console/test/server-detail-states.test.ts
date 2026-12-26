// @vitest-environment happy-dom
import type { ServerConfig, ServerView } from '@shared/contracts'
import { serverSchema } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'

// The usage pane reads the panel as it mounts; there is none here.
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/api')>(), fetchServerUsage: async () => null }))

/** The states the detail pane and the row must read right: running, crashed, disabled, portless, blocked. */
class FakeEventSource {
  addEventListener(): void {}
  close(): void {}
}

beforeEach(() => vi.stubGlobal('EventSource', FakeEventSource))
afterEach(() => vi.unstubAllGlobals())

function entry(over: Record<string, unknown> = {}, config: Record<string, unknown> = {}): ServerView {
  return {
    id: 'api',
    workspaceId: 'default',
    bindHost: '127.0.0.1',
    url: null,
    status: 'running',
    health: 'healthy',
    portState: 'in-use',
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
    config: serverSchema({ id: 'api', command: 'node', args: [], port: 4991, ...config }) as ServerConfig,
    history: { events: [], crashes: 0, lastCrashAt: null, uptimeRatio: 1, restarts: 0 },
    ...over,
  } as unknown as ServerView
}

async function router() {
  const instance = createRouter({ history: createMemoryHistory(), routes: [{ path: '/:p(.*)', component: { template: '<div />' } }] })
  await instance.push('/')
  await instance.isReady()
  return instance
}

async function mountDetail(server: ServerView) {
  const ServerDetail = (await import('../src/components/ServerDetail.vue')).default
  return mount(ServerDetail, {
    props: { server, workspaceId: 'default', now: 1 },
    global: { plugins: [await router()] },
  })
}

function button(wrapper: Awaited<ReturnType<typeof mountDetail>>, label: RegExp) {
  return wrapper.findAll('button').find(node => label.test(node.text()))
}

function portCell(wrapper: Awaited<ReturnType<typeof mountDetail>>): string {
  return wrapper.findAll('.metric').find(node => node.find('.metric__k').text() === 'port')!.find('.metric__sub').text()
}

describe('the server detail pane', () => {
  it('refuses Start on a running server, like stock', async () => {
    const wrapper = await mountDetail(entry())
    expect(button(wrapper, /^start/)!.attributes('disabled'), 'start is offered on a running server').toBeDefined()
    expect(portCell(wrapper), 'its own listener reads as a conflict').toBe('listening')
    wrapper.unmount()
  })

  it('reads "no port" for an entry without one', async () => {
    const wrapper = await mountDetail(entry({ status: 'stopped', portState: 'unknown', pid: null }, { port: null }))
    expect(portCell(wrapper)).toBe('no port')
    expect(button(wrapper, /^start/)!.attributes('disabled')).toBeUndefined()
    wrapper.unmount()
  })

  it('quotes a crash\'s stderr and offers a way to the output', async () => {
    const wrapper = await mountDetail(entry({
      status: 'crashed',
      pid: null,
      portState: 'free',
      lastError: 'gave up after 3 retries (code 1)',
      lastStderr: ['Error: boom: missing env DATABASE_URL', 'Node.js v24.4.0'],
    }))
    expect(wrapper.find('.crash-lines').text()).toBe('Error: boom: missing env DATABASE_URL')
    expect(button(wrapper, /jump to output/)).toBeDefined()
    wrapper.unmount()
  })

  it('marks a disabled entry and offers enable beside the reason', async () => {
    const wrapper = await mountDetail(entry({ status: 'stopped', pid: null, portState: 'free' }, { enabled: false }))
    expect(wrapper.find('.chip').element.parentElement!.textContent).toContain('disabled')
    expect(button(wrapper, /^enable$/), 'enable is only a checkbox further down').toBeDefined()
    wrapper.unmount()
  })

  it('offers to free a blocked port behind a confirmation that names the cost', async () => {
    const wrapper = await mountDetail(entry({ status: 'conflict', pid: null, lastError: 'port 4991 is in use' }))
    const free = button(wrapper, /free port 4991/)
    expect(free, 'noc-console has no free-port action').toBeDefined()
    await free!.trigger('click')
    expect(wrapper.text()).toContain('Ends whatever process holds the port')
    wrapper.unmount()
  })
})

describe('the server list row actions', () => {
  it('names each one for assistive tech and gates start like the pane', async () => {
    const ServerList = (await import('../src/components/ServerList.vue')).default
    const wrapper = mount(ServerList, {
      props: { servers: [entry()], total: 1, workspaceId: 'default', configPath: null },
      global: { plugins: [await router()] },
    })
    const actions = wrapper.findAll('.rowbtns button')
    expect(actions.map(node => node.attributes('aria-label'))).toEqual(['start api', 'stop api', 'restart api', 'edit api'])
    expect(actions[0]!.attributes('disabled'), 'start is offered on a running row').toBeDefined()
    wrapper.unmount()
  })
})
