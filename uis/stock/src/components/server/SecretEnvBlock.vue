<script setup lang="ts">
import { Lock } from '@lucide/vue'
import { useSecretValues } from '@ui-shared/useSecretValues'
import { computed } from 'vue'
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
  return done.value.action === 'saved' ? t('secretEnv.saved', { name: done.value.name }) : t('secretEnv.removed', { name: done.value.name })
})

defineExpose({ take, storeMoved })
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
      <span v-if="needsRestart" class="text-warn">{{ t('secretEnv.needsRestart') }}</span>
    </p>
  </FieldGroup>
</template>
