<script setup lang="ts">
import { Lock } from '@lucide/vue'
import { computed, reactive, ref, watch } from 'vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import AppButton from '@/components/ui/AppButton.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'

/**
 * A **job's** secret values: the names it declares, a masked box for each, and a way to set or
 * clear one.
 * The job half of `SecretEnvBlock.vue`, against the job's own write-only route: a value is never
 * shown and never received, and a blank box means "leave it alone", never "clear it".
 * The names come from the **live draft**, so a box appears as its name is typed. The route refuses
 * a name the stored job does not declare, so a typed-but-unsaved name is marked and its box is
 * inert.
 */
const props = defineProps<{
  /** The job whose values these are. Empty while creating one — the panel keys values by job id. */
  jobId: string
  /** The workspace the job lives in: a job id is unique only inside it. */
  workspaceId: string | null
  /** The names as the **form draft** lists them. */
  declared: string[]
  /** What the **stored** job declares. */
  savedDeclared: string[]
  /** From the view: the declared names whose values are stored. Names only, never values. */
  setNames: string[]
}>()

const emit = defineEmits<{ changed: [] }>()

const declared = computed(() => props.declared)
const saved = computed(() => new Set(props.savedDeclared))
/** Which of them have a value. Always a subset of `declared`; a name absent here has none. */
const isSet = computed(() => new Set(props.setNames))
const noJob = computed(() => props.jobId.trim().length === 0)
/** Typed in the form but not in the stored job: no value until it is saved. */
const unsaved = (name: string): boolean => !saved.value.has(name)
/** A name that cannot take a value right now, and why. */
const inert = (name: string): boolean => noJob.value || unsaved(name)

const drafts = reactive<Record<string, string>>({})
const busy = ref<string | null>(null)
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
  if (inert(name))
    return
  busy.value = name
  error.value = null
  message.value = null
  try {
    await api.setJobSecrets(props.jobId, { set: { [name]: value } }, props.workspaceId)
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
    await api.setJobSecrets(props.jobId, { unset: [name] }, props.workspaceId)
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
</script>

<template>
  <div class="flex flex-col gap-2 sm:col-span-2">
    <div class="flex items-center gap-2">
      <Lock class="size-3 shrink-0 text-faint" />
      <span class="text-2xs font-medium uppercase tracking-wide text-faint">{{ t('secretEnv.valuesTitle') }}</span>
    </div>
    <p class="text-2xs leading-4 text-muted">
      {{ t('secretEnv.valuesDescription') }}
    </p>
    <p v-if="declared.length === 0" class="text-2xs leading-4 text-faint">
      {{ t('secretEnv.valuesEmpty') }}
    </p>
    <p v-else-if="noJob" class="text-2xs leading-4 text-warn">
      {{ t('jobs.secretsNeedJob') }}
    </p>
    <p v-else-if="declared.some(name => unsaved(name))" class="text-2xs leading-4 text-warn">
      {{ t('jobs.secretsSaveFirst') }}
    </p>
    <div v-for="name in declared" :key="name" class="flex flex-col gap-1.5">
      <div class="flex items-center gap-2">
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
          :placeholder="inert(name) ? t('secretEnv.saveFirst') : isSet.has(name) ? t('secretEnv.placeholderSet') : t('secretEnv.placeholder')"
          :aria-label="name"
          :disabled="inert(name)"
          @keydown.enter.prevent="save(name)"
        >
        <AppButton size="sm" :disabled="inert(name) || busy === name || (drafts[name] ?? '').length === 0" @click="save(name)">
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
    <p v-if="error" class="text-2xs leading-4 text-danger">
      {{ error }}
    </p>
    <p v-else-if="message" class="text-2xs leading-4 text-accent">
      {{ message }}
    </p>
  </div>
</template>
