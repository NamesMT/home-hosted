<script setup lang="ts">
import { useSecretValues } from '@ui-shared/useSecretValues'
import { computed } from 'vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import * as api from '@/lib/api'

/**
 * A **job's** secret values: the names that have one, and a masked box to set or clear each.
 * The job half of `SecretEnvBlock.vue`, against the job's own write-only route: a value is never
 * shown and never received.
 * The names come from the **live draft**, so a box appears as its name is typed. The route refuses
 * a name the stored job does not declare, so a typed-but-unsaved name is marked and its box
 * disabled.
 */
const props = defineProps<{
  /** The workspace that owns the job: a job id is unique only inside its workspace. */
  workspaceId: string
  /** The job id whose values these are. Empty while creating — no values can exist yet. */
  jobId: string
  /** The names as the **form draft** lists them. */
  declared: string[]
  /** What the **stored** job declares. */
  savedDeclared: string[]
  /** From the view: the declared names whose values are stored. Names only, never values. */
  setNames: string[]
}>()

const emit = defineEmits<{ changed: [] }>()

const noJob = computed(() => props.jobId.trim().length === 0)
const { drafts, busy, error, done, isSet, unsaved, inert, save, remove } = useSecretValues({
  declared: () => props.declared,
  savedDeclared: () => props.savedDeclared,
  setNames: () => props.setNames,
  blocked: () => noJob.value,
  write: body => api.setJobSecrets(props.jobId, body, props.workspaceId),
  changed: () => emit('changed'),
})

const message = computed(() => {
  if (done.value === null)
    return null
  return done.value.action === 'saved' ? `${done.value.name} was stored` : `${done.value.name} was removed`
})
</script>

<template>
  <section class="group grid__full">
    <div class="group__head">
      <span class="group__title">secret values</span>
    </div>
    <p class="faint" style="font-size: 11px">
      written to the workspace secrets file and never sent back by the panel — only whether a value exists
    </p>
    <p v-if="declared.length === 0" class="faint" style="font-size: 11px">
      this job declares no secret names yet — add them in secret env names
    </p>
    <p v-else-if="noJob" class="note note--warn" style="font-size: 11px">
      a value can be set once the job exists — the panel keys its values by the job id
    </p>
    <p v-else-if="declared.some(name => unsaved(name))" class="note note--warn" style="font-size: 11px">
      a new name can take a value once the job is saved — the panel refuses a value for a name the
      stored job does not declare
    </p>
    <div v-for="name in declared" :key="name" class="field">
      <span class="field__label">
        <span class="mono">{{ name }}</span>
        <span v-if="unsaved(name)" class="chip chip--warn label">needs saving</span>
        <span v-else-if="isSet.has(name)" class="chip chip--ok label">set</span>
        <span v-else class="faint label">— not set</span>
      </span>
      <div class="row">
        <input
          v-model="drafts[name]"
          type="password"
          autocomplete="new-password"
          spellcheck="false"
          :placeholder="noJob ? 'save the job first' : unsaved(name) ? 'save the job first' : isSet.has(name) ? 'a value is stored — enter a new one to replace it' : 'enter a value…'"
          :aria-label="name"
          :disabled="inert(name)"
          @keydown.enter.prevent="save(name)"
        >
        <button type="button" class="btn btn--sm" :disabled="inert(name) || busy === name || (drafts[name] ?? '').length === 0" @click="save(name)">
          save
        </button>
        <!-- Irreversible: the panel never shows a stored value back. -->
        <ConfirmButton
          v-if="isSet.has(name)"
          label="remove"
          confirm-label="confirm remove"
          tone="danger"
          :disabled="busy === name"
          :title="`Remove the stored value for ${name}?`"
          hint="The panel never shows a secret value back, so this one cannot be recovered — you would have to set it again."
          @confirm="remove(name)"
        />
      </div>
    </div>
    <p v-if="error" class="note note--error">
      {{ error }}
    </p>
    <p v-else-if="message" class="note">
      {{ message }}
    </p>
  </section>
</template>
