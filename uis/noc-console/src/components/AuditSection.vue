<script setup lang="ts">
import type { AuditEntry } from '@shared/contracts'
import { errorMessage } from '@shared/error-message'
import { originLabel } from '@shared/origin-label'
import { onMounted, ref } from 'vue'
import * as api from '@/lib/api'
import { formatDateTime } from '@/lib/format'

/** Who changed what, read on open and on request. */
const entries = ref<AuditEntry[]>([])
const loading = ref(true)
const error = ref<string | null>(null)

async function refresh(): Promise<void> {
  loading.value = true
  try {
    entries.value = (await api.fetchAudit()).entries
    error.value = null
  }
  catch (caught) {
    error.value = errorMessage(caught)
  }
  finally {
    loading.value = false
  }
}

onMounted(refresh)
</script>

<template>
  <div class="group">
    <h4 class="group__title">
      recent changes
    </h4>
    <p class="faint" style="font-size: 11px">
      every change asked for over the panel, API, CLI and MCP. A name in quotes is what the caller calls
      itself, which anyone can set; only the account is checked.
    </p>
    <p v-if="error" class="note note--error">
      {{ error }}
    </p>
    <p v-else-if="!loading && entries.length === 0" class="faint" style="font-size: 11px">
      no changes recorded yet
    </p>
    <div v-else-if="entries.length" class="tblwrap" style="max-height: 320px; overflow-y: auto">
      <table class="tbl">
        <thead>
          <tr>
            <th class="tbl__keep">
              when
            </th>
            <th>who</th>
            <th>change</th>
            <th>result</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(entry, index) in entries" :key="index">
            <td class="tbl__keep">
              {{ formatDateTime(Date.parse(entry.at)) }}
            </td>
            <td>{{ originLabel(entry) }}</td>
            <td class="mono">
              {{ entry.action }} {{ [entry.workspace, entry.id].filter(Boolean).join('/') }}
              <span v-if="entry.fields?.length" class="faint">({{ entry.fields.join(', ') }})</span>
            </td>
            <td>{{ entry.outcome }}{{ entry.code ? ` · ${entry.code}` : '' }}</td>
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
