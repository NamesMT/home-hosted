<script setup lang="ts">
import { computed } from 'vue'
import { cn } from '@/lib/cn'

const props = withDefaults(defineProps<{
  /** Left out when the group is its section's only card: the section heading already names it. */
  title?: string
  description?: string
  columns?: 1 | 2 | 3
  dense?: boolean
  class?: string
}>(), {
  title: undefined,
  description: undefined,
  columns: 2,
  dense: false,
  class: undefined,
})

const grid = computed(() => ({
  1: 'grid-cols-1',
  2: 'grid-cols-1 sm:grid-cols-2',
  3: 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3',
}[props.columns]))
</script>

<template>
  <section :class="cn('rounded-panel border border-line bg-panel-2/40', props.dense ? 'p-3' : 'p-3.5', props.class)">
    <!--
      The action row may wrap below the title; `shrink-0` on an unwrapping row squeezes the heading
      to nothing on a phone.
    -->
    <header class="mb-3 flex flex-wrap items-start justify-between gap-3">
      <div class="min-w-0">
        <h3 v-if="props.title" class="text-xs font-semibold text-ink">
          {{ props.title }}
        </h3>
        <p v-if="props.description" class="mt-0.5 text-2xs leading-4 text-muted">
          {{ props.description }}
        </p>
      </div>
      <div class="flex min-w-0 flex-wrap items-center gap-2">
        <slot name="actions" />
      </div>
    </header>
    <div :class="cn('grid gap-3', grid)">
      <slot />
    </div>
  </section>
</template>
