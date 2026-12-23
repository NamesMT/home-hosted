<script setup lang="ts">
import type { OffsiteForm } from '@shared/backup-offsite-form'
import type { BackupCopiesView } from '@shared/contracts'
import Notice from '@/components/settings/Notice.vue'
import { secondsModel } from '@/components/settings/settingsForm'
import NumberField from '@/components/ui/NumberField.vue'
import TextAreaField from '@/components/ui/TextAreaField.vue'
import TextField from '@/components/ui/TextField.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import { t } from '@/i18n'
import { copyStatusLine } from '@/lib/backup-copy'
import { formatDateTime } from '@/lib/format'

/** The command that copies each archive to a second place, and how the last copies went. */
const props = defineProps<{ copies: BackupCopiesView }>()
const form = defineModel<OffsiteForm>('form', { required: true })

const HOUR_MS = 3_600_000
const timeout = secondsModel(() => form.value.timeoutMs, value => (form.value.timeoutMs = value), HOUR_MS)
const verifyTimeout = secondsModel(() => form.value.verifyTimeoutMs, value => (form.value.verifyTimeoutMs = value), HOUR_MS)
/** Shown as they are typed, so the catalog's own placeholders are filled with themselves. */
const PLACEHOLDERS = { archive: '{archive}', name: '{name}' }
</script>

<template>
  <div class="grid grid-cols-1 gap-3 sm:col-span-2 sm:grid-cols-2">
    <ToggleSwitch v-model="form.enabled" :label="t('settings.offsite.title')" :hint="t('settings.offsite.hint')" wide />
    <template v-if="form.enabled">
      <div v-if="props.copies.failing !== undefined" class="sm:col-span-2">
        <Notice tone="danger" :title="t('settings.offsite.failing', { when: formatDateTime(props.copies.failing.since) })">
          {{ props.copies.failing.reason }}
        </Notice>
      </div>
      <p class="break-words text-2xs text-muted sm:col-span-2" role="status">
        <template v-if="props.copies.last !== undefined">
          <span class="font-mono">{{ props.copies.last.archive }}</span> · {{ copyStatusLine(props.copies.last) }}
        </template>
        <template v-else>
          {{ t('settings.offsite.none') }}
        </template>
      </p>
      <TextField v-model="form.command" :label="t('settings.offsite.command')" :hint="t('settings.offsite.commandHint')" placeholder="rclone" spellcheck="false" />
      <NumberField v-model="timeout" :label="t('settings.offsite.timeout')" :min="1" :max="86400" />
      <TextAreaField v-model="form.args" :label="t('settings.offsite.args')" :hint="t('settings.offsite.argsHint', PLACEHOLDERS)" placeholder="copy&#10;{archive}&#10;remote:backups" />
      <ToggleSwitch v-model="form.allowUnencrypted" :label="t('settings.offsite.unencrypted')" :hint="t('settings.offsite.unencryptedHint')" wide />
      <div v-if="form.allowUnencrypted" class="sm:col-span-2">
        <Notice tone="warn">
          {{ t('settings.offsite.unencryptedWarning') }}
        </Notice>
      </div>
      <TextField v-model="form.verifyCommand" :label="t('settings.offsite.verify')" :hint="t('settings.offsite.verifyHint')" spellcheck="false" />
      <!-- Kept while filled in, so clearing the program does not hide what the panel would refuse. -->
      <template v-if="form.verifyCommand.length > 0 || form.verifyArgs.length > 0 || form.expectSha256">
        <NumberField v-model="verifyTimeout" :label="t('settings.offsite.verifyTimeout')" :min="1" :max="86400" />
        <TextAreaField v-model="form.verifyArgs" :label="t('settings.offsite.verifyArgs')" />
        <ToggleSwitch v-model="form.expectSha256" :label="t('settings.offsite.sha')" :hint="t('settings.offsite.shaHint')" wide />
      </template>
    </template>
  </div>
</template>
