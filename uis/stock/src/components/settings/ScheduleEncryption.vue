<script setup lang="ts">
import { errorMessage } from '@shared/error-message'
import { ref } from 'vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import Notice from '@/components/settings/Notice.vue'
import AppButton from '@/components/ui/AppButton.vue'
import TextField from '@/components/ui/TextField.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'

/**
 * Encryption of automatic archives. The switch belongs to the page's own Save; the password is a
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
  <div class="grid gap-3 sm:col-span-2">
    <ToggleSwitch
      v-model="encrypt"
      :label="t('settings.backups.encrypt')"
      :hint="props.passwordSet ? t('settings.backups.encryptHint') : t('settings.backups.encryptNeedsPassword')"
      :disabled="!props.passwordSet && !encrypt"
    />
    <form class="flex flex-wrap items-end gap-1.5" @submit.prevent="store()">
      <TextField
        v-model="password"
        type="password"
        autocomplete="new-password"
        maxlength="512"
        :label="t('settings.backups.password')"
        :placeholder="props.passwordSet ? t('settings.backups.passwordStored') : t('settings.backups.passwordMissing')"
      />
      <AppButton size="xs" type="submit" :disabled="busy || password.length === 0">
        {{ t('settings.backups.passwordSave') }}
      </AppButton>
      <ConfirmButton
        v-if="props.passwordSet"
        :label="t('settings.backups.passwordClear')"
        :title="t('settings.backups.passwordClear')"
        :hint="t('settings.backups.passwordClearHint')"
        :disabled="busy"
        @confirm="forget()"
      />
    </form>
    <Notice v-if="error !== null" tone="danger">
      {{ error }}
    </Notice>
    <Notice tone="warn" :title="t('settings.backups.passwordKeepTitle')">
      {{ t('settings.backups.passwordKeepText') }}
    </Notice>
  </div>
</template>
