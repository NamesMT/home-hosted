// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { expect, it, vi } from 'vitest'
import JobLogSheet from '../src/components/JobLogSheet.vue'

const { waiting, asked } = vi.hoisted(() => ({ waiting: new Map<string, (value: unknown) => void>(), asked: [] as string[] }))

vi.mock('@/lib/api', async importOriginal => ({
  ...await importOriginal<typeof import('@/lib/api')>(),
  listJobRuns: (job: string) => new Promise(resolve => waiting.set(job, resolve)),
  fetchJobRun: (job: string, run: string) => {
    asked.push(`${job}/${run}`)
    return new Promise(() => {})
  },
}))

const run = (runId: string) => ({ runId, outcome: 'ok', trigger: 'manual', startedAt: 1000, endedAt: 2000, exitCode: 0, signal: null, error: null })

it('keeps the runs of the job opened last when an earlier answer is late', async () => {
  const job = (id: string) => ({ id, label: id, running: false }) as never
  const wrapper = mount(JobLogSheet, { props: { open: true, workspaceId: 'default', job: job('first'), now: 3000 } })
  await wrapper.setProps({ job: job('second') })

  waiting.get('second')!({ runs: [run('b')] })
  await flushPromises()
  waiting.get('first')!({ runs: [run('a')] })
  await flushPromises()

  expect(asked).toEqual(['second/b'])
  wrapper.unmount()
})
