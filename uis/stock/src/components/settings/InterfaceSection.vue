<script setup lang="ts">
import type { UpdateView } from '@shared/contracts'
import type { UiStatus } from '@/lib/api'
import { errorMessage } from '@shared/error-message'
import { computed, ref } from 'vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import Notice from '@/components/settings/Notice.vue'
import AppButton from '@/components/ui/AppButton.vue'
import CopyButton from '@/components/ui/CopyButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import TextField from '@/components/ui/TextField.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import TransText from '@/components/ui/TransText.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'
import { formatDateTime } from '@/lib/format'

const props = defineProps<{
  ui: UiStatus | null
  panelVersion: string | null
  labelDirty: boolean
  /** A panel that predates the update check refuses the setting, so it is not offered. */
  updateSupported?: boolean
  update?: UpdateView | null
}>()
const emit = defineEmits<{ changed: [], resetLabel: [] }>()

/** `control.label`: what this panel calls itself in the shell. */
const label = defineModel<string>('label', { required: true })
const updateCheck = defineModel<boolean>('updateCheck', { default: false })

/** What the last check learned; the notice above the page carries the release itself. */
const updateState = computed(() => {
  const update = props.update
  if (update == null)
    return null
  const checked = update.checkedAt === null ? t('settings.interface.updateNever') : t('settings.interface.updateChecked', { time: formatDateTime(update.checkedAt), version: update.latest ?? '—' })
  return update.error === null ? checked : `${checked} · ${t('settings.interface.updateFailed', { error: update.error })}`
})

const file = ref<File | null>(null)
const busy = ref(false)
const message = ref<string | null>(null)
const error = ref<string | null>(null)

const source = computed(() => {
  const ui = props.ui
  if (ui === null)
    return t('common.unknown')
  if (!ui.custom)
    return t('settings.interface.sourceStock')
  const meta = ui.meta
  return meta === null
    ? t('settings.interface.sourceCustom')
    : `${t('settings.interface.sourceCustom')} · ${meta.name ?? t('settings.interface.unnamed')}${meta.version == null ? '' : ` ${meta.version}`}`
})

const uploaded = computed(() => {
  const meta = props.ui?.meta
  if (meta == null)
    return null
  // A part the metadata does not record is left out: a hand-dropped UI has no count, and absent is never 0.
  const parts = [
    meta.files === undefined ? null : t('settings.interface.fileCount', { count: meta.files }),
    meta.uploadedAt === undefined ? null : formatDateTime(meta.uploadedAt),
  ].filter(part => part !== null)
  return parts.length === 0 ? null : parts.join(' · ')
})

function pick(event: Event): void {
  file.value = (event.target as HTMLInputElement).files?.[0] ?? null
  message.value = null
  error.value = null
}

async function install(): Promise<void> {
  if (file.value === null)
    return
  busy.value = true
  error.value = null
  message.value = null
  try {
    const result = await api.uploadUi(file.value)
    message.value = t('settings.interface.installed', { name: result.meta?.name ?? t('settings.interface.yourBuild') })
    file.value = null
    emit('changed')
  }
  catch (caught) {
    error.value = errorMessage(caught)
  }
  finally {
    busy.value = false
  }
}

/**
 * Back to the stock panel.
 *
 * The confirmation is `ConfirmButton`'s popover, not a second press on this button: `revert()`
 * deletes `$HHOSTED_HOME/.hh/.ui` with no archive, so an impatient double click would destroy a
 * build the person may have no other copy of.
 */
async function revert(): Promise<void> {
  busy.value = true
  error.value = null
  try {
    const result = await api.revertUi()
    message.value = result.removed ? t('settings.interface.restored') : t('settings.interface.nothingInstalled')
    emit('changed')
  }
  catch (caught) {
    error.value = errorMessage(caught)
  }
  finally {
    busy.value = false
  }
}
</script>

<template>
  <FieldGroup
    :description="t('settings.interface.description')"
  >
    <div class="flex min-w-0 flex-col gap-1 sm:col-span-2">
      <span class="text-xs font-medium text-muted">{{ t('settings.interface.currentlyServing') }}</span>
      <div class="flex items-center gap-1.5 rounded-control border border-line bg-page/60 px-2.5 py-1.5">
        <span class="min-w-0 flex-1 truncate font-mono text-xs text-ink">{{ source }}</span>
        <CopyButton :value="ui?.dir ?? ''" :label="t('settings.interface.copyDirectory')" />
      </div>
      <p class="text-2xs leading-4 text-faint">
        <span v-if="uploaded">{{ uploaded }} · </span>
        <code>{{ ui?.dir ?? '—' }}</code>
      </p>
    </div>

    <div class="flex min-w-0 flex-col gap-1 sm:col-span-2">
      <span class="text-xs font-medium text-muted">{{ t('settings.interface.panelVersion') }}</span>
      <div class="flex items-center gap-1.5 rounded-control border border-line bg-page/60 px-2.5 py-1.5">
        <span class="min-w-0 flex-1 truncate font-mono text-xs text-ink">{{ t('app.name') }} {{ props.panelVersion ?? t('common.unknown') }}</span>
        <CopyButton v-if="props.panelVersion" :value="props.panelVersion" :label="t('settings.interface.copyPanelVersion')" />
      </div>
      <p class="text-2xs leading-4 text-faint">
        <TransText k="settings.interface.panelVersionHint">
          <template #command>
            <code>home-hosted status</code>
          </template>
        </TransText>
      </p>
    </div>

    <div v-if="props.updateSupported" class="flex min-w-0 flex-col gap-1 sm:col-span-2">
      <ToggleSwitch v-model="updateCheck" :label="t('settings.interface.updateCheck')" :hint="t('settings.interface.updateCheckHint')" wide />
      <p v-if="updateState" class="text-2xs leading-4 text-faint">
        {{ updateState }}
      </p>
    </div>

    <TextField
      v-model="label"
      :label="t('settings.interface.panelName')"
      :hint="t('settings.interface.panelNameHint')"
      wide
    />

    <label class="flex min-w-0 flex-col gap-1 sm:col-span-2">
      <span class="text-xs font-medium text-muted">{{ t('settings.interface.uploadLabel') }}</span>
      <input
        type="file"
        accept=".zip,application/zip"
        class="rounded-control border border-line bg-page/60 px-2.5 py-1.5 text-xs text-ink file:mr-2 file:rounded file:border-0 file:bg-line file:px-2 file:py-1 file:text-xs"
        :disabled="busy"
        @change="pick"
      >
    </label>

    <Notice v-if="error" tone="warn" :title="error" />
    <Notice v-else-if="message" tone="ok" :title="message" />

    <p class="text-2xs leading-4 text-faint sm:col-span-2">
      <TransText k="settings.interface.docsHint">
        <template #docs>
          <code>docs/UI_CREATION.md</code>
        </template>
        <template #command>
          <code>home-hosted ui-revert</code>
        </template>
      </TransText>
    </p>

    <template #actions>
      <AppButton size="xs" variant="ghost" :disabled="!props.labelDirty" @click="emit('resetLabel')">
        {{ t('settings.interface.resetName') }}
      </AppButton>
      <ConfirmButton
        v-if="ui?.custom"
        :label="t('settings.interface.revertToStock')"
        :confirm-label="t('settings.interface.confirmRevert')"
        :title="t('settings.interface.revertTitle')"
        :hint="t('settings.interface.revertHint')"
        size="xs"
        variant="ghost"
        confirm-variant="danger"
        :disabled="busy"
        @confirm="revert"
      />
      <AppButton size="xs" variant="primary" :disabled="busy || file === null" @click="install">
        {{ t('settings.interface.install') }}
      </AppButton>
    </template>
  </FieldGroup>
</template>
