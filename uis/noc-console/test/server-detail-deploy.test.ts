// @vitest-environment happy-dom
import type { ServerConfig, ServerView } from '@shared/contracts'
import { serverSchema } from '@shared/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createMemoryHistory, createRouter } from 'vue-router'
import ServerDetail from '../src/components/ServerDetail.vue'

// The usage pane reads the panel as it mounts; there is none here.
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/api')>(), fetchServerUsage: async () => null }))

const deploy = { steps: [{ command: 'pnpm', args: ['build'] }] }
const server = {
  id: 'web',
  workspaceId: 'default',
  bindHost: '127.0.0.1',
  url: null,
  status: 'running',
  health: 'healthy',
  portState: 'free',
  pid: 1,
  startedAt: 1000,
  lastError: null,
  nextRetryAt: null,
  unhealthySince: null,
  resources: null,
  deploy: { running: false },
  config: serverSchema({ id: 'web', command: 'node', deploy }) as ServerConfig,
  history: { events: [], crashes: 0, lastCrashAt: null, uptimeRatio: 1, restarts: 0 },
} as unknown as ServerView

afterEach(() => {
  vi.unstubAllGlobals()
})

async function deployed(detail?: Record<string, unknown>): Promise<string> {
  vi.stubGlobal('EventSource', class {
    addEventListener(): void {}
    close(): void {}
  })
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ message: 'step 2 exited with code 1', code: 'DEPLOY_FAILED', ...(detail === undefined ? {} : { detail }) }), { status: 409 }))
  const view = mount(ServerDetail, {
    props: { server, workspaceId: 'default', now: 2000 },
    global: { plugins: [createRouter({ history: createMemoryHistory(), routes: [{ path: '/', component: { template: '<div />' } }] })] },
  })
  await view.findAll('button').find(button => button.text() === 'deploy')!.trigger('click')
  await flushPromises()
  return view.text()
}

describe('a failed deploy in the detail view', () => {
  const step = { step: 2, steps: 3, command: 'pnpm build', exitCode: 1 }

  it('shows the step\'s command and last lines', async () => {
    const text = await deployed({ ...step, output: ['the reason'] })
    expect(text).toContain('step 2 exited with code 1')
    expect(text).toContain('pnpm build')
    expect(text).toContain('the reason')
  })

  it('still reads an older panel\'s refusal', async () => {
    expect(await deployed()).toContain('step 2 exited with code 1')
  })
})
