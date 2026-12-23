<script setup lang="ts">
import { Lock } from '@lucide/vue'
import { computed, reactive, ref, watch } from 'vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import AppButton from '@/components/ui/AppButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'

/**
 * A server's secret environment: the **names**, which have a value, and a way to set or clear one.
 * Never shows a value and never receives one: `secretEnvSet` on the view says which declared names
 * have a value, and a masked box writes one through the write-only route. The route refuses a name
 * the entry does not declare, so only declared names are offered.
 */
const props = defineProps<{
  serverId: string
  /** The names to offer a box for: the **live form draft**, so a box appears as its name is typed. */
  declared: string[]
  /** The names that have a value, from the view. Empty on a panel that predates the field. */
  setNames: string[]
  workspaceId: string
  /**
   * What the **stored** entry declares. The route refuses any other name, so a typed-but-unsaved
   * one cannot be given a value yet.
   */
  savedDeclared: string[]
}>()

const emit = defineEmits<{ changed: [] }>()

/** The names the entry declares, in the order the draft lists them. */
const declared = computed(() => props.declared)
const saved = computed(() => new Set(props.savedDeclared))
/** Which of them have a value. Always a subset of `declared`; a name absent here has none. */
const isSet = computed(() => new Set(props.setNames))

const drafts = reactive<Record<string, string>>({})
const busy = ref<string | null>(null)
/** Typed in the form but not in the saved config: its box is inert until it is saved. */
const unsaved = (name: string): boolean => !saved.value.has(name)
const error = ref<string | null>(null)
const message = ref<string | null>(null)

/** Keep a box in step with what is declared, without ever seeding it from a value (there is none). */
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
  // Blank means "do not touch it"; Remove is the way to clear a name.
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
    // Cleared the moment it is stored: the value must not sit in the page's model after the write.
    drafts[name] = ''
    message.value = t('secretEnv.saved', { name })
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
    message.value = t('secretEnv.removed', { name })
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
  <FieldGroup
    :title="t('secretEnv.valuesTitle')"
    :description="t('secretEnv.valuesDescription')"
    :columns="2"
  >
    <p v-if="declared.length === 0" class="text-2xs leading-4 text-faint sm:col-span-2">
      {{ t('secretEnv.valuesEmpty') }}
    </p>
    <p v-else-if="declared.some(name => unsaved(name))" class="text-2xs leading-4 text-warn sm:col-span-2">
      {{ t('secretEnv.saveFirstHint') }}
    </p>
    <div v-for="name in declared" :key="name" class="flex flex-col gap-1.5 sm:col-span-2">
      <div class="flex items-center gap-2">
        <Lock class="size-3 shrink-0 text-faint" />
        <span class="font-mono text-xs text-ink">{{ name }}</span>
        <span
          v-if="unsaved(name)"
          class="rounded-full bg-warn-soft px-1.5 py-px text-2xs text-warn"
        >{{ t('secretEnv.unsaved') }}</span>
        <span
          v-else-if="isSet.has(name)"
          class="rounded-full bg-accent-soft px-1.5 py-px text-2xs text-accent"
        >{{ t('secretEnv.isSet') }}</span>
        <span v-else class="text-2xs text-faint">{{ t('secretEnv.notSet') }}</span>
      </div>
      <div class="flex items-center gap-2">
        <!--
          `new-password`, so a browser never fills in a saved one. The panel never sends a value back,
          so this box is always empty.
        -->
        <input
          v-model="drafts[name]"
          type="password"
          autocomplete="new-password"
          spellcheck="false"
          class="w-full min-w-0 rounded-control border border-line bg-page/60 px-2.5 py-1.5 font-mono text-xs text-ink placeholder:text-faint focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25"
          :placeholder="unsaved(name) ? t('secretEnv.saveFirst') : isSet.has(name) ? t('secretEnv.placeholderSet') : t('secretEnv.placeholder')"
          :aria-label="name"
          :disabled="unsaved(name)"
          @keydown.enter.prevent="save(name)"
        >
        <AppButton size="sm" :disabled="unsaved(name) || busy === name || (drafts[name] ?? '').length === 0" @click="save(name)">
          {{ t('secretEnv.save') }}
        </AppButton>
        <!-- Irreversible: the panel never shows a stored value back. -->
        <ConfirmButton
          v-if="isSet.has(name)"
          size="sm"
          variant="ghost"
          :label="t('secretEnv.remove')"
          :confirm-label="t('common.confirm')"
          :disabled="busy === name"
          :title="t('secretEnv.removeTitle', { name })"
          :hint="t('secretEnv.removeHint')"
          @confirm="remove(name)"
        />
      </div>
    </div>
    <p v-if="error" class="text-2xs leading-4 text-danger sm:col-span-2">
      {{ error }}
    </p>
    <p v-else-if="message" class="text-2xs leading-4 text-accent sm:col-span-2">
      {{ message }}
    </p>
  </FieldGroup>
</template>
