<script setup lang="ts">
import type { ChartShape } from '@shared/usage-chart'

/** One measure over the window. The paths live in a 100×100 box stretched to fit; dots and marks do not stretch. */
const props = defineProps<{
  label: string
  /** The value at the top of the plot. */
  top: string
  shape: ChartShape
  /** The highest reading in each span, drawn faintly behind the average. */
  peak?: ChartShape
  markers: Array<{ x: number, type: string }>
  cursor: number | null
}>()

const emit = defineEmits<{ point: [share: number], leave: [] }>()

const MARK_COLOR: Record<string, string> = {
  'crash': 'var(--danger)',
  'forced-restart': 'var(--warn)',
  'exit': 'var(--faint)',
}

const markColor = (type: string): string => MARK_COLOR[type] ?? 'var(--text)'

function onPointer(event: PointerEvent): void {
  const box = (event.currentTarget as HTMLElement).getBoundingClientRect()
  if (box.width > 0)
    emit('point', (event.clientX - box.left) / box.width)
}

/** A finger lifted leaves too, and its reading should stay to be read. */
function onLeave(event: PointerEvent): void {
  if (event.pointerType === 'mouse')
    emit('leave')
}
</script>

<template>
  <div>
    <div class="usage__axis">
      <span class="faint">{{ props.label }}</span>
      <span class="faint mono">{{ props.top }}</span>
    </div>
    <div class="usage__plot" @pointermove="onPointer" @pointerdown="onPointer" @pointerleave="onLeave">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
        <line
          v-for="(mark, index) in props.markers"
          :key="index"
          :x1="mark.x"
          :x2="mark.x"
          y1="0"
          y2="100"
          :stroke="markColor(mark.type)"
          :data-marker="mark.type"
          stroke-width="1"
          stroke-dasharray="3 3"
          opacity="0.75"
          vector-effect="non-scaling-stroke"
        />
        <path
          v-for="(path, index) in props.peak?.paths"
          :key="`peak-${index}`"
          :d="path.line"
          fill="none"
          stroke="var(--accent)"
          stroke-width="1"
          opacity="0.45"
          vector-effect="non-scaling-stroke"
        />
        <template v-for="(path, index) in props.shape.paths" :key="index">
          <path :d="path.area" fill="var(--accent)" opacity="0.12" />
          <path
            :d="path.line"
            data-line
            fill="none"
            stroke="var(--accent)"
            stroke-width="2"
            stroke-linejoin="round"
            stroke-linecap="round"
            vector-effect="non-scaling-stroke"
          />
        </template>
        <line
          v-if="props.cursor !== null"
          :x1="props.cursor"
          :x2="props.cursor"
          y1="0"
          y2="100"
          stroke="var(--text-hi)"
          stroke-width="1"
          opacity="0.6"
          vector-effect="non-scaling-stroke"
        />
      </svg>
      <span
        v-for="(dot, index) in props.shape.dots"
        :key="index"
        data-dot
        class="usage__dot"
        :style="{ left: `${dot.x}%`, top: `${dot.y}%` }"
      />
      <!-- A crash also has a shape, so it is not told by colour alone. -->
      <span
        v-for="(mark, index) in props.markers.filter(entry => entry.type === 'crash')"
        :key="`crash-${index}`"
        class="usage__crash"
        :style="{ left: `${mark.x}%` }"
        aria-hidden="true"
      >✕</span>
    </div>
  </div>
</template>
