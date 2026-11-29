<script setup lang="ts">
import { cn } from '@/lib/cn'

const props = withDefaults(defineProps<{
  options: Array<{ value: string, label: string }>
  size?: 'sm' | 'md'
  /** Names the group for a screen reader when no visible label is bound to it. */
  label?: string
}>(), {
  size: 'sm',
  label: undefined,
})

const model = defineModel<string>({ default: '' })
</script>

<template>
  <div class="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-control border border-line bg-panel-2 p-0.5" :role="props.label ? 'group' : undefined" :aria-label="props.label">
    <button
      v-for="option in props.options"
      :key="option.value"
      type="button"
      :class="cn(
        'rounded-[5px] font-medium transition-colors duration-150',
        props.size === 'sm' ? 'h-6 px-2 text-2xs' : 'h-7 px-2.5 text-xs',
        model === option.value
          ? 'bg-raise text-ink shadow-card'
          : 'text-muted hover:text-ink',
      )"
      :aria-pressed="model === option.value"
      @click="model = option.value"
    >
      {{ option.label }}
    </button>
  </div>
</template>
