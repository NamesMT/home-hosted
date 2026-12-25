// @vitest-environment happy-dom
import type { ServerConfig, ServerView } from '@shared/contracts'
import { serverSchema } from '@shared/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ServerCard from '../src/components/server/ServerCard.vue'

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
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ message: 'step 2 exited with code 1', code: 'DEPLOY_FAILED', ...(detail === undefined ? {} : { detail }) }), { status: 409 }))
  const card = mount(ServerCard, {
    props: { server, workspaceId: 'default', series: undefined, now: 2000 },
    global: { stubs: { RouterLink: { template: '<a><slot /></a>' }, Tip: { template: '<span><slot /></span>' } } },
  })
  await card.findAll('button').find(button => button.text() === 'Deploy')!.trigger('click')
  await flushPromises()
  return card.text()
}

describe('a failed deploy on the card', () => {
  const step = { step: 2, steps: 3, command: 'pnpm build', exitCode: 1 }

  it('shows the step\'s command and last lines', async () => {
    const text = await deployed({ ...step, output: ['the reason'] })
    expect(text).toContain('step 2 exited with code 1')
    expect(text).toContain('pnpm build')
    expect(text).toContain('the reason')
  })

  it('says when the lines were left out, and still reads an older panel\'s refusal', async () => {
    expect(await deployed({ ...step, outputHidden: true })).toContain('may not read this server\'s logs')
    expect(await deployed()).toContain('step 2 exited with code 1')
  })
})
