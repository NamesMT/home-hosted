<script setup lang="ts">
import type { JobRun, LogLine } from '@shared/contracts'
import { originLabel } from '@shared/origin-label'
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { outcomeText, outcomeTone } from '@/components/job/jobForm'
import AppButton from '@/components/ui/AppButton.vue'
import Modal from '@/components/ui/Modal.vue'
import ToneBadge from '@/components/ui/ToneBadge.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'
import { formatClockMs, formatDateTime, formatDuration } from '@/lib/format'

/**
 * One job's recent runs, and the output of the one picked: a failed run's own lines are what a
 * person opens this to read. `revision` is the row's current-or-last run id, so a run starting or
 * ending re-reads the list; the run in flight is re-read every two seconds while open.
 */
const props = defineProps<{
  open: boolean
  jobId: string
  workspaceId: string | null
  revision: string
  now: number
}>()
const emit = defineEmits<{ 'update:open': [value: boolean] }>()
const open = computed({ get: () => props.open, set: (value: boolean) => emit('update:open', value) })

const runs = ref<JobRun[]>([])
const selected = ref<string | null>(null)
const lines = ref<LogLine[]>([])
const truncated = ref(false)
const error = ref<string | null>(null)
let timer: ReturnType<typeof setInterval> | null = null

const current = computed(() => runs.value.find(run => run.runId === selected.value) ?? null)

/** Bumped per request, so a slow answer for an earlier job cannot replace a newer one. */
let runsRequest = 0

async function loadRuns(): Promise<void> {
  const token = ++runsRequest
  try {
    const answer = await api.listJobRuns(props.jobId, props.workspaceId)
    if (token !== runsRequest)
      return
    runs.value = answer.runs
    if (selected.value === null || !runs.value.some(run => run.runId === selected.value))
      selected.value = runs.value[0]?.runId ?? null
    error.value = null
    await loadRun()
  }
  catch (caught) {
    if (token !== runsRequest)
      return
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
}

async function loadRun(): Promise<void> {
  const { jobId } = props
  const runId = selected.value
  if (runId === null) {
    lines.value = []
    return
  }
  const detail = await api.fetchJobRun(jobId, runId, props.workspaceId)
  if (props.jobId !== jobId || selected.value !== runId)
    return
  lines.value = detail.lines
  truncated.value = detail.truncated === true
  const index = runs.value.findIndex(run => run.runId === detail.run.runId)
  if (index !== -1)
    runs.value[index] = detail.run
}

function stopPolling(): void {
  if (timer !== null)
    clearInterval(timer)
  timer = null
}

watch(() => [props.open, props.jobId, props.revision] as const, ([isOpen]) => {
  stopPolling()
  if (!isOpen)
    return
  void loadRuns()
  timer = setInterval(() => {
    if (current.value?.outcome === 'running')
      void loadRun().catch(() => undefined)
  }, 2000)
}, { immediate: true })

watch(selected, () => {
  if (props.open)
    void loadRun().catch(() => undefined)
})

onBeforeUnmount(stopPolling)

function took(run: JobRun): string {
  return formatDuration((run.endedAt ?? props.now) - run.startedAt)
}
</script>

<template>
  <Modal v-model:open="open" :title="t('jobs.runsTitle', { id: jobId })" :description="t('jobs.runsDescription')" width="w-[min(94vw,56rem)]">
    <p v-if="error" class="text-2xs text-danger">
      {{ error }}
    </p>
    <p v-else-if="runs.length === 0" class="text-xs text-muted">
      {{ t('jobs.noRuns') }}
    </p>
    <div v-else class="grid min-h-0 grid-cols-1 gap-3 sm:grid-cols-[14rem_minmax(0,1fr)]">
      <ul class="max-h-40 space-y-1 overflow-y-auto sm:max-h-96" :aria-label="t('jobs.runsList')">
        <li v-for="run in runs" :key="run.runId">
          <button
            type="button"
            class="flex w-full flex-wrap items-center gap-1.5 rounded-control border px-2 py-1 text-left text-2xs"
            :class="run.runId === selected ? 'border-accent bg-accent/10' : 'border-line-soft hover:bg-line/40'"
            :aria-pressed="run.runId === selected"
            @click="selected = run.runId"
          >
            <ToneBadge :tone="outcomeTone(run.outcome)">
              {{ outcomeText(run.outcome) }}
            </ToneBadge>
            <span class="text-ink">{{ formatDateTime(run.startedAt) }}</span>
            <span class="text-faint">{{ took(run) }} · {{ t(`jobs.trigger.${run.trigger}`) }}<template v-if="originLabel(run)"> · {{ originLabel(run) }}</template></span>
          </button>
        </li>
      </ul>
      <div class="min-w-0">
        <div v-if="current !== null" class="mb-1 flex flex-wrap items-center gap-2 text-2xs text-muted">
          <span class="font-mono">{{ current.runId }}</span>
          <span v-if="current.exitCode !== null">{{ t('jobs.exitCode', { code: current.exitCode }) }}</span>
          <span v-if="current.signal !== null">{{ current.signal }}</span>
          <span v-if="current.error" class="text-danger">{{ current.error }}</span>
          <AppButton size="xs" variant="ghost" class="ml-auto" @click="loadRuns">
            {{ t('jobs.logRefresh') }}
          </AppButton>
        </div>
        <p v-if="truncated" class="mb-1 text-2xs text-warn">
          {{ t('jobs.runTruncated') }}
        </p>
        <pre class="max-h-96 overflow-auto rounded-control border border-line bg-page/60 p-2 font-mono text-2xs leading-4 scroll-hint-x scroll-hint-page"><template v-for="(line, index) in lines" :key="index"><span class="text-faint">{{ formatClockMs(line.ts) }} </span><span :class="line.stream === 'stderr' ? 'text-danger' : line.stream === 'system' ? 'text-muted' : 'text-ink'">{{ line.text }}</span>
</template></pre>
      </div>
    </div>
  </Modal>
</template>
