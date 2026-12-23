<script setup lang="ts">
import type { JobRun } from '@shared/contracts'
import { originLabel } from '@shared/origin-label'
import { useJobRuns } from '@ui-shared/useJobRuns'
import { computed } from 'vue'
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
 * ending re-reads the list.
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

const { runs, selected, current, lines, truncated, error, runError, loadRuns, choose } = useJobRuns({
  open: () => props.open,
  workspaceId: () => props.workspaceId,
  jobId: () => props.jobId,
  revision: () => props.revision,
  listJobRuns: api.listJobRuns,
  fetchJobRun: api.fetchJobRun,
})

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
            @click="choose(run.runId)"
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
        <p v-if="runError" class="mb-1 text-2xs text-danger">
          {{ runError }}
        </p>
        <p v-if="truncated" class="mb-1 text-2xs text-warn">
          {{ t('jobs.runTruncated') }}
        </p>
        <pre class="max-h-96 overflow-auto rounded-control border border-line bg-page/60 p-2 font-mono text-2xs leading-4 scroll-hint-x scroll-hint-page"><template v-for="(line, index) in lines" :key="index"><span class="text-faint">{{ formatClockMs(line.ts) }} </span><span :class="line.stream === 'stderr' ? 'text-danger' : line.stream === 'system' ? 'text-muted' : 'text-ink'">{{ line.text }}</span>
</template></pre>
      </div>
    </div>
  </Modal>
</template>
