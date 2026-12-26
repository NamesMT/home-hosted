// @vitest-environment happy-dom
import type { ServerConfig, ServerView } from '@shared/contracts'
import { serverSchema } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ServerCard from '../src/components/server/ServerCard.vue'

/** An older panel can leave `unhealthySince` set, so the UI gates the duration on the verdict it shows. */

function entry(over: Partial<ServerView> = {}): ServerView {
  return {
    id: 'gateway',
    workspaceId: 'default',
    bindHost: '0.0.0.0',
    url: null,
    status: 'running',
    health: 'healthy',
    portState: 'free',
    pid: 1,
    startedAt: 1000,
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
    config: serverSchema({ id: 'gateway', command: 'node', args: [], port: 4991, bind: 'lan' }) as ServerConfig,
    history: { events: [], crashes: 0, lastCrashAt: null, uptimeRatio: 1, restarts: 0 },
    ...over,
  } as unknown as ServerView
}

function render(over: Partial<ServerView>): string {
  return mount(ServerCard, {
    props: { server: entry(over), workspaceId: 'default', series: undefined, now: 1000 + 180_000 },
    global: {
      stubs: {
        RouterLink: { template: '<a><slot /></a>' },
        Tip: { template: '<span><slot /></span>' },
      },
    },
  }).text()
}

describe('the card’s unhealthy duration', () => {
  it('shows how long a running entry has been unhealthy', () => {
    const text = render({ status: 'running', health: 'unhealthy', unhealthySince: 1000 })
    expect(text, 'a live unhealthy entry must state its duration').toContain('3m')
  })

  it('says nothing about a duration once the process is gone', () => {
    const text = render({ status: 'crashed', health: 'unknown', unhealthySince: 1000 })
    expect(text, 'a card that says nothing is probed must not count a probe failure').not.toContain('Unhealthy for')
  })
})

describe('the card’s live readings', () => {
  const stale = {
    status: 'stopped' as const,
    responseMs: 2,
    resources: { cpuPercent: 0.2, rssBytes: 64_241_664, processes: 1, sampledAt: 1000 },
  }

  it('shows the numbers of a running process', () => {
    const text = render({ status: 'running', responseMs: 2, resources: stale.resources })
    expect(text, 'a running entry must state its probe latency').toContain('2 ms')
    expect(text, 'and its RSS').toContain('64.2 MB')
  })

  it('drops the numbers once the process is gone', () => {
    const text = render(stale)
    expect(text, 'a stopped entry must not print a probe latency').not.toContain('2 ms')
    expect(text, 'a stopped entry must not print an RSS reading').not.toContain('64.2 MB')
    expect(text, 'a stopped entry must not print a live process count').not.toMatch(/Processes\s+1/)
  })
})

describe('the card of a server that waits for a visit', () => {
  it('says it is asleep once stopped', () => {
    const config = serverSchema({ id: 'gateway', command: 'node', port: 4991, onDemand: {} }) as ServerConfig
    expect(render({ status: 'stopped', config })).toContain('asleep')
    expect(render({ status: 'running', config })).not.toContain('asleep')
  })
})
