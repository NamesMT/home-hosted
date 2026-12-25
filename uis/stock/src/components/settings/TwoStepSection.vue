<script setup lang="ts">
import { useTwoStep } from '@ui-shared/useTwoStep'
import { computed } from 'vue'
import Notice from '@/components/settings/Notice.vue'
import AppButton from '@/components/ui/AppButton.vue'
import CopyButton from '@/components/ui/CopyButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import TextField from '@/components/ui/TextField.vue'
import { useSession } from '@/composables/useSession'
import { t } from '@/i18n'

/** Two-step sign-in of the signed-in account. Nothing to show without one. */
const { session, refresh } = useSession()
const { secret, code, setup, qr, recoveryCodes, busy, error, start, confirm, end, forget } = useTwoStep(refresh)

const on = computed(() => session.value?.twoStep === true || recoveryCodes.value.length > 0)

function submit(): void {
  if (setup.value !== null)
    void confirm()
  else if (on.value)
    void end()
  else void start()
}
</script>

<template>
  <form v-if="session?.accountId !== undefined || recoveryCodes.length > 0" class="mt-3" @submit.prevent="submit">
    <FieldGroup :title="t('settings.twoStep.title', { account: session?.accountId ?? '' })" :description="t(on ? 'settings.twoStep.onDescription' : 'settings.twoStep.offDescription')">
      <div v-if="recoveryCodes.length > 0" class="space-y-2 sm:col-span-2">
        <Notice tone="warn" :title="t('settings.twoStep.recoveryTitle')">
          {{ t('settings.twoStep.recoveryText') }}
        </Notice>
        <div class="flex items-start gap-2">
          <ul class="grid flex-1 grid-cols-1 gap-x-4 gap-y-1 font-mono text-xs text-ink sm:grid-cols-2">
            <li v-for="entry in recoveryCodes" :key="entry" class="select-all">
              {{ entry }}
            </li>
          </ul>
          <CopyButton :value="recoveryCodes.join('\n')" />
        </div>
        <AppButton variant="primary" @click="forget">
          {{ t('settings.twoStep.saved') }}
        </AppButton>
      </div>

      <template v-else-if="setup !== null">
        <div class="flex flex-wrap items-center gap-4 sm:col-span-2">
          <!-- Black on white in both themes: apps misread an inverted code. -->
          <svg v-if="qr" :viewBox="`0 0 ${qr.size} ${qr.size}`" class="size-44 shrink-0 rounded-control bg-white" shape-rendering="crispEdges" role="img" :aria-label="t('settings.twoStep.qr')">
            <path :d="qr.path" fill="#000" />
          </svg>
          <div class="min-w-0 flex-1 space-y-2 text-xs leading-relaxed text-muted">
            <p>{{ t('settings.twoStep.scan') }}</p>
            <p class="flex items-center gap-2">
              <code class="break-all font-mono text-ink">{{ setup.secret }}</code>
              <CopyButton :value="setup.secret" />
            </p>
          </div>
        </div>
        <TextField v-model="code" inputmode="numeric" autocomplete="one-time-code" :label="t('settings.twoStep.code')" />
      </template>

      <template v-else>
        <TextField v-model="secret" type="password" autocomplete="current-password" :label="t('settings.auth.currentPassword')" />
        <TextField v-if="on" v-model="code" autocomplete="one-time-code" :label="t('settings.twoStep.code')" :hint="t('settings.twoStep.codeHint')" />
      </template>

      <div v-if="recoveryCodes.length === 0" class="flex flex-wrap items-center gap-2 sm:col-span-2">
        <AppButton type="submit" :variant="on ? 'danger' : 'primary'" :loading="busy" :disabled="setup === null ? secret.length === 0 || (on && code.length === 0) : code.length === 0">
          {{ t(setup !== null ? 'settings.twoStep.confirm' : on ? 'settings.twoStep.end' : 'settings.twoStep.start') }}
        </AppButton>
        <AppButton v-if="setup !== null" variant="ghost" @click="forget">
          {{ t('common.cancel') }}
        </AppButton>
      </div>
      <Notice v-if="error" tone="danger" class="sm:col-span-2">
        {{ error }}
      </Notice>
    </FieldGroup>
  </form>
</template>
