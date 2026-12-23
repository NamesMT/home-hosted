<script setup lang="ts">
import { computed } from 'vue'
import { sparkSegments } from '@/lib/format'

/**
 * A `null` in `values` is a sample where nothing was measured, so the line breaks there: a vertex
 * at the floor would read as an honest 0%.
 */
const props = withDefaults(defineProps<{
  values: (number | null)[]
  width?: number
  height?: number
  color?: string
  max?: number
}>(), { width: 62, height: 14, color: 'var(--accent)' })

const segments = computed(() => sparkSegments(props.values, props.width, props.height, props.max))
</script>

<template>
  <svg
    class="spark"
    :width="width"
    :height="height"
    :viewBox="`0 0 ${width} ${height}`"
    preserveAspectRatio="none"
    aria-hidden="true"
  >
    <template v-for="(segment, index) in segments" :key="index">
      <polygon class="spark__fill" :points="segment.area" :fill="color" />
      <polyline class="spark__line" :points="segment.line" :stroke="color" />
    </template>
    <!-- Nothing measured: a dashed baseline, not a flat line at the floor. -->
    <line
      v-if="segments.length === 0"
      class="spark__empty"
      x1="0"
      :x2="width"
      :y1="height - 1"
      :y2="height - 1"
      stroke="currentColor"
      stroke-dasharray="2 2"
      opacity="0.5"
    />
  </svg>
</template>
