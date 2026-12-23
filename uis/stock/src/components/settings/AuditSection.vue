<script setup lang="ts">
import type { AuditEntry } from '@shared/contracts'
import { errorMessage } from '@shared/error-message'
import { originLabel } from '@shared/origin-label'
import { onMounted, ref } from 'vue'
import Notice from '@/components/settings/Notice.vue'
import AppButton from '@/components/ui/AppButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import ToneBadge from '@/components/ui/ToneBadge.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'
import { formatDateTime } from '@/lib/format'

/** Who changed what. Read on open and on request: it is a record to consult, not a live feed. */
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

function target(entry: AuditEntry): string {
  return [entry.workspace, entry.id].filter(Boolean).join('/')
}

onMounted(refresh)
</script>

<template>
  <FieldGroup :title="t('settings.audit.title')" :description="t('settings.audit.description')">
    <template #actions>
      <AppButton size="xs" variant="ghost" :loading="loading" @click="refresh">
        {{ t('settings.audit.refresh') }}
      </AppButton>
    </template>

    <Notice v-if="error" tone="danger" class="sm:col-span-2">
      {{ error }}
    </Notice>
    <p v-else-if="!loading && entries.length === 0" class="text-xs text-muted sm:col-span-2">
      {{ t('settings.audit.empty') }}
    </p>
    <div v-else-if="entries.length > 0" class="min-w-0 sm:col-span-2">
      <ol class="max-h-80 overflow-y-auto rounded-control border border-line-soft" tabindex="0" :aria-label="t('settings.audit.title')">
        <li v-for="(entry, index) in entries" :key="index" class="border-line-soft px-2.5 py-1.5 text-2xs" :class="index > 0 && 'border-t'">
          <p class="flex flex-wrap items-baseline gap-x-2">
            <span class="text-faint">{{ formatDateTime(Date.parse(entry.at)) }}</span>
            <span class="text-ink">{{ originLabel(entry) }}</span>
            <ToneBadge v-if="entry.outcome !== 'ok'" :tone="entry.outcome === 'failed' ? 'danger' : 'warn'">
              {{ entry.outcome === 'failed' ? t('settings.audit.failed') : t('settings.audit.refused') }}<template v-if="entry.code">
                · {{ entry.code }}
              </template>
            </ToneBadge>
          </p>
          <p class="break-words font-mono text-muted">
            {{ entry.action }}<span v-if="target(entry)" class="text-ink"> {{ target(entry) }}</span>
            <span v-if="entry.fields?.length" class="text-faint"> ({{ entry.fields.join(', ') }})</span>
          </p>
        </li>
      </ol>
      <p class="mt-1 text-2xs leading-4 text-faint">
        {{ t('settings.audit.clientHint') }}
      </p>
    </div>
  </FieldGroup>
</template>
