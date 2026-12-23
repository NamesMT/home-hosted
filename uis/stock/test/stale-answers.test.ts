// @vitest-environment happy-dom
import type { VueWrapper } from '@vue/test-utils'
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ref } from 'vue'
import JobRunsModal from '@/components/job/JobRunsModal.vue'
import LogsView from '@/views/LogsView.vue'

/** A slow answer to an earlier question must not land under the newer one. */

const state = vi.hoisted(() => ({ waiting: new Map<string, (value: unknown) => void>() }))
const activeId = ref('one')

function held(key: string): Promise<unknown> {
  return new Promise(resolve => state.waiting.set(key, resolve))
}
async function answer(key: string, value: unknown): Promise<void> {
  const resolve = state.waiting.get(key)
  if (resolve === undefined)
    throw new Error(`nothing asked for ${key}`)
  resolve(value)
  await flushPromises()
}

vi.mock('@/lib/api', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  listJobRuns: (job: string) => held(`runs:${job}`),
  fetchJobRun: (_job: string, run: string) => held(`run:${run}`),
  fetchLogServers: (workspace: string) => held(`servers:${workspace}`),
  fetchLogHistory: (server: string) => held(`tail:${server}`),
}))
vi.mock('@/composables/useControlPlane', () => ({ useServerLogs: () => ({ lines: () => [], version: ref(0) }) }))
vi.mock('@/composables/useWorkspaces', () => ({ useWorkspaces: () => ({ activeId, workspaces: ref([]), selected: ref(null) }) }))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  RouterLink: { template: '<a><slot /></a>' },
}))

let wrapper: VueWrapper | null = null
afterEach(() => {
  wrapper?.unmount()
  wrapper = null
  state.waiting.clear()
  activeId.value = 'one'
})

const run = (runId: string) => ({ runId, outcome: 'ok', trigger: 'manual', startedAt: 1000, endedAt: 2000, exitCode: 0, signal: null, error: null })
const detail = (runId: string) => ({ run: run(runId), lines: [{ ts: 1000, stream: 'stdout', text: `output of ${runId}` }] })

function mountRuns(): VueWrapper {
  return mount(JobRunsModal, {
    props: { open: true, jobId: 'first', workspaceId: 'one', revision: '', now: 3000 },
    global: { stubs: { Modal: { template: '<div><slot /></div>' } } },
  })
}

describe('the job runs dialog', () => {
  it('keeps the output of the run picked last', async () => {
    wrapper = mountRuns()
    await answer('runs:first', { runs: [run('a'), run('b')] })
    await wrapper.findAll('li button')[1]!.trigger('click')

    await answer('run:b', detail('b'))
    await answer('run:a', detail('a'))

    expect(wrapper.find('pre').text()).toContain('output of b')
  })

  it('keeps the runs of the job opened last', async () => {
    wrapper = mountRuns()
    await wrapper.setProps({ jobId: 'second' })

    await answer('runs:second', { runs: [run('b')] })
    await answer('runs:first', { runs: [run('a')] })

    expect(wrapper.findAll('li')).toHaveLength(1)
    expect(wrapper.text()).toContain('b')
    expect(state.waiting.has('run:a')).toBe(false)
  })
})

describe('the logs page', () => {
  const server = (serverId: string) => [{ serverId, label: `Server ${serverId}`, status: 'running', enabled: true, sizeBytes: 0, files: [] }]

  it('keeps the servers of the workspace switched to last', async () => {
    wrapper = mount(LogsView, { global: { stubs: { Tip: { template: '<span><slot /></span>' } } } })
    activeId.value = 'two'
    await flushPromises()

    await answer('servers:two', server('new'))
    await answer('servers:one', server('old'))

    expect(wrapper.text()).toContain('Server new')
    expect(wrapper.text()).not.toContain('Server old')
  })
})
