<script setup lang="ts">
import { errorMessage } from '@shared/error-message'
import { ref } from 'vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import * as api from '@/lib/api'

/**
 * Encryption of automatic archives. The switch belongs to the page's own save; the password is a
 * secret, so it goes straight to its write-only route and never into the form or its diff.
 */
const props = defineProps<{ passwordSet: boolean }>()
const emit = defineEmits<{ changed: [] }>()
const encrypt = defineModel<boolean>('encrypt', { required: true })

const password = ref('')
const busy = ref(false)
const error = ref<string | null>(null)

async function run(action: () => Promise<unknown>): Promise<void> {
  busy.value = true
  error.value = null
  try {
    await action()
    password.value = ''
    emit('changed')
  }
  catch (caught) {
    error.value = errorMessage(caught)
  }
  finally {
    busy.value = false
  }
}

const store = (): Promise<void> => run(() => api.saveBackupPassword(password.value))
const forget = (): Promise<void> => run(() => api.clearBackupPassword())
</script>

<template>
  <div class="field grid__full">
    <ToggleSwitch
      v-model="encrypt"
      label="encrypt automatic backups"
      :hint="props.passwordSet ? 'with the password stored below' : 'store a password first'"
      :disabled="!props.passwordSet && !encrypt"
    />
    <form class="actions actions--start" @submit.prevent="store()">
      <label class="field">
        <span class="field__label">backup password</span>
        <input
          v-model="password"
          type="password"
          autocomplete="new-password"
          maxlength="512"
          :placeholder="props.passwordSet ? 'stored — type to replace' : 'not set'"
        >
      </label>
      <button type="submit" class="btn btn--xs" :disabled="busy || password.length === 0">
        store password
      </button>
      <ConfirmButton
        v-if="props.passwordSet"
        label="forget password"
        confirm-label="confirm forget"
        title="Forget the backup password?"
        hint="Archives already encrypted with it still need it to open."
        tone="danger"
        :disabled="busy"
        @confirm="forget()"
      />
    </form>
    <p v-if="error !== null" class="note note--error">
      {{ error }}
    </p>
    <p class="note note--warn">
      Keep this password somewhere other than this machine. The panel never shows it again and never puts it in
      an archive: if the machine is lost, only your own copy opens the encrypted backups.
    </p>
  </div>
</template>
