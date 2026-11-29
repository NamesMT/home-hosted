<script setup lang="ts">
import { nextTick, ref } from 'vue'
import { cn } from '@/lib/cn'

const props = withDefaults(defineProps<{
  options: Array<{ value: string, label: string }>
  size?: 'sm' | 'md'
  /** Names the group for a screen reader when no visible label is bound to it. */
  label?: string
  /**
   * Render as a tab list that switches panels: `role="tablist"`, arrow keys, and each tab
   * `aria-controls` the panel `<tabs>-panel-<value>`. Off, it stays a group of toggle buttons.
   */
  tabs?: string
}>(), {
  size: 'sm',
  label: undefined,
  tabs: undefined,
})

const model = defineModel<string>({ default: '' })

const root = ref<HTMLElement | null>(null)

/** Roving focus, as a tab list promises: arrows move and select, Home/End jump. */
function onKeydown(event: KeyboardEvent): void {
  if (props.tabs === undefined)
    return
  const index = props.options.findIndex(option => option.value === model.value)
  const last = props.options.length - 1
  const next = event.key === 'ArrowRight'
    ? (index >= last ? 0 : index + 1)
    : event.key === 'ArrowLeft'
      ? (index <= 0 ? last : index - 1)
      : event.key === 'Home'
        ? 0
        : event.key === 'End' ? last : null
  if (next === null)
    return
  event.preventDefault()
  model.value = props.options[next]!.value
  void nextTick(() => root.value?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus())
}
</script>

<template>
  <div
    ref="root"
    class="inline-flex max-w-full flex-wrap items-center gap-0.5 rounded-control border border-line bg-panel-2 p-0.5"
    :role="props.tabs !== undefined ? 'tablist' : props.label ? 'group' : undefined"
    :aria-label="props.label"
    @keydown="onKeydown"
  >
    <button
      v-for="option in props.options"
      :id="props.tabs === undefined ? undefined : `${props.tabs}-tab-${option.value}`"
      :key="option.value"
      type="button"
      :class="cn(
        'rounded-[5px] font-medium whitespace-nowrap transition-colors duration-150',
        props.size === 'sm' ? 'h-6 px-2 text-2xs' : 'h-7 px-2.5 text-xs',
        model === option.value
          ? 'bg-raise text-ink shadow-card'
          : 'text-muted hover:text-ink',
      )"
      :role="props.tabs === undefined ? undefined : 'tab'"
      :aria-selected="props.tabs === undefined ? undefined : model === option.value"
      :aria-controls="props.tabs === undefined ? undefined : `${props.tabs}-panel-${option.value}`"
      :tabindex="props.tabs === undefined || model === option.value ? undefined : -1"
      :aria-pressed="props.tabs === undefined ? model === option.value : undefined"
      @click="model = option.value"
    >
      {{ option.label }}
    </button>
  </div>
</template>
