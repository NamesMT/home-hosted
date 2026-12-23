// @vitest-environment happy-dom
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import JobLogSheet from '@/components/JobLogSheet.vue'
import LogsView from '@/views/LogsView.vue'

/** An answer (or a failure) for what a person already left must not show under what they opened next. */

interface Held { resolve: (value: unknown) => void, reject: (error: Error) => void }
const state = vi.hoisted(() => ({ waiting: new Map<string, Held>() }))
const activeId = ref('one')

function held(key: string): Promise<unknown> {
  return new Promise((resolve, reject) => state.waiting.set(key, { resolve, reject }))
}
function question(key: string): Held {
  const found = state.waiting.get(key)
  if (found === undefined)
    throw new Error(`nothing asked for ${key}`)
  return found
}
async function answer(key: string, value: unknown): Promise<void> {
  question(key).resolve(value)
  await flushPromises()
}
async function fail(key: string, message: string): Promise<void> {
  question(key).reject(new Error(message))
  await flushPromises()
}

vi.mock('@/lib/api', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  listJobRuns: (job: string) => held(`runs:${job}`),
  fetchJobRun: (_job: string, run: string) => held(`run:${run}`),
  fetchLogServers: (workspace: string) => held(`servers:${workspace}`),
  fetchLogHistory: (server: string) => held(`tail:${server}`),
}))
vi.mock('@/composables/useControlPlane', () => ({ resetLogs: () => {}, unwatchLogs: () => {}, watchLogs: () => [] }))
vi.mock('@/composables/useWorkspaces', () => ({ useWorkspaces: () => ({ activeId, selected: ref(null) }) }))

let wrapper: VueWrapper | null = null
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  state.waiting.clear()
  activeId.value = 'one'
  vi.useRealTimers()
})

const run = (runId: string, outcome = 'ok') => ({ runId, outcome, trigger: 'manual', startedAt: 1000, endedAt: 2000, exitCode: 0, signal: null, error: null })
const detail = (runId: string, outcome = 'ok') => ({ run: run(runId, outcome), lines: [{ ts: 1000, stream: 'stdout', text: `output of ${runId}` }] })
const job = (id: string) => ({ id, label: id, running: false }) as never

function mountRuns(): VueWrapper {
  return mount(JobLogSheet, { props: { open: true, workspaceId: 'one', job: job('first'), now: 3000 } })
}

describe('the job runs sheet', () => {
  it('shows nothing of the last job while the next one loads', async () => {
    wrapper = mountRuns()
    await answer('runs:first', { runs: [run('a')] })
    await answer('run:a', detail('a'))
    await wrapper.setProps({ job: job('second') })

    expect(wrapper.findAll('li')).toHaveLength(0)
    await fail('runs:second', 'the job is gone')
    expect(wrapper.text()).toContain('the job is gone')
    expect(wrapper.text()).not.toContain('output of a')
  })

  it('does not leave one run\'s output under another whose output cannot be read', async () => {
    wrapper = mountRuns()
    await answer('runs:first', { runs: [run('a'), run('b')] })
    await answer('run:a', detail('a'))
    await wrapper.findAll('li button')[1]!.trigger('click')
    await fail('run:b', 'the log is gone')

    expect(wrapper.text()).toContain('the log is gone')
    expect(wrapper.text()).not.toContain('output of a')
  })

  it('ignores a late failure of the run a person already left', async () => {
    wrapper = mountRuns()
    await answer('runs:first', { runs: [run('a'), run('b')] })
    await wrapper.findAll('li button')[1]!.trigger('click')
    await answer('run:b', detail('b'))
    await fail('run:a', 'too slow')

    expect(wrapper.text()).toContain('output of b')
    expect(wrapper.text()).not.toContain('too slow')
  })

  it('drops a poll\'s error once the next poll works', async () => {
    vi.useFakeTimers()
    wrapper = mountRuns()
    await answer('runs:first', { runs: [run('a', 'running')] })
    await answer('run:a', detail('a', 'running'))
    await vi.advanceTimersByTimeAsync(2000)
    await fail('run:a', 'connection refused')
    expect(wrapper.text()).toContain('connection refused')

    await vi.advanceTimersByTimeAsync(2000)
    await answer('run:a', detail('a', 'running'))
    expect(wrapper.text()).not.toContain('connection refused')
  })
})

describe('the logs page', () => {
  const server = (serverId: string) => [{ serverId, label: `Server ${serverId}`, status: 'running', enabled: true, sizeBytes: 0, files: [] }]
  const tail = (text: string, searched: number | null = null) => ({ lines: [{ ts: 1, stream: 'stdout', text }], searched })

  it('ignores a tail of the workspace switched away from', async () => {
    wrapper = mount(LogsView)
    await answer('servers:one', server('old'))
    activeId.value = 'two'
    await flushPromises()
    await answer('tail:old', tail('line of the old workspace'))

    expect(wrapper.text()).not.toContain('line of the old workspace')
  })

  it('ignores a failed list of the workspace switched away from', async () => {
    wrapper = mount(LogsView)
    activeId.value = 'two'
    await flushPromises()
    await answer('servers:two', server('new'))
    await answer('tail:new', tail('line'))
    await fail('servers:one', 'old workspace refused')

    expect(wrapper.text()).not.toContain('old workspace refused')
  })

  it('does not count a search that ends after the switch to live', async () => {
    wrapper = mount(LogsView)
    await answer('servers:one', server('a'))
    await wrapper.get('select[title="source"]').setValue('live')
    await answer('tail:a', tail('line', 5000))

    expect(wrapper.text()).not.toContain('searched')
  })
})
