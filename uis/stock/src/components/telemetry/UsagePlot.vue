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
  colorClass: string
}>()

const emit = defineEmits<{ point: [share: number], leave: [] }>()

const MARK_CLASS: Record<string, string> = {
  'crash': 'text-danger',
  'forced-restart': 'text-warn',
  'exit': 'text-faint',
}

const markClass = (type: string): string => MARK_CLASS[type] ?? 'text-muted'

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
    <div class="flex items-baseline justify-between gap-2 text-2xs">
      <span class="font-medium text-faint">{{ props.label }}</span>
      <span class="font-mono tabular-nums text-faint">{{ props.top }}</span>
    </div>
    <div
      class="usage-plot relative mt-1 h-24 touch-pan-y border-b border-line border-t border-t-line-soft"
      :class="props.colorClass"
      @pointermove="onPointer"
      @pointerdown="onPointer"
      @pointerleave="onLeave"
    >
      <svg viewBox="0 0 100 100" preserveAspectRatio="none" class="block size-full overflow-visible" aria-hidden="true">
        <line
          v-for="(mark, index) in props.markers"
          :key="index"
          :x1="mark.x"
          :x2="mark.x"
          y1="0"
          y2="100"
          :class="markClass(mark.type)"
          :data-marker="mark.type"
          stroke="currentColor"
          stroke-width="1"
          stroke-dasharray="3 3"
          vector-effect="non-scaling-stroke"
        />
        <path
          v-for="(path, index) in props.peak?.paths"
          :key="`peak-${index}`"
          :d="path.line"
          fill="none"
          stroke="currentColor"
          stroke-width="1"
          opacity="0.45"
          vector-effect="non-scaling-stroke"
        />
        <template v-for="(path, index) in props.shape.paths" :key="index">
          <path :d="path.area" fill="currentColor" opacity="0.12" />
          <path
            :d="path.line"
            data-line
            fill="none"
            stroke="currentColor"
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
          class="text-ink"
          stroke="currentColor"
          stroke-width="1"
          vector-effect="non-scaling-stroke"
          opacity="0.6"
        />
      </svg>
      <span
        v-for="(dot, index) in props.shape.dots"
        :key="index"
        data-dot
        class="pointer-events-none absolute size-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-current"
        :style="{ left: `${dot.x}%`, top: `${dot.y}%` }"
      />
      <!-- A crash also has a shape, so it is not told by colour alone. -->
      <span
        v-for="(mark, index) in props.markers.filter(entry => entry.type === 'crash')"
        :key="`crash-${index}`"
        class="pointer-events-none absolute -top-1.5 -translate-x-1/2 text-2xs leading-none text-danger"
        :style="{ left: `${mark.x}%` }"
        aria-hidden="true"
      >✕</span>
    </div>
  </div>
</template>
