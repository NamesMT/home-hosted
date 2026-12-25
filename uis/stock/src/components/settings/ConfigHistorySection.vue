<script setup lang="ts">
import type { ConfigUndone } from '@shared/contracts'
import { originLabel } from '@shared/origin-label'
import { changeText } from '@shared/patch-diff'
import { undoRemovesEntry, useConfigHistory } from '@ui-shared/useConfigHistory'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import Notice from '@/components/settings/Notice.vue'
import AppButton from '@/components/ui/AppButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import ToneBadge from '@/components/ui/ToneBadge.vue'
import { t } from '@/i18n'
import { formatDateTime } from '@/lib/format'

/** `workspaceId` absent: the panel-wide settings. */
const props = defineProps<{ workspaceId?: string, saving: boolean, undone: (result: ConfigUndone) => Promise<void> | void }>()

const { changes, loading, busy, error, warnings, refresh, undo } = useConfigHistory({
  workspaceId: () => props.workspaceId ?? null,
  saving: () => props.saving,
  undone: result => props.undone(result),
})
</script>

<template>
  <FieldGroup>
    <template #actions>
      <AppButton size="xs" variant="ghost" :loading="loading" @click="refresh">
        {{ t('settings.audit.refresh') }}
      </AppButton>
    </template>

    <Notice v-if="error" tone="danger" class="sm:col-span-2">
      {{ error }}
    </Notice>
    <Notice v-if="warnings.length > 0" tone="warn" class="sm:col-span-2">
      <p v-for="warning in warnings" :key="warning">
        {{ warning }}
      </p>
    </Notice>
    <p v-if="!loading && error === null && changes.length === 0" class="text-xs text-muted sm:col-span-2">
      {{ t('settings.audit.empty') }}
    </p>
    <ol v-if="changes.length > 0" class="max-h-96 min-w-0 overflow-y-auto rounded-control border border-line-soft sm:col-span-2" tabindex="0" :aria-label="t('settings.history.title')">
      <li v-for="(change, index) in changes" :key="change.id" class="flex items-start gap-2 border-line-soft px-2.5 py-1.5 text-2xs" :class="index > 0 && 'border-t'">
        <div class="min-w-0 flex-1">
          <p class="flex flex-wrap items-baseline gap-x-2">
            <span class="text-faint">{{ formatDateTime(change.at) }}</span>
            <span class="text-ink">{{ originLabel(change) || t('settings.history.byPanel') }}</span>
            <ToneBadge v-if="change.undoes !== undefined" tone="neutral">
              {{ t('settings.history.wasUndo') }}
            </ToneBadge>
          </p>
          <p v-for="field in change.changes" :key="field.path" class="break-words font-mono text-muted">
            <span class="text-ink">{{ field.path }}</span>
            <span class="line-clamp-3">{{ changeText(field.before, t('settings.history.unset')) }} → {{ changeText(field.after, t('settings.history.unset')) }}</span>
          </p>
        </div>
        <span v-if="change.changedSince.length > 0" class="shrink-0 text-faint" :title="change.changedSince.join(', ')">
          {{ t('settings.history.changedSince') }}
        </span>
        <ConfirmButton
          v-else
          :label="t('settings.history.undo')"
          :confirm-label="t('settings.history.undo')"
          :title="t('settings.history.undoTitle')"
          :hint="undoRemovesEntry(change) ? t('settings.history.undoRemoves') : t('settings.history.undoHint')"
          variant="ghost"
          size="xs"
          :disabled="busy"
          @confirm="undo(change)"
        />
      </li>
    </ol>
  </FieldGroup>
</template>
