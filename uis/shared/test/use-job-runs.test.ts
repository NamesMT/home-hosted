import type { JobRunDetail } from '@shared/contracts'
import type { EffectScope } from 'vue'
import { useJobRuns } from '@ui-shared/useJobRuns'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { effectScope, nextTick, reactive } from 'vue'

const run = (runId: string, outcome = 'ok') => ({ runId, outcome, trigger: 'manual', startedAt: 1, endedAt: null, exitCode: null, signal: null, error: null }) as never
const detail = (runId: string, text: string, outcome = 'ok') => ({ run: run(runId, outcome), lines: [{ ts: 1, stream: 'stdout', text }] }) as JobRunDetail

let scope: EffectScope
beforeEach(() => {
  vi.useFakeTimers()
  scope = effectScope()
})
afterEach(() => {
  scope.stop()
  vi.useRealTimers()
})
const settle = () => vi.advanceTimersByTimeAsync(0)

function setup(fetchJobRun: (jobId: string, runId: string, workspaceId: string | null) => Promise<JobRunDetail>, outcome = 'ok') {
  const shown = reactive({ open: true, workspaceId: 'one', jobId: 'job', revision: '' })
  const runs = scope.run(() => useJobRuns({
    open: () => shown.open,
    workspaceId: () => shown.workspaceId,
    jobId: () => shown.jobId,
    revision: () => shown.revision,
    listJobRuns: async () => ({ runs: [run('r', outcome)] }),
    fetchJobRun,
  }))!
  return { shown, runs }
}

it('tells the same job id in two workspaces apart', async () => {
  const waiting: Array<{ workspace: string | null, resolve: (value: JobRunDetail) => void }> = []
  const { shown, runs } = setup((_job, _run, workspace) => new Promise(resolve => waiting.push({ workspace, resolve })))
  await settle()
  shown.workspaceId = 'two'
  await settle()
  waiting.find(entry => entry.workspace === 'two')!.resolve(detail('r', 'two'))
  await settle()
  waiting.find(entry => entry.workspace === 'one')!.resolve(detail('r', 'one'))
  await settle()
  expect(runs.lines.value.map(line => line.text)).toEqual(['two'])
})

it('polls a run in flight, and stops when it ends or the dialog closes', async () => {
  let outcome = 'running'
  const fetch = vi.fn(async () => detail('r', 'x', outcome))
  const { shown } = setup(fetch, 'running')
  await settle()
  const opened = fetch.mock.calls.length
  await vi.advanceTimersByTimeAsync(4000)
  expect(fetch).toHaveBeenCalledTimes(opened + 2)

  shown.open = false
  await vi.advanceTimersByTimeAsync(4000)
  expect(fetch).toHaveBeenCalledTimes(opened + 2)

  shown.open = true
  outcome = 'ok'
  await settle()
  const reopened = fetch.mock.calls.length
  await vi.advanceTimersByTimeAsync(6000)
  expect(fetch).toHaveBeenCalledTimes(reopened)
})

it('still shows output when every answer is slower than the poll', async () => {
  const { runs } = setup(() => new Promise(resolve => setTimeout(resolve, 5000, detail('r', 'slow', 'running'))), 'running')
  await vi.advanceTimersByTimeAsync(5100)
  expect(runs.lines.value.map(line => line.text)).toEqual(['slow'])
})

it('keeps its content while a dialog that names no job closes', async () => {
  const { shown, runs } = setup(async () => detail('r', 'kept'))
  await settle()
  Object.assign(shown, { open: false, jobId: '' })
  await nextTick()
  expect(runs.runs.value).toHaveLength(1)
  expect(runs.lines.value).toHaveLength(1)
})

it('reads the list again for a new run, not for every new frame', async () => {
  const list = vi.fn(async () => ({ runs: [run('r')] }))
  const shown = reactive({ job: { id: 'job', last: 'r1' } })
  scope.run(() => useJobRuns({
    open: () => true,
    workspaceId: () => 'one',
    jobId: () => shown.job.id,
    revision: () => shown.job.last,
    listJobRuns: list,
    fetchJobRun: async () => detail('r', 'x'),
  }))
  await settle()
  for (let frame = 0; frame < 5; frame++) {
    shown.job = { id: 'job', last: 'r1' }
    await settle()
  }
  expect(list).toHaveBeenCalledTimes(1)
  shown.job = { id: 'job', last: 'r2' }
  await settle()
  expect(list).toHaveBeenCalledTimes(2)
})

it('asks for no output once the dialog names no job', async () => {
  let answer!: (value: { runs: ReturnType<typeof run>[] }) => void
  const fetchJobRun = vi.fn(async () => detail('r', 'x'))
  const shown = reactive({ open: true, jobId: 'job' })
  scope.run(() => useJobRuns({
    open: () => shown.open,
    workspaceId: () => 'one',
    jobId: () => shown.jobId,
    revision: () => '',
    listJobRuns: () => new Promise((resolve) => { answer = resolve }),
    fetchJobRun,
  }))
  await settle()
  Object.assign(shown, { open: false, jobId: '' })
  answer({ runs: [run('r')] })
  await settle()
  expect(fetchJobRun).not.toHaveBeenCalled()
})
