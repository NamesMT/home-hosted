<script setup lang="ts">
import type { ConfigUndone } from '@shared/contracts'
import { originLabel } from '@shared/origin-label'
import { changeText } from '@shared/patch-diff'
import { undoRemovesEntry, useConfigHistory } from '@ui-shared/useConfigHistory'
import ConfirmButton from '@/components/ConfirmButton.vue'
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
  <div class="group">
    <p class="faint" style="font-size: 11px">
      every change to this configuration, with who made it. Undo takes back only that change; later changes
      to other settings stay.
    </p>
    <p v-if="error" class="note note--error" role="alert">
      {{ error }}
    </p>
    <p v-for="warning in warnings" :key="warning" class="note">
      {{ warning }}
    </p>
    <p v-if="!loading && !error && changes.length === 0" class="faint" style="font-size: 11px">
      no changes recorded yet
    </p>
    <div v-if="changes.length" class="tblwrap" style="max-height: 380px; overflow-y: auto">
      <table class="tbl">
        <thead>
          <tr>
            <th class="tbl__keep">
              when
            </th>
            <th>who</th>
            <th>change</th>
            <th class="tbl__actions">
              <span class="sr-only">actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="change in changes" :key="change.id">
            <td class="tbl__keep">
              {{ formatDateTime(change.at) }}
            </td>
            <td>
              {{ originLabel(change) || 'the panel' }}
              <span v-if="change.undoes !== undefined" class="chip">undo</span>
            </td>
            <td class="mono">
              <div v-for="field in change.changes" :key="field.path" class="history-field">
                {{ field.path }} <span class="faint">{{ changeText(field.before, 'unset') }} → {{ changeText(field.after, 'unset') }}</span>
              </div>
            </td>
            <td class="tbl__actions">
              <span v-if="change.changedSince.length > 0" class="faint" :title="change.changedSince.join(', ')">changed since</span>
              <ConfirmButton
                v-else
                label="undo"
                confirm-label="undo it"
                title="Undo this change?"
                :hint="undoRemovesEntry(change) ? 'This stops and removes what the change added, with its stored secrets.' : 'The values from before it come back. You can undo the undo.'"
                :disabled="busy"
                @confirm="undo(change)"
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <div class="actions">
      <button type="button" class="btn btn--sm" :disabled="loading" @click="refresh">
        refresh
      </button>
    </div>
  </div>
</template>

<style scoped>
.history-field {
  display: -webkit-box;
  max-width: 44rem;
  overflow: hidden;
  overflow-wrap: anywhere;
  white-space: normal;
  -webkit-box-orient: vertical;
  -webkit-line-clamp: 3;
}
</style>
