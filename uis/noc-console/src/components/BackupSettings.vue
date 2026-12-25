<script setup lang="ts">
import type { BackupsView } from '@shared/contracts'
import type { BackupFile, BackupPathEntry } from '@/lib/api'
import type { BackupsForm } from '@/lib/settingsPatch'
import { errorMessage } from '@shared/error-message'
import { useBackupSelection } from '@ui-shared/useBackupSelection'
import { computed, onMounted, ref, watch } from 'vue'
import BackupDialog from '@/components/BackupDialog.vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import OffsiteCopy from '@/components/OffsiteCopy.vue'
import RestoreDialog from '@/components/RestoreDialog.vue'
import ScheduleEncryption from '@/components/ScheduleEncryption.vue'
import ScheduleScope from '@/components/ScheduleScope.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import * as api from '@/lib/api'
import { describeCopy, describeScope } from '@/lib/backupSelection'
import { formatBytes, formatDateTime } from '@/lib/format'

/** The backup policy, which the page saves, and the archives, which act at once. */
const form = defineModel<BackupsForm>('form', { required: true })

const control = useControlPlane()

/** The scope dialog: opened from the backups block, written into the form on apply. */
const scopeOpen = ref(false)

/** What the saved scope is, in one line. */
const scopeSummary = computed(() => describeScope(form.value.scheduleScope))

const backupBusy = ref(false)
const backupMessage = ref<string | null>(null)
const backupError = ref<string | null>(null)
const createBackupOpen = ref(false)
const restoreOpen = ref(false)
/** Which archive the restore dialog starts on; `null` lets it pick. */
const restoreSource = ref<{ kind: 'stored', name: string } | null>(null)

/** The capture model and the archives on disk; see `useBackupSelection` for why they are fetched. */
const selection = useBackupSelection(() => api.fetchBackups())

// Page content, so fetched with the page: one fetch serves the list, the tree and the scope editor.
onMounted(() => { void selection.load() })
const backupsView = computed<BackupsView | null>(() => control.backups.value)

// A copy ends long after its archive appeared, so the list's copy status is fetched again when it does.
watch(() => [backupsView.value?.copies?.running, backupsView.value?.copies?.last?.at].join(), () => { void selection.load() })

/** Every declared data path, flattened out of the two-level entry tree. */
const backupPaths = computed<BackupPathEntry[]>(() =>
  (selection.selection.value?.entries ?? []).flatMap(entry =>
    entry.items
      .filter(item => item.kind === 'data')
      .map<BackupPathEntry>(item => ({
        id: item.id,
        path: item.path ?? item.label,
        origin: item.origin ?? entry.label,
        included: item.included,
        note: item.note,
      })),
  ),
)
const backupFiles = computed<BackupFile[]>(() => selection.selection.value?.files ?? [])

function openRestore(name?: string): void {
  restoreSource.value = name === undefined ? null : { kind: 'stored', name }
  restoreOpen.value = true
}

/** Open the capture dialog, fetching the tree it edits if this page has not got it yet. */
function openCreateBackup(): void {
  void selection.load()
  createBackupOpen.value = true
}

/** Open the scope dialog, which edits the same tree. */
function openScope(): void {
  void selection.load()
  scopeOpen.value = true
}

/** What the last created archive wants a person to look at (an empty declared path, say). */
const backupWarnings = ref<string[]>([])

function onBackupDone(result: string, warnings: string[] = []): void {
  backupError.value = null
  backupMessage.value = result
  backupWarnings.value = warnings
  // The archive list is the selection's, not the frame's.
  selection.invalidate()
  void control.refresh()
}

function onRestoreDone(result: string): void {
  backupError.value = null
  backupMessage.value = result
  backupWarnings.value = []
  void control.refresh()
}

async function changeBackup(change: () => Promise<unknown>): Promise<void> {
  backupBusy.value = true
  backupError.value = null
  try {
    await change()
    await selection.load()
    await control.refresh()
  }
  catch (caught) {
    backupError.value = errorMessage(caught)
  }
  finally {
    backupBusy.value = false
  }
}

const removeBackup = (name: string): Promise<void> => changeBackup(() => api.deleteBackup(name))
const copyBackup = (name: string): Promise<void> => changeBackup(() => api.copyBackup(name))
</script>

<template>
  <section class="pane">
    <div class="pane__head">
      <span class="pane__title">backups</span>
      <span class="view__spacer" />
      <span class="mono faint">{{ backupsView?.dir ?? '—' }}</span>
    </div>
    <div class="pane__body">
      <div class="group">
        <div class="grid">
          <ToggleSwitch v-model="form.enabled" label="allow backups" />
          <label class="field">
            <span class="field__label">keep</span>
            <input v-model.number="form.keep" inputmode="numeric">
          </label>
          <ToggleSwitch v-model="form.scheduleEnabled" label="automatic backups" />
          <template v-if="form.scheduleEnabled">
            <label class="field">
              <span class="field__label">every (hours)</span>
              <input v-model.number="form.scheduleHours" inputmode="numeric">
            </label>
            <label class="field">
              <span class="field__label">keep automatic</span>
              <input v-model.number="form.scheduleKeep" inputmode="numeric">
            </label>
            <div class="field grid__full">
              <span class="field__label">what an automatic backup contains</span>
              <div class="actions actions--start">
                <span class="mono faint">{{ scopeSummary }}</span>
                <button type="button" class="btn btn--xs" :disabled="backupsView === null" @click="openScope()">
                  choose…
                </button>
              </div>
              <span class="field__hint">
                Leave it alone for everything — which is also what covers a workspace added later.
              </span>
            </div>
            <!-- Absent on an older panel, which would refuse the setting. -->
            <ScheduleEncryption
              v-if="backupsView?.schedulePasswordSet !== undefined"
              v-model:encrypt="form.scheduleEncrypt"
              :password-set="backupsView.schedulePasswordSet"
              @changed="control.refresh()"
            />
          </template>
          <!-- Absent on an older panel, which would refuse the setting. -->
          <OffsiteCopy v-if="backupsView?.copies !== undefined" v-model:form="form.offsite" :copies="backupsView.copies" />
          <label class="field grid__full">
            <span class="field__label">extra paths <small>one per line</small></span>
            <textarea v-model="form.includePaths" rows="2" spellcheck="false" placeholder="{home}/myapp-data" />
          </label>
        </div>
        <p class="note">
          Config, secrets and TLS are captured unless a backup leaves them out. Data paths come
          from each entry's <code>dataEnvs</code> (see the server editor) and
          <code>backupPaths</code>; a path already covered by a declared parent is skipped.
          <template v-if="backupPaths.length > 0">
            <br>Declared:
            <template v-for="entry in backupPaths" :key="`${entry.origin}:${entry.path}`">
              <code>{{ entry.path }}</code>
              <em v-if="!entry.included" class="warn"> (skipped — {{ entry.note }})</em>
              <em v-else class="dim"> ({{ entry.origin }})</em>{{ ' ' }}
            </template>
          </template>
        </p>
      </div>

      <div v-if="form.enabled" class="group">
        <div class="group__head">
          <span class="group__title">create</span>
          <span class="group__note">pick what the archive captures before it is written</span>
        </div>
        <div class="actions actions--start">
          <button
            type="button"
            class="btn btn--sm btn--primary"
            :disabled="backupsView === null"
            @click="openCreateBackup()"
          >
            create backup…
          </button>
        </div>
      </div>
      <div v-else class="group">
        <p class="note note--warn">
          Backups are off — nothing new is archived. Archives already on disk stay
          downloadable and restorable.
        </p>
      </div>

      <div class="group">
        <div class="group__head">
          <span class="group__title">archives</span>
          <span class="view__spacer" />
          <span class="faint">{{ backupFiles.length }} file{{ backupFiles.length === 1 ? '' : 's' }}</span>
        </div>
        <div v-if="backupFiles.length > 0" class="tblwrap">
          <table class="tbl">
            <thead>
              <tr>
                <th class="tbl__keep">
                  archive
                </th>
                <th class="num">
                  size
                </th>
                <th>
                  created
                </th>
                <th class="tbl__actions">
                  actions
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="file in backupFiles" :key="file.name">
                <td class="id tbl__keep">
                  {{ file.name }}
                  <span v-if="file.encrypted" class="chip chip--warn">encrypted</span>
                  <div v-if="file.copy !== undefined" class="dim">
                    {{ describeCopy(file.copy) }}
                  </div>
                </td>
                <td class="num">
                  {{ formatBytes(file.sizeBytes) }}
                </td>
                <td class="dim">
                  {{ formatDateTime(file.createdAt) }}
                </td>
                <td class="tbl__actions">
                  <span class="rowbtns">
                    <a class="btn btn--xs" :href="api.backupDownloadUrl(file.name)">download</a>
                    <button type="button" class="btn btn--xs" :disabled="backupBusy" @click="openRestore(file.name)">
                      restore
                    </button>
                    <button v-if="backupsView?.offsite?.enabled === true" type="button" class="btn btn--xs" :disabled="backupBusy || file.copy?.status === 'running'" @click="copyBackup(file.name)">
                      copy off-site
                    </button>
                    <ConfirmButton
                      label="delete"
                      confirm-label="confirm"
                      tone="danger"
                      :disabled="backupBusy"
                      @confirm="removeBackup(file.name)"
                    />
                  </span>
                </td>
              </tr>
            </tbody>
          </table>
        </div>
        <p v-else class="empty">
          No archives yet.
        </p>
      </div>

      <div class="group">
        <div class="group__head">
          <span class="group__title">restore</span>
          <span class="group__note">a plan lists what the archive holds before anything is written</span>
        </div>
        <div class="actions actions--start">
          <button type="button" class="btn btn--sm" :disabled="backupsView === null" @click="openRestore()">
            restore from an archive…
          </button>
        </div>
      </div>

      <p v-if="backupError" class="note note--error">
        {{ backupError }}
      </p>
      <p v-if="backupMessage" class="note note--ok">
        {{ backupMessage }}
      </p>
      <div v-if="backupMessage && backupWarnings.length > 0" class="note note--warn">
        the archive was written; worth a look:
        <ul>
          <li v-for="warning in backupWarnings" :key="warning">
            {{ warning }}
          </li>
        </ul>
      </div>
    </div>
  </section>

  <BackupDialog
    :open="createBackupOpen"
    :selection="selection.selection.value"
    @close="createBackupOpen = false"
    @done="onBackupDone"
  />
  <RestoreDialog
    :open="restoreOpen"
    :files="backupFiles"
    :initial="restoreSource"
    @close="restoreOpen = false"
    @done="onRestoreDone"
  />
  <ScheduleScope
    v-model:scope="form.scheduleScope"
    :open="scopeOpen"
    :selection="selection.selection.value"
    @close="scopeOpen = false"
  />
</template>
