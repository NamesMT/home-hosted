<script setup lang="ts">
import type { JobRow } from '@shared/api-client'
import type { JobForm } from '@/lib/jobForm'
import { formatDuration, relativeFrom } from '@shared/ui-format'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import ConfirmButton from '@/components/ConfirmButton.vue'
import JobLogSheet from '@/components/JobLogSheet.vue'
import JobSecretEnvBlock from '@/components/JobSecretEnvBlock.vue'
import JobSheet from '@/components/JobSheet.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { flash } from '@/composables/useUi'
import * as api from '@/lib/api'
import { jobCreateBody, jobFormPayload, outcomeChip, scheduleWords } from '@/lib/jobForm'

/**
 * The workspace's jobs: short-lived commands on cron schedules, live.
 *
 * The rows come from the workspace's state frame, which the panel republishes whenever a run starts
 * or ends, so a run's state, the next occurrence and the last outcome update without a poll. A panel
 * too old to carry the `jobs` slice is read once over `GET /api/jobs` and after each change.
 *
 * Every call names this page's workspace: a job id is unique only inside its workspace, and a call
 * that left it out reached the selected workspace's job of the same id instead.
 */
const route = useRoute()
const control = useControlPlane()
const workspaceId = computed(() => String(route.params.workspaceId ?? ''))
const now = computed(() => control.now.value)

const frame = computed(() => control.workspaces.value.find(entry => entry.id === workspaceId.value) ?? null)
/** Only for a panel whose frame carries no `jobs` slice. */
const fetched = ref<JobRow[] | null>(null)
const jobs = computed<JobRow[]>(() => frame.value?.jobs ?? fetched.value ?? [])
const fileError = computed(() => frame.value?.jobsError ?? null)
const loading = computed(() => frame.value?.jobs === undefined && fetched.value === null)

const error = ref<string | null>(null)
const busy = ref<string | null>(null)

const sheetOpen = ref(false)
const editingId = ref<string | null>(null)
const saving = ref(false)
/** Read from the live list, so a secret written from the sheet's own block shows as set at once. */
const editing = computed<JobRow | null>(() => jobs.value.find(job => job.id === editingId.value) ?? null)
const sheetError = ref<string | null>(null)
const runsFor = ref<string | null>(null)
const runsJob = computed<JobRow | null>(() => jobs.value.find(job => job.id === runsFor.value) ?? null)

async function refreshFallback(): Promise<void> {
  if (frame.value?.jobs !== undefined)
    return
  try {
    fetched.value = (await api.listJobs(workspaceId.value)).jobs
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
}

onMounted(refreshFallback)
watch(workspaceId, () => {
  fetched.value = null
  void refreshFallback()
})

/** One action at a time per row; a refusal lands on the page, a frame brings the result. */
async function act(id: string, action: () => Promise<unknown>): Promise<void> {
  busy.value = id
  error.value = null
  try {
    await action()
    await refreshFallback()
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = null
  }
}

function run(job: JobRow): Promise<void> {
  return act(job.id, async () => {
    const started = await api.runJob(job.id, workspaceId.value)
    flash(`${job.id}: run ${started.runId} started`)
  })
}
const stop = (job: JobRow): Promise<void> => act(job.id, () => api.stopJob(job.id, workspaceId.value))
const toggle = (job: JobRow): Promise<void> => act(job.id, () => api.updateJob(job.id, { enabled: !job.enabled }, workspaceId.value))
const remove = (job: JobRow): Promise<void> => act(job.id, () => api.deleteJob(job.id, workspaceId.value))

function startCreate(): void {
  editingId.value = null
  sheetError.value = null
  sheetOpen.value = true
}

function startEdit(job: JobRow): void {
  editingId.value = job.id
  sheetError.value = null
  sheetOpen.value = true
}

/**
 * Create or patch, from the one sheet. An edit never sends the id: the route keys on it, and a changed
 * one would orphan the job's runs, log and secret values. A refusal is shown inside the sheet.
 */
async function submit({ id, form, mode }: { id: string, form: JobForm, mode: 'create' | 'edit' }): Promise<void> {
  saving.value = true
  sheetError.value = null
  try {
    if (mode === 'create') {
      await api.createJob(jobCreateBody(id, form), workspaceId.value)
      flash(`added ${id}`)
      editingId.value = id
    }
    else if (editingId.value !== null) {
      await api.updateJob(editingId.value, jobFormPayload(form), workspaceId.value)
      flash(`${editingId.value} saved`)
    }
    sheetOpen.value = false
    await refreshFallback()
  }
  catch (caught) {
    sheetError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    saving.value = false
  }
}

function state(job: JobRow): { text: string, tone: string } {
  if (job.problem !== undefined)
    return { text: 'broken', tone: 'danger' }
  if (job.running)
    return { text: 'running', tone: 'accent' }
  if (!job.schedule)
    return { text: 'manual', tone: 'idle' }
  return job.enabled ? { text: 'scheduled', tone: 'ok' } : { text: 'disabled', tone: 'idle' }
}

function next(job: JobRow): string {
  if (job.running && job.current !== undefined)
    return `running for ${formatDuration(now.value - job.current.startedAt)}`
  if (!job.schedule || !job.enabled || job.problem !== undefined)
    return '—'
  return job.nextRunAt === null || job.nextRunAt === undefined ? 'never' : relativeFrom(job.nextRunAt, now.value)
}
</script>

<template>
  <div class="view">
    <div class="view__head">
      <h1 class="view__title">
        jobs
      </h1>
      <span class="view__count">run commands on demand or on a schedule</span>
      <span class="view__spacer" />
      <button type="button" class="btn btn--sm btn--primary" @click="startCreate">
        new job
      </button>
    </div>

    <p v-if="fileError" class="note note--error">
      jobs.config.json cannot be read, so none of its jobs run: {{ fileError }}
    </p>
    <p v-if="error" class="note note--error">
      {{ error }}
    </p>
    <p v-if="loading" class="faint">
      loading…
    </p>
    <p v-else-if="jobs.length === 0" class="faint">
      no jobs in this workspace — declare one from jobs.config.json, or with `new job` above
    </p>
    <!-- `.tblwrap` scrolls the table inside its own box, so the sticky header never moves with it. -->
    <div v-else class="tblwrap">
      <table class="tbl tbl--jobs">
        <thead>
          <tr>
            <th class="tbl__keep">
              id
            </th>
            <th>schedule</th>
            <th>next</th>
            <th>last run</th>
            <th class="tbl__actions">
              <span class="sr-only">actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="job in jobs" :key="job.id">
            <td class="tbl__keep">
              <span class="mono">{{ job.id }}</span>
              <span v-if="job.label" class="faint label">{{ job.label }}</span>
              <span class="chip label" :class="`chip--${state(job).tone}`" style="margin-left: 6px">{{ state(job).text }}</span>
              <p v-if="job.problem" class="note note--error" style="font-size: 11px">
                {{ job.problem }}
              </p>
              <p class="faint mono job-cmd" :title="[job.command, ...job.args].join(' ')">
                {{ [job.command, ...job.args].join(' ') }}
              </p>
            </td>
            <td>
              <span class="mono">{{ job.schedule || '—' }}</span>
              <p v-if="scheduleWords(job.schedule)" class="faint" style="font-size: 11px">
                {{ scheduleWords(job.schedule) }}
              </p>
            </td>
            <td>{{ next(job) }}</td>
            <td>
              <template v-if="job.last">
                <span class="chip" :class="`chip--${outcomeChip(job.last.outcome).tone}`">{{ outcomeChip(job.last.outcome).text }}</span>
                <span class="faint label">
                  <template v-if="job.last.durationMs !== undefined">{{ formatDuration(job.last.durationMs) }}</template>
                  <template v-else>no end time</template>
                  <template v-if="job.last.exitCode !== null && job.last.exitCode !== 0"> · exit {{ job.last.exitCode }}</template>
                </span>
              </template>
              <span v-else class="faint">never ran</span>
            </td>
            <td class="tbl__actions">
              <span class="actions">
                <button v-if="job.running" type="button" class="btn btn--sm" :disabled="busy === job.id" @click="stop(job)">
                  stop
                </button>
                <button v-else type="button" class="btn btn--sm btn--primary" :disabled="busy === job.id || job.problem !== undefined" @click="run(job)">
                  run now
                </button>
                <button type="button" class="btn btn--sm" @click="runsFor = job.id">
                  runs
                </button>
                <button type="button" class="btn btn--sm" :disabled="busy === job.id" @click="startEdit(job)">
                  edit
                </button>
                <ConfirmButton
                  v-if="job.schedule && job.enabled"
                  label="disable"
                  confirm-label="confirm disable"
                  :disabled="busy === job.id || job.problem !== undefined"
                  :title="`Disable ${job.id}?`"
                  hint="It stops running on its schedule until you enable it again; enabling waits for the next occurrence. A run in flight still finishes."
                  @confirm="toggle(job)"
                />
                <button v-else-if="job.schedule" type="button" class="btn btn--sm" :disabled="busy === job.id || job.problem !== undefined" @click="toggle(job)">
                  enable
                </button>
                <ConfirmButton
                  label="remove"
                  confirm-label="confirm remove"
                  tone="danger"
                  :disabled="busy === job.id"
                  :title="`Remove ${job.id}?`"
                  hint="A run in flight is stopped first. The declaration goes, and so do its run history, its log and its stored secret values — none of them can be recovered."
                  @confirm="remove(job)"
                />
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <JobSheet
      v-model:open="sheetOpen"
      :job="editing"
      :busy="saving"
      :error="sheetError"
      :now="now"
      @close="sheetOpen = false"
      @submit="submit"
    >
      <template #secret-values="{ declared, savedDeclared, jobId }">
        <JobSecretEnvBlock
          :workspace-id="workspaceId"
          :job-id="jobId"
          :declared="declared"
          :saved-declared="savedDeclared"
          :set-names="editing?.secretEnvSet ?? []"
          @changed="refreshFallback()"
        />
      </template>
    </JobSheet>

    <JobLogSheet
      :open="runsJob !== null"
      :workspace-id="workspaceId"
      :job="runsJob"
      :now="now"
      @close="runsFor = null"
    />
  </div>
</template>
