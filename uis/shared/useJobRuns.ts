import type { JobRun, JobRunDetail, LogLine } from '@shared/contracts'
import { errorMessage } from '@shared/error-message'
import { computed, onScopeDispose, ref, shallowRef, watch } from 'vue'

const RUN_POLL_MS = 2000

export interface JobRunsSource {
  open: () => boolean
  /** With `jobId`, names the job: a job id is unique only inside its workspace. */
  workspaceId: () => string | null
  /** Empty when no job is shown. */
  jobId: () => string
  /** Changes when a run starts or ends, which is when the list is stale. */
  revision: () => unknown
  listJobRuns: (jobId: string, workspaceId: string | null) => Promise<{ runs: JobRun[] }>
  fetchJobRun: (jobId: string, runId: string, workspaceId: string | null) => Promise<JobRunDetail>
}

/** One job's recent runs and the output of the one picked; a run in flight is re-read while open. */
export function useJobRuns(source: JobRunsSource) {
  const runs = ref<JobRun[]>([])
  const selected = ref<string | null>(null)
  const lines = shallowRef<LogLine[]>([])
  const truncated = ref(false)
  const loading = ref(false)
  /** The list could not be read. */
  const error = ref<string | null>(null)
  /** The picked run's output could not be read; cleared by the next read that works. */
  const runError = ref<string | null>(null)

  const current = computed(() => runs.value.find(run => run.runId === selected.value) ?? null)
  const jobKey = (): string => `${source.workspaceId() ?? ''}/${source.jobId()}`

  function clearOutput(): void {
    lines.value = []
    truncated.value = false
    runError.value = null
    loading.value = false
  }

  async function loadRun(): Promise<void> {
    const runId = selected.value
    if (runId === null) {
      clearOutput()
      return
    }
    const key = jobKey()
    // By identity, not by a counter: polls slower than their interval would supersede each other forever.
    const stale = (): boolean => jobKey() !== key || selected.value !== runId
    loading.value = true
    try {
      const detail = await source.fetchJobRun(source.jobId(), runId, source.workspaceId())
      if (stale())
        return
      lines.value = detail.lines
      truncated.value = detail.truncated === true
      runs.value = runs.value.map(run => (run.runId === runId ? detail.run : run))
      runError.value = null
    }
    catch (caught) {
      if (!stale())
        runError.value = errorMessage(caught)
    }
    finally {
      if (!stale())
        loading.value = false
    }
  }

  /** Bumped per request, so a slow answer for an earlier job cannot replace a newer one. */
  let runsRequest = 0

  async function loadRuns(): Promise<void> {
    if (source.jobId().length === 0)
      return
    const token = ++runsRequest
    const key = jobKey()
    // A closing dialog may name no job any more, with no newer request to replace this one.
    const stale = (): boolean => token !== runsRequest || jobKey() !== key
    error.value = null
    try {
      const answer = await source.listJobRuns(source.jobId(), source.workspaceId())
      if (stale())
        return
      runs.value = answer.runs
    }
    catch (caught) {
      if (!stale())
        error.value = errorMessage(caught)
      return
    }
    // Keep the run a person picked; otherwise show the newest.
    if (current.value === null) {
      clearOutput()
      selected.value = runs.value[0]?.runId ?? null
    }
    await loadRun()
  }

  function choose(runId: string): void {
    if (runId !== selected.value)
      clearOutput()
    selected.value = runId
    void loadRun()
  }

  /** The job the state above is about. A closing dialog names none, and keeps its content until it is gone. */
  let shownKey: string | null = null

  // Separate sources: one getter returning an array counts as changed on every state frame.
  watch([source.open, jobKey, source.revision], ([open, key]) => {
    if (!open)
      return
    if (shownKey !== key) {
      // Nothing of the last job may stand under this one's name, not even while loading.
      shownKey = key
      runs.value = []
      selected.value = null
      clearOutput()
    }
    // A read the dialog was closed on is dropped as stale, and would leave this set.
    loading.value = false
    void loadRuns()
  }, { immediate: true })

  let poll: ReturnType<typeof setInterval> | null = null

  function stopPolling(): void {
    if (poll !== null)
      clearInterval(poll)
    poll = null
  }

  watch(() => source.open() && current.value?.outcome === 'running', (running) => {
    stopPolling()
    if (running)
      poll = setInterval(() => void loadRun(), RUN_POLL_MS)
  })

  onScopeDispose(stopPolling)

  return { runs, selected, current, lines, truncated, loading, error, runError, loadRuns, choose }
}
