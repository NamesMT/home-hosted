<script setup lang="ts">
import type { HealthState, ServerStatus } from '@shared/contracts'
import { computed } from 'vue'
import { t } from '@/i18n'
import { cn } from '@/lib/cn'
import { healthLabel, healthMeta as healthMetaOf, statusLabel, statusMeta, TONE_DOT, TONE_SURFACE } from '@/lib/status'

const props = withDefaults(defineProps<{
  status: ServerStatus
  health?: HealthState | null
  /** Stopped, and the next visit through the proxy starts it. */
  asleep?: boolean
}>(), {
  health: null,
  asleep: false,
})

const meta = computed(() => statusMeta(props.status))
/** Health only earns its own chip when it disagrees with the lifecycle state. */
const healthMeta = computed(() => (props.health ? healthMetaOf(props.health) : null))
const showHealthChip = computed(() => healthMeta.value !== null
  && props.health !== 'disabled'
  && props.health !== 'unknown'
  && (healthMeta.value.tone === 'danger' || healthMeta.value.tone === 'warn'))

const pulse = computed(() => meta.value.transitional)
</script>

<template>
  <span class="inline-flex flex-wrap items-center gap-1.5">
    <span
      :class="cn('inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-2xs font-medium', TONE_SURFACE[meta.tone])"
    >
      <span class="relative flex size-1.5">
        <span v-if="pulse" class="absolute inset-0 rounded-full bg-current opacity-60" style="animation: hh-pulse-ring 1.6s ease-out infinite" />
        <span :class="cn('relative size-1.5 rounded-full', TONE_DOT[meta.tone])" />
      </span>
      {{ statusLabel(status) }}
    </span>
    <span v-if="asleep" class="text-2xs text-faint" :title="t('status.asleepHint')">
      {{ t('status.asleep') }}
    </span>
    <span
      v-if="showHealthChip && healthMeta"
      :class="cn('inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-2xs font-medium', TONE_SURFACE[healthMeta.tone])"
    >
      {{ healthLabel(health ?? '') }}
    </span>
  </span>
</template>
