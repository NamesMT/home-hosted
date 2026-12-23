<script setup lang="ts">
import type { OffsiteForm } from '@shared/backup-offsite-form'
import type { BackupCopiesView } from '@shared/contracts'
import { msToSeconds, secondsToMsOr } from '@shared/ui-format'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { describeCopy } from '@/lib/backupSelection'
import { formatDateTime } from '@/lib/format'
import { secondsOf } from '@/lib/forms'

/** The command that copies each archive to a second place, and how the last copies went. */
const props = defineProps<{ copies: BackupCopiesView }>()
const form = defineModel<OffsiteForm>('form', { required: true })
</script>

<template>
  <ToggleSwitch v-model="form.enabled" class="grid__full" label="copy each archive off this machine" hint="runs a command after every archive, without a shell, one at a time" />
  <template v-if="form.enabled">
    <p v-if="props.copies.failing !== undefined" class="note note--error grid__full">
      automatic copies have been failing since {{ formatDateTime(props.copies.failing.since) }} — {{ props.copies.failing.reason }}
    </p>
    <p class="note grid__full" role="status">
      <template v-if="props.copies.last !== undefined">
        <code>{{ props.copies.last.archive }}</code> {{ describeCopy(props.copies.last) }}
      </template>
      <template v-else>
        No archive has been copied yet.
      </template>
    </p>
    <label class="field">
      <span class="field__label">copy program</span>
      <input v-model="form.command" spellcheck="false" placeholder="rclone">
      <span class="field__hint">a name on the panel's PATH or a full path; keep credentials in the tool's own config</span>
    </label>
    <label class="field">
      <span class="field__label">stop it after (seconds)</span>
      <input :value="msToSeconds(form.timeoutMs)" inputmode="numeric" @input="form.timeoutMs = secondsToMsOr(secondsOf($event), form.timeoutMs)">
    </label>
    <label class="field grid__full">
      <span class="field__label">copy arguments <small>one per line</small></span>
      <textarea v-model="form.args" rows="3" spellcheck="false" placeholder="copy&#10;{archive}&#10;remote:backups" />
      <span class="field__hint"><code v-text="'{archive}'" /> is the archive's path, <code v-text="'{name}'" /> its file name</span>
    </label>
    <ToggleSwitch v-model="form.allowUnencrypted" class="grid__full" label="also send unencrypted archives" hint="when off, an unencrypted archive stays on this machine" />
    <p v-if="form.allowUnencrypted" class="note note--warn grid__full">
      An archive can hold secrets. Whoever can read the second place can read them.
    </p>
    <label class="field">
      <span class="field__label">check program <small>optional</small></span>
      <input v-model="form.verifyCommand" spellcheck="false">
      <span class="field__hint">runs after each copy; any exit code other than 0 means the copy failed</span>
    </label>
    <!-- Kept while filled in, so clearing the program does not hide what the panel would refuse. -->
    <template v-if="form.verifyCommand.length > 0 || form.verifyArgs.length > 0 || form.expectSha256">
      <label class="field">
        <span class="field__label">stop the check after (seconds)</span>
        <input :value="msToSeconds(form.verifyTimeoutMs)" inputmode="numeric" @input="form.verifyTimeoutMs = secondsToMsOr(secondsOf($event), form.verifyTimeoutMs)">
      </label>
      <label class="field grid__full">
        <span class="field__label">check arguments <small>one per line</small></span>
        <textarea v-model="form.verifyArgs" rows="3" spellcheck="false" />
      </label>
      <ToggleSwitch v-model="form.expectSha256" class="grid__full" label="the check must print the archive's SHA-256" hint="shows the contents arrived intact, not only that a file is there" />
    </template>
  </template>
</template>
