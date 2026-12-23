<script setup lang="ts">
import type { Tone } from '@/lib/status'
import { computed } from 'vue'
import { cn } from '@/lib/cn'

const props = defineProps<{
  value: number | null
  /** The fill's colour. Every caller supplies it: a verdict belongs to the surface that has the reading. */
  tone: Tone
}>()

const clamped = computed(() => (props.value === null || !Number.isFinite(props.value) ? 0 : Math.min(100, Math.max(0, props.value))))

const FILL: Record<Tone, string> = {
  ok: 'bg-ok/80',
  warn: 'bg-warn/85',
  danger: 'bg-danger/85',
  info: 'bg-info/80',
  neutral: 'bg-faint/60',
  accent: 'bg-accent/80',
}
</script>

<template>
  <div class="h-1.5 w-full overflow-hidden rounded-full bg-line-soft">
    <div
      :class="cn('h-full rounded-full transition-[width] duration-300 ease-out', FILL[props.tone])"
      :style="{ width: `${clamped}%` }"
    />
  </div>
</template>
