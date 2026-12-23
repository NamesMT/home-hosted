<script setup lang="ts">
import type { JobRow } from '@shared/api-client'
import type { JobRun, LogLine } from '@shared/contracts'
import { originLabel } from '@shared/origin-label'
import { formatAgo, formatDateTimeIso, formatDuration } from '@shared/ui-format'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import LogPane from '@/components/LogPane.vue'
import { vFocusTrap } from '@/composables/useFocusTrap'
import { useModalLayer } from '@/composables/useModalLayer'
import * as api from '@/lib/api'
import { outcomeChip } from '@/lib/jobForm'

/**
 * One job's runs: the recent ones on the left, and the output of the one chosen on the right. The
 * list re-reads when the live row says a run started or ended.
 */
const props = defineProps<{
  open: boolean
  /** The workspace that owns the job: a job id is unique only inside one. */
  workspaceId: string
  /** The live row from the state frame; its `current`/`last` say when the list is stale. */
  job: JobRow | null
  now: number
}>()

const emit = defineEmits<{ close: [] }>()

const RUN_POLL_MS = 2000

const runs = ref<JobRun[]>([])
const selected = ref<string | null>(null)
const lines = ref<LogLine[]>([])
const truncated = ref(false)
const loading = ref(false)
const error = ref<string | null>(null)
const search = ref('')
let poll: ReturnType<typeof setInterval> | null = null

const jobId = computed(() => props.job?.id ?? '')
const chosen = computed(() => runs.value.find(run => run.runId === selected.value) ?? null)

useModalLayer(() => props.open, () => emit('close'))

/** Bumped per request, so a slow answer for an earlier job cannot replace a newer one. */
let runsRequest = 0

async function loadRuns(): Promise<void> {
  if (jobId.value.length === 0)
    return
  const token = ++runsRequest
  error.value = null
  try {
    const answer = await api.listJobRuns(jobId.value, props.workspaceId)
    if (token !== runsRequest)
      return
    runs.value = answer.runs
    // Keep the run a person picked; otherwise show the newest.
    if (selected.value === null || !runs.value.some(run => run.runId === selected.value))
      selected.value = runs.value[0]?.runId ?? null
    await loadRun()
  }
  catch (caught) {
    if (token !== runsRequest)
      return
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
}

async function loadRun(): Promise<void> {
  const id = jobId.value
  const runId = selected.value
  if (runId === null || id.length === 0) {
    lines.value = []
    return
  }
  loading.value = true
  try {
    const detail = await api.fetchJobRun(id, runId, props.workspaceId)
    if (jobId.value !== id || selected.value !== runId)
      return
    lines.value = detail.lines
    truncated.value = detail.truncated === true
    runs.value = runs.value.map(run => (run.runId === runId ? detail.run : run))
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    loading.value = false
  }
}

function choose(runId: string): void {
  selected.value = runId
  void loadRun()
}

function stopPolling(): void {
  if (poll !== null)
    clearInterval(poll)
  poll = null
}

/** Re-read on open, on another job, and when a run starts or ends — the live row is the signal. */
watch(() => [props.open, jobId.value, props.job?.current?.runId, props.job?.last?.runId] as const, ([isOpen]) => {
  if (isOpen)
    void loadRuns()
}, { immediate: true })

/** Only the run in flight changes under the reader, so only it is polled, and only while open. */
watch(() => [props.open, chosen.value?.outcome] as const, ([isOpen, outcome]) => {
  stopPolling()
  if (isOpen && outcome === 'running')
    poll = setInterval(() => void loadRun(), RUN_POLL_MS)
})

onBeforeUnmount(stopPolling)

function took(run: JobRun): string {
  return formatDuration((run.endedAt ?? props.now) - run.startedAt)
}
</script>

<template>
  <div v-if="open" class="overlay" @click.self="emit('close')">
    <div v-focus-trap class="overlay__panel overlay__panel--sheet overlay__panel--wide" role="dialog" aria-modal="true" :aria-label="`runs of ${jobId}`">
      <div class="overlay__head">
        <span class="overlay__title">runs · {{ jobId }}</span>
        <span class="view__spacer" />
        <button type="button" class="btn btn--xs btn--ghost" :disabled="loading" @click="loadRuns">
          refresh
        </button>
        <kbd class="kbd">esc</kbd>
      </div>

      <form class="sheet__form" @submit.prevent>
        <div class="overlay__body stack">
          <p v-if="error" class="note note--error">
            {{ error }}
          </p>
          <p v-if="runs.length === 0" class="faint">
            no runs yet — this job has not run since it was declared
          </p>
          <div v-else class="job-runs">
            <ul class="job-runs__list" aria-label="recent runs">
              <li v-for="run in runs" :key="run.runId">
                <button
                  type="button"
                  class="job-runs__item"
                  :aria-current="run.runId === selected ? 'true' : undefined"
                  @click="choose(run.runId)"
                >
                  <span class="chip" :class="`chip--${outcomeChip(run.outcome).tone}`">{{ outcomeChip(run.outcome).text }}</span>
                  <span class="mono">{{ formatAgo(run.startedAt, now) }}</span>
                  <span class="faint">{{ run.trigger }}{{ originLabel(run) ? ` by ${originLabel(run)}` : '' }} · {{ took(run) }}</span>
                </button>
              </li>
            </ul>
            <div class="job-runs__log stack">
              <p v-if="chosen" class="faint" style="font-size: 11px">
                run <span class="mono">{{ chosen.runId }}</span> · started {{ formatDateTimeIso(chosen.startedAt) }}
                <template v-if="chosen.exitCode !== null">
                  · exit {{ chosen.exitCode }}
                </template>
                <template v-if="chosen.signal">
                  · {{ chosen.signal }}
                </template>
                <template v-if="chosen.error">
                  · {{ chosen.error }}
                </template>
              </p>
              <p v-if="truncated" class="note note--warn">
                only the newest lines of this run are shown — the whole log is in the job’s log file
              </p>
              <input v-model="search" placeholder="search this run…" aria-label="search this run">
              <LogPane
                :lines="lines"
                :search="search"
                :live="chosen?.outcome === 'running'"
                :max="2000"
                :empty="loading ? 'reading…' : 'this run wrote nothing'"
              />
            </div>
          </div>
        </div>

        <div class="group sheet__foot">
          <div class="actions">
            <button type="button" class="btn btn--sm" @click="emit('close')">
              close
            </button>
          </div>
        </div>
      </form>
    </div>
  </div>
</template>
