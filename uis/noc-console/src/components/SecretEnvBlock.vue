<script setup lang="ts">
import { useSecretValues } from '@ui-shared/useSecretValues'
import { computed } from 'vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import * as api from '@/lib/api'

/**
 * A server's secret values: the names that have one, and a masked box to set or clear each.
 * Never shows a value and never receives one: `secretEnvSet` on the view says which declared names
 * have a value, and the write-only route takes one. The route refuses a name the config does not
 * declare.
 */
const props = defineProps<{
  serverId: string
  /** From the view: the declared names whose values are stored. */
  setNames: string[]
  workspaceId: string
  /** The names as the **form draft** lists them, so a box appears as its name is typed. */
  declared: string[]
  /** What the **stored** config declares. */
  savedDeclared: string[]
  /** The running process, if any: it keeps the values it was started with. */
  pid?: number | null
}>()

const emit = defineEmits<{ changed: [] }>()

const { drafts, busy, error, done, needsRestart, isSet, unsaved, save, remove, take, storeMoved } = useSecretValues({
  declared: () => props.declared,
  savedDeclared: () => props.savedDeclared,
  setNames: () => props.setNames,
  write: body => api.setServerSecrets(props.serverId, body, props.workspaceId),
  pid: () => props.pid ?? null,
  changed: () => emit('changed'),
})

const message = computed(() => {
  if (done.value === null)
    return null
  return done.value.action === 'saved' ? `${done.value.name} was stored` : `${done.value.name} was removed`
})

defineExpose({ take, storeMoved })
</script>

<template>
  <section class="group">
    <h4 class="group__title">
      secret values
    </h4>
    <p class="faint" style="font-size: 11px">
      written to the workspace secrets file and never sent back by the panel — only whether a value exists
    </p>
    <p v-if="declared.length === 0" class="faint" style="font-size: 11px">
      this entry declares no secret names yet — add them in secret env names
    </p>
    <p v-else-if="declared.some(name => unsaved(name))" class="note note--warn" style="font-size: 11px">
      a new name can take a value once the config is saved — the panel refuses a value for a name the
      stored entry does not declare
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
          :placeholder="unsaved(name) ? 'save the config first' : isSet.has(name) ? 'a value is stored — enter a new one to replace it' : 'enter a value…'"
          :aria-label="name"
          :disabled="unsaved(name)"
          @keydown.enter.prevent="save(name)"
        >
        <button type="button" class="btn btn--sm" :disabled="unsaved(name) || busy === name || (drafts[name] ?? '').length === 0" @click="save(name)">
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
    <p v-else-if="message" class="note" :class="{ 'note--warn': needsRestart }">
      {{ message }}{{ needsRestart ? ' — the running process keeps what it was started with until you restart the server' : '' }}
    </p>
  </section>
</template>
