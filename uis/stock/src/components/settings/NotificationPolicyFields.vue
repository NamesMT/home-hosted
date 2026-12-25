<script setup lang="ts">
import type { PolicyForm } from '@/components/settings/settingsForm'
import { msToSeconds, secondsToMsOr } from '@shared/ui-format'
import { computed } from 'vue'
import NumberField from '@/components/ui/NumberField.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { t } from '@/i18n'

/**
 * The event toggles and the throttle, for the general block or for a destination that has opted
 * into its own settings.
 */
const policy = defineModel<PolicyForm>({ required: true })

const toggles = computed(() => [
  { key: 'onCrash' as const, label: t('settings.telegram.onCrash') },
  { key: 'onUnhealthy' as const, label: t('settings.telegram.onUnhealthy') },
  { key: 'onForcedRestart' as const, label: t('settings.telegram.onForcedRestart') },
  { key: 'onRecovered' as const, label: t('settings.telegram.onRecovered') },
  { key: 'onHost' as const, label: t('settings.telegram.onHost'), hint: t('settings.telegram.onHostHint') },
  { key: 'onDdns' as const, label: t('settings.telegram.onDdns'), hint: t('settings.telegram.onDdnsHint') },
  { key: 'onBackup' as const, label: t('settings.telegram.onBackup'), hint: t('settings.telegram.onBackupHint') },
  { key: 'onCertificate' as const, label: t('settings.telegram.onCertificate'), hint: t('settings.telegram.onCertificateHint') },
  { key: 'onAccess' as const, label: t('settings.telegram.onAccess'), hint: t('settings.telegram.onAccessHint') },
])
</script>

<!--
  A single root element, not a fragment: slotted into a `FieldGroup`'s grid, a bare `<template
  v-for>` beside another root makes the component render **nothing at all**, with no error.
-->
<template>
  <div class="contents">
    <ToggleSwitch
      v-for="toggle in toggles"
      :key="toggle.key"
      v-model="policy[toggle.key]"
      :label="toggle.label"
      :hint="toggle.hint"
    />
    <!--
      Shown in seconds, stored and compared in ms, so visiting a page cannot rewrite a value. A
      cleared box reports `NaN`, which the patch schema refuses, so it keeps what the field held.
    -->
    <NumberField
      :model-value="msToSeconds(policy.cooldownMs)"
      :label="t('settings.telegram.cooldown')"
      :min="0"
      :hint="t('settings.telegram.cooldownHint')"
      @update:model-value="policy.cooldownMs = secondsToMsOr($event, policy.cooldownMs)"
    />
  </div>
</template>
