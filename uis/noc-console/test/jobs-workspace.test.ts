// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, ref } from 'vue'

/**
 * Every job call names the page's workspace. A job id is unique only inside its workspace, so a call
 * that leaves it out reaches another workspace's job of the same id — the secret block and the log
 * sheet both did. The page is on `staging` while the shell has `default` selected.
 */
const calls: Array<{ name: string, args: unknown[] }> = []
function record(name: string, answer: unknown = { ok: true }) {
  return async (...args: unknown[]) => {
    calls.push({ name, args })
    return answer
  }
}

const JOB = {
  id: 'nightly',
  enabled: true,
  command: 'true',
  args: [],
  schedule: '0 3 * * *',
  running: false,
  secretEnv: ['TOKEN'],
  secretEnvSet: [],
  last: { runId: 'r1', outcome: 'failed', exitCode: 2, signal: null, startedAt: 1, endedAt: 2, durationMs: 1 },
}
const RUN = { runId: 'r1', trigger: 'manual', startedAt: 1, endedAt: 2, outcome: 'failed', exitCode: 2, signal: null }
const workspaces = ref([
  { id: 'default', jobs: [] },
  { id: 'staging', jobs: [JOB] },
])

vi.mock('@/lib/api', () => ({
  listJobs: record('listJobs', { jobs: [] }),
  runJob: record('runJob', { runId: 'r2' }),
  stopJob: record('stopJob', { ok: true, stopped: true }),
  updateJob: record('updateJob', { job: JOB }),
  deleteJob: record('deleteJob'),
  createJob: record('createJob', { job: JOB }),
  setJobSecrets: record('setJobSecrets'),
  listJobRuns: record('listJobRuns', { runs: [RUN] }),
  fetchJobRun: record('fetchJobRun', { run: RUN, lines: [] }),
}))
vi.mock('@/composables/useControlPlane', () => ({
  useControlPlane: () => ({ workspaces: computed(() => workspaces.value), now: computed(() => 10_000) }),
}))
vi.mock('@/composables/useUi', () => ({ flash: () => {} }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: { workspaceId: 'staging' } }) }))

beforeEach(() => {
  calls.length = 0
})

async function mountPage() {
  const JobsView = (await import('../src/views/JobsView.vue')).default
  const wrapper = mount(JobsView, { attachTo: document.body })
  await flushPromises()
  return wrapper
}

function button(wrapper: Awaited<ReturnType<typeof mountPage>>, text: string) {
  const found = wrapper.findAll('button').find(node => node.text() === text)
  expect(found, `a "${text}" button`).toBeDefined()
  return found!
}

describe('the jobs page', () => {
  it('shows the live rows from the state frame, with a failed run reading as a failure', async () => {
    const wrapper = await mountPage()
    expect(wrapper.text()).toContain('nightly')
    expect(wrapper.find('.chip--danger').text()).toBe('failed')
    expect(calls.filter(call => call.name === 'listJobs'), 'the frame carries the rows').toEqual([])
    wrapper.unmount()
  })

  it('names the page\'s workspace on every job call', async () => {
    const wrapper = await mountPage()
    await button(wrapper, 'run now').trigger('click')
    await flushPromises()

    await button(wrapper, 'runs').trigger('click')
    await flushPromises()
    await button(wrapper, 'close').trigger('click')

    await button(wrapper, 'edit').trigger('click')
    await flushPromises()
    const secret = document.body.querySelector<HTMLInputElement>('input[aria-label="TOKEN"]')!
    secret.value = 'hunter2'
    secret.dispatchEvent(new Event('input'))
    await flushPromises()
    const save = [...document.body.querySelectorAll('button')].find(node => node.textContent?.trim() === 'save' && node.type === 'button')!
    save.click()
    await flushPromises()

    const seen = new Set(calls.map(call => call.name))
    for (const name of ['runJob', 'listJobRuns', 'fetchJobRun', 'setJobSecrets'])
      expect(seen, `${name} was called`).toContain(name)
    for (const call of calls)
      expect(call.args.at(-1), `${call.name} must name the workspace`).toBe('staging')
    wrapper.unmount()
  })
})
