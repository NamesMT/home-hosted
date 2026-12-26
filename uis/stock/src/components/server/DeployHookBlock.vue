<script setup lang="ts">
import { useDeployHook } from '@ui-shared/useDeployHook'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import AppButton from '@/components/ui/AppButton.vue'
import CopyButton from '@/components/ui/CopyButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'

/** The push webhook that deploys a server. Saved at once, unlike the form around it. */
const props = defineProps<{
  serverId: string
  workspaceId: string
  active: boolean
  /** The stored entry has deploy steps; without them there is nothing to deploy. */
  deployable: boolean
}>()

const emit = defineEmits<{ changed: [] }>()

const { made, busy, error, set, remove } = useDeployHook({
  create: () => api.createDeployHook(props.serverId, props.workspaceId),
  end: () => api.endDeployHook(props.serverId, props.workspaceId),
  changed: () => emit('changed'),
})
</script>

<template>
  <FieldGroup :title="t('deployHook.title')" :description="t('deployHook.description')">
    <p v-if="!deployable" class="text-2xs leading-4 text-faint">
      {{ t('deployHook.needsSteps') }}
    </p>
    <template v-else>
      <dl v-if="made" class="space-y-2 rounded-control border border-line bg-page/60 px-2.5 py-2">
        <div v-for="[label, value] in [[t('deployHook.url'), made.url], [t('deployHook.secret'), made.secret]]" :key="label">
          <dt class="text-2xs text-muted">
            {{ label }}
          </dt>
          <dd class="flex items-center gap-1">
            <code class="min-w-0 break-all font-mono text-xs text-ink">{{ value }}</code>
            <CopyButton :value="value!" :label="t('common.copy')" />
          </dd>
        </div>
        <p class="text-2xs leading-4 text-warn">
          {{ t('deployHook.once') }}
        </p>
      </dl>
      <div class="flex flex-wrap items-center gap-2">
        <span class="text-xs" :class="active ? 'text-accent' : 'text-faint'">{{ active ? t('deployHook.on') : t('deployHook.off') }}</span>
        <AppButton v-if="!active" size="sm" :disabled="busy" @click="set">
          {{ t('deployHook.create') }}
        </AppButton>
        <template v-else>
          <ConfirmButton
            :label="t('deployHook.replace')"
            variant="ghost"
            :disabled="busy"
            :title="t('deployHook.replaceTitle')"
            :hint="t('deployHook.replaceHint')"
            @confirm="set"
          />
          <ConfirmButton
            :label="t('deployHook.end')"
            :disabled="busy"
            :title="t('deployHook.endTitle')"
            :hint="t('deployHook.endHint')"
            @confirm="remove"
          />
        </template>
      </div>
    </template>
    <p v-if="error" class="text-2xs leading-4 text-danger" role="alert">
      {{ error }}
    </p>
  </FieldGroup>
</template>
