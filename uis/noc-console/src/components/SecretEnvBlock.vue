<script setup lang="ts">
import { computed, reactive, ref, watch } from 'vue'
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
}>()

const emit = defineEmits<{ changed: [] }>()

const declared = computed(() => props.declared)
const saved = computed(() => new Set(props.savedDeclared))
/** A name typed in the form but not yet in the stored config: the route would refuse its value. */
const unsaved = (name: string): boolean => !saved.value.has(name)
const isSet = computed(() => new Set(props.setNames))

/** One box per declared name, always blank — a blank box means "leave it alone". */
const drafts = reactive<Record<string, string>>({})
const busy = ref<string | null>(null)
const error = ref<string | null>(null)
const message = ref<string | null>(null)

watch(declared, (names) => {
  for (const name of names) {
    if (drafts[name] === undefined)
      drafts[name] = ''
  }
  for (const name of Object.keys(drafts)) {
    if (!names.includes(name))
      delete drafts[name]
  }
}, { immediate: true })

async function save(name: string): Promise<void> {
  const value = drafts[name] ?? ''
  // Blank is "do not touch"; Remove is how a name is cleared.
  if (value.length === 0)
    return
  // The route would answer 400: the disabled box's rule, for a keyboard submit.
  if (unsaved(name))
    return
  busy.value = name
  error.value = null
  message.value = null
  try {
    await api.setServerSecrets(props.serverId, { set: { [name]: value } }, props.workspaceId)
    // Cleared the moment it is stored, so the value does not sit in the page's model afterwards.
    drafts[name] = ''
    message.value = `${name} was stored`
    emit('changed')
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = null
  }
}

async function remove(name: string): Promise<void> {
  busy.value = name
  error.value = null
  message.value = null
  try {
    await api.setServerSecrets(props.serverId, { unset: [name] }, props.workspaceId)
    message.value = `${name} was removed`
    emit('changed')
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = null
  }
}

/** Values the form moved here out of plain `env`: stored by the form's own Save, not by a button each. */
const moved = new Set<string>()

defineExpose({
  /** Puts a moved value in its box. The box itself stays shut until the name is saved. */
  take(name: string, value: string): void {
    drafts[name] = value
    moved.add(name)
  },
  /** Stores what was moved, once the saved config declares it. False when the panel refused; the error is shown here. */
  async storeMoved(): Promise<boolean> {
    const set = Object.fromEntries([...moved].filter(name => (drafts[name] ?? '').length > 0).map(name => [name, drafts[name]!]))
    if (Object.keys(set).length === 0)
      return true
    error.value = null
    try {
      await api.setServerSecrets(props.serverId, { set }, props.workspaceId)
    }
    catch (caught) {
      error.value = caught instanceof Error ? caught.message : String(caught)
      return false
    }
    for (const name of Object.keys(set))
      drafts[name] = ''
    moved.clear()
    return true
  },
})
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
    <p v-else-if="message" class="note">
      {{ message }}
    </p>
  </section>
</template>
