<script setup lang="ts">
import type { SettingsView } from '@/lib/api'
import { errorMessage } from '@shared/error-message'
import { ref } from 'vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import * as api from '@/lib/api'
import { formatDateTime } from '@/lib/format'

/** The installed UI build: replace it, or go back to the stock one. */
defineProps<{ ui: SettingsView['ui'] | null }>()
const emit = defineEmits<{ changed: [ui: SettingsView['ui']] }>()

const uiFile = ref<File | null>(null)
const uiBusy = ref(false)
const uiMessage = ref<string | null>(null)
const uiError = ref<string | null>(null)

function pickUiFile(event: Event): void {
  uiFile.value = (event.target as HTMLInputElement).files?.[0] ?? null
}

async function installUi(): Promise<void> {
  if (uiFile.value === null) {
    uiError.value = 'choose a .zip first'
    return
  }
  uiBusy.value = true
  uiError.value = null
  uiMessage.value = null
  try {
    const result = await api.uploadUi(uiFile.value)
    emit('changed', result.ui)
    uiFile.value = null
    uiMessage.value = `installed ${result.meta?.name ?? 'UI'} — refresh to load it`
  }
  catch (caught) {
    uiError.value = errorMessage(caught)
  }
  finally {
    uiBusy.value = false
  }
}

async function revertUi(): Promise<void> {
  uiBusy.value = true
  uiError.value = null
  uiMessage.value = null
  try {
    const result = await api.revertUi()
    emit('changed', result.ui)
    uiMessage.value = result.removed ? 'stock UI restored — refresh to load it' : 'no custom UI was installed'
  }
  catch (caught) {
    uiError.value = errorMessage(caught)
  }
  finally {
    uiBusy.value = false
  }
}
</script>

<template>
  <section class="pane">
    <div class="pane__head">
      <span class="pane__title">interface</span>
      <span class="view__spacer" />
      <span v-if="ui?.custom" class="chip chip--accent">custom ui</span>
      <span v-else class="chip chip--neutral">stock ui</span>
    </div>
    <div class="pane__body">
      <div class="group">
        <p class="note">
          Upload a static build as a <code>.zip</code> with <code>index.html</code> at the
          root to replace the panel UI; it may come from any framework. Reverting puts the
          bundled stock panel back.
        </p>
        <div class="grid grid--wide">
          <label class="field">
            <span class="field__label">install a ui build (.zip)</span>
            <input type="file" accept=".zip,application/zip" @change="pickUiFile">
          </label>
          <label class="field">
            <span class="field__label">installed into</span>
            <input :value="ui?.dir ?? '—'" disabled>
          </label>
        </div>
        <div v-if="ui?.meta" class="row">
          <span class="faint">current:</span>
          <span class="mono">{{ ui.meta.name }}</span>
          <!-- A part the metadata does not record is left out: absent is never 0 (or 1970). -->
          <span v-if="ui.meta.version != null" class="faint">v{{ ui.meta.version }}</span>
          <span v-if="ui.meta.files !== undefined" class="faint">· {{ ui.meta.files }} files</span>
          <span v-if="ui.meta.uploadedAt !== undefined" class="faint">· {{ formatDateTime(ui.meta.uploadedAt) }}</span>
        </div>
        <p v-if="uiError" class="note note--error">
          {{ uiError }}
        </p>
        <p v-if="uiMessage" class="note note--ok">
          {{ uiMessage }}
        </p>
        <div class="actions actions--start">
          <ConfirmButton
            v-if="ui?.custom"
            label="Revert to stock"
            confirm-label="Confirm revert"
            tone="danger"
            title="Delete the uploaded UI?"
            hint="It is deleted, not archived — re-installing means uploading the zip again."
            :disabled="uiBusy"
            @confirm="revertUi"
          />
          <button type="button" class="btn btn--sm btn--primary" :disabled="uiBusy || uiFile === null" @click="installUi">
            Install UI
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
