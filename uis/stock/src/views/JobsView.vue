<script setup lang="ts">
import type { JobRow } from '@shared/api-client'
import type { JobForm } from '@/components/job/jobForm'
import { CalendarClock, Plus } from '@lucide/vue'
import { computed, onMounted, ref, watch } from 'vue'
import { useRoute } from 'vue-router'
import { blankForm, createBody, formOf, linesOf, outcomeText, outcomeTone, patchBody, SCHEDULE_PRESETS, schedulePreview, scheduleWords } from '@/components/job/jobForm'
import JobRunsModal from '@/components/job/JobRunsModal.vue'
import JobSecretEnvBlock from '@/components/job/JobSecretEnvBlock.vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import AppButton from '@/components/ui/AppButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import Modal from '@/components/ui/Modal.vue'
import NumberField from '@/components/ui/NumberField.vue'
import PageHeader from '@/components/ui/PageHeader.vue'
import Panel from '@/components/ui/Panel.vue'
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
  if (job.problem !== undefined || !job.enabled || !job.schedule)
    return '—'
  return job.nextRunAt === null || job.nextRunAt === undefined ? t('jobs.noNextRun') : relativeFrom(job.nextRunAt, now.value)
}

const canSubmit = computed(() => form.value.id.trim().length > 0 && form.value.command.trim().length > 0 && preview.value.problem === null)
const sheetTitle = computed(() => (mode.value === 'create' ? t('jobs.create') : t('jobs.editTitle', { id: editingId.value ?? '' })))
const runsJob = computed(() => jobs.value.find(job => job.id === runsFor.value) ?? null)
</script>

<template>
  <div class="mx-auto max-w-7xl space-y-5 p-4 sm:p-5">
    <PageHeader :title="t('jobs.title')" :description="t('jobs.subtitle')">
      <template #actions>
        <AppButton variant="primary" @click="openSheet(blankForm(), null)">
          <Plus class="size-3.5" />{{ t('jobs.create') }}
        </AppButton>
      </template>
    </PageHeader>

    <p v-if="fileError" class="text-2xs text-danger">
      {{ t('jobs.fileError', { error: fileError }) }}
    </p>
    <p v-if="rowError !== null && rowError.id === ''" class="text-2xs text-danger">
      {{ rowError.text }}
    </p>

    <p v-if="loading" class="text-xs text-muted">
      {{ t('common.loading') }}
    </p>
    <EmptyState v-else-if="jobs.length === 0" :title="t('jobs.empty')" :description="t('jobs.emptyDescription')">
      <template #icon>
        <CalendarClock class="size-4" />
      </template>
      <template #action>
        <AppButton variant="primary" @click="openSheet(blankForm(), null)">
          <Plus class="size-3.5" />{{ t('jobs.create') }}
        </AppButton>
      </template>
    </EmptyState>
    <Panel v-else :padded="false" class="overflow-x-auto scroll-hint-x scroll-hint-page">
      <!-- Below `sm` each row stacks into a card: five columns do not fit 390 px. -->
      <table class="w-full text-left text-xs max-sm:block">
        <thead class="max-sm:hidden">
          <tr class="border-b border-line-soft bg-panel-2 text-2xs text-faint">
            <th class="py-2 pl-4 pr-2 font-medium">
              {{ t('jobs.id') }}
            </th>
            <th class="w-44 py-2 pr-2 font-medium">
              {{ t('jobs.schedule') }}
            </th>
            <th class="w-32 py-2 pr-2 font-medium">
              {{ t('jobs.next') }}
            </th>
            <th class="w-36 py-2 pr-2 font-medium">
              {{ t('jobs.last') }}
            </th>
            <th class="py-2 pr-4 font-medium">
              <span class="sr-only">{{ t('jobs.actions') }}</span>
            </th>
          </tr>
        </thead>
        <tbody class="max-sm:block">
          <tr v-for="job in jobs" :key="job.id" class="border-b border-line-soft/60 align-top last:border-0 max-sm:block max-sm:py-2" :data-job="job.id">
            <td class="py-2.5 pl-4 pr-2 max-sm:block max-sm:py-1">
              <span class="font-mono">{{ job.id }}</span>
              <span v-if="job.label !== undefined" class="ml-1.5 text-faint">{{ job.label }}</span>
              <ToneBadge v-if="job.current !== undefined" tone="info" class="ml-1.5">
                {{ t('jobs.running') }}
              </ToneBadge>
              <ToneBadge v-else-if="!job.enabled" class="ml-1.5">
                {{ t('jobs.disabled') }}
              </ToneBadge>
              <p class="max-w-[32rem] truncate font-mono text-2xs text-faint" :title="[job.command, ...job.args].join(' ')">
                {{ [job.command, ...job.args].join(' ') }}
              </p>
              <p v-if="job.problem !== undefined" class="text-2xs text-danger">
                {{ t('jobs.problem', { problem: job.problem }) }}
              </p>
              <p v-if="rowError !== null && rowError.id === job.id" class="text-2xs text-danger">
                {{ rowError.text }}
              </p>
            </td>
            <td class="py-2.5 pr-2 text-2xs max-sm:block max-sm:py-1 max-sm:pl-4">
              <span class="whitespace-nowrap font-mono">{{ job.schedule || t('jobs.manualOnly') }}</span>
              <p v-if="scheduleWords(job.schedule)" class="text-faint">
                {{ scheduleWords(job.schedule) }}
              </p>
            </td>
            <td class="py-2.5 pr-2 text-2xs max-sm:block max-sm:py-1 max-sm:pl-4" :title="job.nextRunAt ? formatDateTime(job.nextRunAt) : undefined">
              <span class="text-faint sm:hidden">{{ t('jobs.next') }} · </span>{{ nextText(job) }}
            </td>
            <td class="py-2.5 pr-2 text-2xs max-sm:block max-sm:py-1 max-sm:pl-4">
              <span class="text-faint sm:hidden">{{ t('jobs.last') }} · </span>
              <span v-if="job.last === undefined" class="text-faint">{{ t('jobs.neverRan') }}</span>
              <span v-else class="inline-flex flex-wrap items-center gap-1" :title="job.last.endedAt === undefined ? '' : formatDateTime(job.last.endedAt)">
                <ToneBadge :tone="outcomeTone(job.last.outcome)">{{ outcomeText(job.last.outcome) }}</ToneBadge>
                <!-- A run the panel never saw end has no duration. -->
                <span v-if="job.last.durationMs !== undefined" class="text-faint">{{ formatDuration(job.last.durationMs) }}</span>
                <span v-if="job.last.outcome === 'failed' && job.last.exitCode !== null" class="text-faint">{{ t('jobs.exitCode', { code: job.last.exitCode }) }}</span>
              </span>
            </td>
            <td class="py-2.5 pr-4 text-right max-sm:block max-sm:py-1 max-sm:pl-4">
              <div class="flex flex-wrap justify-end gap-1 max-sm:justify-start">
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
                  v-if="job.schedule && job.enabled && job.problem === undefined"
                  :label="t('jobs.disable')"
                  :confirm-label="t('jobs.disable')"
                  :title="t('jobs.disableTitle')"
                  :hint="t('jobs.disableHint')"
                  variant="ghost"
                  size="xs"
                  @confirm="toggle(job)"
                />
                <AppButton v-else-if="job.schedule && job.problem === undefined" size="xs" variant="ghost" @click="toggle(job)">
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
    </Panel>

    <Modal v-model:open="sheetOpen" :title="sheetTitle">
      <div class="flex flex-col gap-2">
        <TextField
          v-model="form.id"
          :label="t('jobs.id')"
          :placeholder="t('serverForm.example', { value: 'nightly-backup' })"
          :hint="mode === 'edit' ? t('jobs.idImmutable') : t('jobs.idHint')"
          :disabled="mode === 'edit'"
        />
        <TextField v-model="form.label" :label="t('common.label')" />
        <TextField v-model="form.description" :label="t('jobs.description')" />
        <TextField v-model="form.command" :label="t('common.command')" :placeholder="t('serverForm.example', { value: 'node' })" />
        <TextAreaField v-model="form.args" :label="t('jobs.args')" placeholder="backup.js&#10;--full" :hint="t('jobs.argsHint')" :rows="3" mono />
        <TextField v-model="form.schedule" :label="t('jobs.schedule')" :placeholder="t('serverForm.example', { value: '0 3 * * *' })" :hint="t('jobs.scheduleHint')" :error="preview.problem" />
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
        <TextField v-model="form.cwd" :label="t('jobs.cwd')" :placeholder="t('jobs.cwdPlaceholder')" />
        <NumberField v-model="form.timeoutSeconds" :label="t('jobs.timeout')" :min="1" :max="86400" :step="60" :hint="t('jobs.timeoutHint')" />
        <ToggleSwitch v-model="form.enabled" :label="t('common.enabled')" />
        <ToggleSwitch v-if="form.schedule.trim()" v-model="form.catchUp" :label="t('jobs.catchUp')" :hint="t('jobs.catchUpHint')" />
        <FieldGroup :title="t('jobs.secretGroup')" class="sm:col-span-2">
          <TextAreaField
            v-model="form.secretEnv"
            :label="t('jobs.secretEnv')"
            :hint="t('jobs.secretEnvHint')"
            :rows="2"
            :placeholder="t('serverForm.example', { value: 'BACKUP_TOKEN' })"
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
          {{ mode === 'create' ? t('jobs.createSubmit') : t('jobs.save') }}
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
