<script setup lang="ts">
import type { JobRow } from '@shared/api-client'
import type { JobForm } from '@/components/job/jobForm'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { blankForm, createBody, formOf, linesOf, outcomeText, outcomeTone, patchBody, SCHEDULE_PRESETS, schedulePreview, scheduleWords } from '@/components/job/jobForm'
import JobRunsModal from '@/components/job/JobRunsModal.vue'
import JobSecretEnvBlock from '@/components/job/JobSecretEnvBlock.vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import AppButton from '@/components/ui/AppButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import Modal from '@/components/ui/Modal.vue'
import NumberField from '@/components/ui/NumberField.vue'
import TextAreaField from '@/components/ui/TextAreaField.vue'
import TextField from '@/components/ui/TextField.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import ToneBadge from '@/components/ui/ToneBadge.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { t } from '@/i18n'
import * as api from '@/lib/api'
import { formatDateTime, formatDuration, relativeFrom } from '@/lib/format'

/**
 * The workspace's **jobs**: short-lived commands on cron schedules. Rows come live from the state
 * frame's `jobs` slice, so a run starting, ending or coming due shows without a reload; a panel too
 * old to send the slice is read once through `GET /api/jobs`.
 *
 * One sheet creates and edits. The id is the one field it cannot change: it names the job's log, its
 * run history and its stored secrets.
 */
const route = useRoute()
// The shell's tick, never `Date.now()` in render.
const control = useControlPlane()
const workspaceId = computed(() => String(route.params.workspaceId ?? ''))
const now = computed(() => control.now.value)

const fetched = ref<JobRow[] | null>(null)
const live = computed(() => control.workspaceById(workspaceId.value)?.jobs)
const jobs = computed<JobRow[]>(() => live.value ?? fetched.value ?? [])
const fileError = computed(() => control.workspaceById(workspaceId.value)?.jobsError ?? null)
const loading = computed(() => live.value === undefined && fetched.value === null)

/** A failed action, kept beside the row that produced it. */
const rowError = ref<{ id: string, text: string } | null>(null)
const busy = ref<string | null>(null)
const runsFor = ref<string | null>(null)

const sheetOpen = ref(false)
const mode = ref<'create' | 'edit'>('create')
const editingId = ref<string | null>(null)
const form = ref<JobForm>(blankForm())
/** What the sheet opened with, so leaving with edits asks first. */
const opened = ref('')
const formError = ref<string | null>(null)

const messageOf = (caught: unknown): string => (caught instanceof Error ? caught.message : String(caught))

async function refresh(): Promise<void> {
  if (live.value !== undefined)
    return
  try {
    fetched.value = (await api.listJobs(workspaceId.value)).jobs
  }
  catch (caught) {
    rowError.value = { id: '', text: messageOf(caught) }
  }
}
onMounted(refresh)
watch(workspaceId, () => {
  fetched.value = null
  void refresh()
})

async function act(id: string, action: () => Promise<unknown>): Promise<void> {
  busy.value = id
  rowError.value = null
  try {
    await action()
    await refresh()
  }
  catch (caught) {
    rowError.value = { id, text: messageOf(caught) }
  }
  finally {
    busy.value = null
  }
}

const run = (job: JobRow): Promise<void> => act(job.id, () => api.runJob(job.id, workspaceId.value))
const stop = (job: JobRow): Promise<void> => act(job.id, () => api.stopJob(job.id, workspaceId.value))
const toggle = (job: JobRow): Promise<void> => act(job.id, () => api.updateJob(job.id, { enabled: !job.enabled }, workspaceId.value))
const remove = (job: JobRow): Promise<void> => act(job.id, () => api.deleteJob(job.id, workspaceId.value))

function openSheet(next: JobForm, editing: string | null): void {
  mode.value = editing === null ? 'create' : 'edit'
  editingId.value = editing
  form.value = next
  opened.value = JSON.stringify(next)
  formError.value = null
  sheetOpen.value = true
}

const dirty = computed(() => sheetOpen.value && JSON.stringify(form.value) !== opened.value)
const guard = useUnsavedGuard(() => dirty.value)
const leaveOpen = computed({
  get: () => guard.leaving.value,
  set: (open) => {
    if (!open)
      guard.stay()
  },
})
function leaveWithoutSaving(): void {
  sheetOpen.value = false
  guard.leave()
}

const editing = computed(() => (editingId.value === null ? null : jobs.value.find(job => job.id === editingId.value) ?? null))
const draftSecretNames = computed(() => [...new Set(linesOf(form.value.secretEnv))])
const savedSecretNames = computed(() => editing.value?.secretEnv ?? [])
const setSecretNames = computed(() => editing.value?.secretEnvSet ?? [])
const preview = computed(() => schedulePreview(form.value.schedule, now.value))

async function submit(): Promise<void> {
  busy.value = 'sheet'
  formError.value = null
  try {
    if (mode.value === 'create')
      await api.createJob(createBody(form.value), workspaceId.value)
    else if (editingId.value !== null)
      await api.updateJob(editingId.value, patchBody(form.value), workspaceId.value)
    opened.value = JSON.stringify(form.value)
    sheetOpen.value = false
    await refresh()
  }
  catch (caught) {
    // Inside the sheet, where the person is looking — not behind it.
    formError.value = messageOf(caught)
  }
  finally {
    busy.value = null
  }
}

function nextText(job: JobRow): string {
  if (job.current !== undefined)
    return t('jobs.runningFor', { duration: formatDuration(now.value - job.current.startedAt) })
  if (job.problem !== undefined || !job.enabled)
    return '—'
  return job.nextRunAt === null || job.nextRunAt === undefined ? t('jobs.noNextRun') : relativeFrom(job.nextRunAt, now.value)
}

const canSubmit = computed(() => form.value.id.trim().length > 0 && form.value.command.trim().length > 0 && form.value.schedule.trim().length > 0 && preview.value.problem === null)
const sheetTitle = computed(() => (mode.value === 'create' ? t('jobs.create') : t('jobs.editTitle', { id: editingId.value ?? '' })))
const runsJob = computed(() => jobs.value.find(job => job.id === runsFor.value) ?? null)
</script>

<template>
  <div class="mx-auto max-w-7xl space-y-4 p-4 sm:p-5">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h1 class="text-sm font-semibold text-ink">
          {{ t('jobs.title') }}
        </h1>
        <p class="mt-0.5 text-2xs text-muted">
          {{ t('jobs.subtitle') }}
        </p>
      </div>
      <AppButton size="xs" variant="secondary" @click="openSheet(blankForm(), null)">
        {{ t('jobs.create') }}
      </AppButton>
    </div>

    <p v-if="fileError" class="text-2xs text-danger">
      {{ t('jobs.fileError', { error: fileError }) }}
    </p>
    <p v-if="rowError !== null && rowError.id === ''" class="text-2xs text-danger">
      {{ rowError.text }}
    </p>

    <p v-if="loading" class="text-xs text-muted">
      {{ t('common.loading') }}
    </p>
    <p v-else-if="jobs.length === 0" class="text-xs text-muted">
      {{ t('jobs.empty') }}
    </p>
    <div v-else class="overflow-x-auto scroll-hint-x scroll-hint-page">
      <table class="w-full text-left text-xs">
        <thead>
          <tr class="border-b border-line-soft text-2xs text-faint">
            <th class="py-1.5 pr-2 font-medium">
              {{ t('jobs.id') }}
            </th>
            <th class="py-1.5 pr-2 font-medium">
              {{ t('jobs.schedule') }}
            </th>
            <th class="py-1.5 pr-2 font-medium">
              {{ t('jobs.next') }}
            </th>
            <th class="py-1.5 pr-2 font-medium">
              {{ t('jobs.last') }}
            </th>
            <th class="py-1.5 font-medium">
              <span class="sr-only">{{ t('jobs.actions') }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="job in jobs" :key="job.id" class="border-b border-line-soft/60 align-top" :data-job="job.id">
            <td class="py-1.5 pr-2">
              <span class="font-mono">{{ job.id }}</span>
              <span v-if="job.label !== undefined" class="ml-1.5 text-faint">{{ job.label }}</span>
              <ToneBadge v-if="job.current !== undefined" tone="info" class="ml-1.5">
                {{ t('jobs.running') }}
              </ToneBadge>
              <ToneBadge v-else-if="!job.enabled" class="ml-1.5">
                {{ t('jobs.disabled') }}
              </ToneBadge>
              <p class="font-mono text-2xs text-faint">
                {{ [job.command, ...job.args].join(' ') }}
              </p>
              <p v-if="job.problem !== undefined" class="text-2xs text-danger">
                {{ t('jobs.problem', { problem: job.problem }) }}
              </p>
              <p v-if="rowError !== null && rowError.id === job.id" class="text-2xs text-danger">
                {{ rowError.text }}
              </p>
            </td>
            <td class="py-1.5 pr-2 text-2xs">
              <span class="font-mono">{{ job.schedule }}</span>
              <p v-if="scheduleWords(job.schedule)" class="text-faint">
                {{ scheduleWords(job.schedule) }}
              </p>
            </td>
            <td class="py-1.5 pr-2 text-2xs" :title="job.nextRunAt ? formatDateTime(job.nextRunAt) : undefined">
              {{ nextText(job) }}
            </td>
            <td class="py-1.5 pr-2 text-2xs">
              <span v-if="job.last === undefined" class="text-faint">{{ t('jobs.neverRan') }}</span>
              <span v-else class="inline-flex flex-wrap items-center gap-1" :title="formatDateTime(job.last.endedAt)">
                <ToneBadge :tone="outcomeTone(job.last.outcome)">{{ outcomeText(job.last.outcome) }}</ToneBadge>
                <span class="text-faint">{{ formatDuration(job.last.durationMs) }}</span>
                <span v-if="job.last.outcome === 'failed' && job.last.exitCode !== null" class="text-faint">{{ t('jobs.exitCode', { code: job.last.exitCode }) }}</span>
              </span>
            </td>
            <td class="py-1.5 text-right">
              <div class="flex justify-end gap-1">
                <AppButton v-if="job.current !== undefined" size="xs" variant="secondary" :loading="busy === job.id" @click="stop(job)">
                  {{ t('jobs.stop') }}
                </AppButton>
                <AppButton v-else size="xs" variant="primary" :loading="busy === job.id" :disabled="job.problem !== undefined" @click="run(job)">
                  {{ t('jobs.runNow') }}
                </AppButton>
                <AppButton size="xs" variant="ghost" @click="runsFor = job.id">
                  {{ t('jobs.runs') }}
                </AppButton>
                <AppButton size="xs" variant="ghost" :disabled="busy === job.id || job.problem !== undefined" @click="openSheet(formOf(job), job.id)">
                  {{ t('common.edit') }}
                </AppButton>
                <ConfirmButton
                  v-if="job.enabled && job.problem === undefined"
                  :label="t('jobs.disable')"
                  :confirm-label="t('jobs.disable')"
                  :title="t('jobs.disableTitle')"
                  :hint="t('jobs.disableHint')"
                  variant="ghost"
                  size="xs"
                  @confirm="toggle(job)"
                />
                <AppButton v-else-if="job.problem === undefined" size="xs" variant="ghost" @click="toggle(job)">
                  {{ t('jobs.enable') }}
                </AppButton>
                <ConfirmButton
                  :label="t('jobs.remove')"
                  :confirm-label="t('jobs.remove')"
                  :title="t('jobs.removeTitle')"
                  :hint="t('jobs.removeHint')"
                  variant="ghost"
                  size="xs"
                  @confirm="remove(job)"
                />
              </div>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <Modal v-model:open="sheetOpen" :title="sheetTitle">
      <div class="flex flex-col gap-2">
        <TextField
          v-model="form.id"
          :label="t('jobs.id')"
          placeholder="nightly-backup"
          :hint="mode === 'edit' ? t('jobs.idImmutable') : t('jobs.idHint')"
          :disabled="mode === 'edit'"
        />
        <TextField v-model="form.label" :label="t('common.label')" />
        <TextField v-model="form.description" :label="t('jobs.description')" />
        <TextField v-model="form.command" :label="t('common.command')" placeholder="node" />
        <TextAreaField v-model="form.args" :label="t('jobs.args')" placeholder="backup.js&#10;--full" :hint="t('jobs.argsHint')" :rows="3" mono />
        <TextField v-model="form.schedule" :label="t('jobs.schedule')" placeholder="0 3 * * *" :hint="t('jobs.scheduleHint')" :error="preview.problem" />
        <div class="-mt-1 flex flex-wrap items-center gap-1" data-schedule-presets>
          <AppButton
            v-for="preset in SCHEDULE_PRESETS"
            :key="preset.key"
            size="xs"
            variant="ghost"
            @click="form.schedule = preset.expression"
          >
            {{ t(`jobs.preset.${preset.key}`) }}
          </AppButton>
        </div>
        <div v-if="preview.problem === null && preview.next.length > 0" class="text-2xs text-muted" data-schedule-preview>
          <p v-if="preview.summary" class="text-ink">
            {{ preview.summary }}
          </p>
          <p>{{ t('jobs.nextRuns', { runs: preview.next.map(formatDateTime).join(' · ') }) }}</p>
        </div>
        <TextField v-model="form.cwd" :label="t('jobs.cwd')" placeholder="." />
        <NumberField v-model="form.timeoutSeconds" :label="t('jobs.timeout')" :min="1" :max="86400" :step="60" :hint="t('jobs.timeoutHint')" />
        <ToggleSwitch v-model="form.enabled" :label="t('common.enabled')" />
        <ToggleSwitch v-model="form.catchUp" :label="t('jobs.catchUp')" :hint="t('jobs.catchUpHint')" />
        <FieldGroup :title="t('jobs.secretGroup')" class="sm:col-span-2">
          <TextAreaField
            v-model="form.secretEnv"
            :label="t('jobs.secretEnv')"
            :hint="t('jobs.secretEnvHint')"
            :rows="2"
            placeholder="BACKUP_TOKEN"
            class="sm:col-span-2"
          />
          <JobSecretEnvBlock
            :job-id="editingId ?? ''"
            :workspace-id="workspaceId"
            :declared="draftSecretNames"
            :saved-declared="savedSecretNames"
            :set-names="setSecretNames"
            @changed="refresh()"
          />
        </FieldGroup>
        <p v-if="formError" class="text-2xs text-danger" role="alert">
          {{ formError }}
        </p>
      </div>
      <template #footer>
        <AppButton size="sm" variant="ghost" @click="sheetOpen = false">
          {{ t('common.cancel') }}
        </AppButton>
        <AppButton size="sm" variant="primary" :loading="busy === 'sheet'" :disabled="!canSubmit" @click="submit">
          {{ mode === 'create' ? t('jobs.create') : t('jobs.save') }}
        </AppButton>
      </template>
    </Modal>

    <Modal v-model:open="leaveOpen" :title="t('settings.shell.unsavedTitle')" :description="t('settings.shell.leaveDescription')">
      <template #footer>
        <AppButton size="sm" variant="ghost" @click="leaveOpen = false">
          {{ t('settings.shell.stay') }}
        </AppButton>
        <AppButton size="sm" variant="danger" @click="leaveWithoutSaving">
          {{ t('settings.shell.leave') }}
        </AppButton>
      </template>
    </Modal>

    <JobRunsModal
      :open="runsFor !== null"
      :job-id="runsFor ?? ''"
      :workspace-id="workspaceId"
      :revision="runsJob?.current?.runId ?? runsJob?.last?.runId ?? ''"
      :now="now"
      @update:open="(value: boolean) => { if (!value) runsFor = null }"
    />
  </div>
</template>
