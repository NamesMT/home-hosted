<script setup lang="ts">
import { SwitchRoot, SwitchThumb } from 'reka-ui'
import { useId } from 'vue'
import { cn } from '@/lib/cn'
import { focusRing } from '@/lib/ui'

const props = withDefaults(defineProps<{
  label: string
  hint?: string
  disabled?: boolean
  /** Put the switch after the text instead of before it. */
  trailing?: boolean
  /** Span both columns of a `FieldGroup` grid, for a longer hint. */
  wide?: boolean
  /** Keep the label for assistive tech only, for a switch inside a table row. */
  srOnly?: boolean
}>(), {
  hint: undefined,
  disabled: false,
  trailing: false,
  wide: false,
  srOnly: false,
})

/**
 * The text lives in a sibling `<label>`, which names nothing: a label only names a
 * control by wrapping it or by `for`, and `SwitchRoot` renders a `<button>`. So the
 * switch had no accessible name at all — a screen reader read every one of these as
 * just "switch". Point the button at the text with `aria-labelledby`.
 */
const labelId = useId()

const model = defineModel<boolean>({ default: false })
</script>

<template>
  <div :class="cn('flex items-center gap-2.5', props.trailing && 'flex-row-reverse justify-end', props.wide && 'sm:col-span-2')">
    <SwitchRoot
      v-model="model"
      :disabled="props.disabled"
      :aria-labelledby="labelId"
      :class="cn(
        'relative inline-flex h-[18px] w-8 shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150',
        // The track is drawn 32×18; the target is not. 4 px on every side makes it 40×26, past the 24 px minimum.
        'before:absolute before:-inset-1 before:content-[\'\']',
        'data-[state=checked]:border-accent data-[state=checked]:bg-accent',
        'data-[state=unchecked]:border-line data-[state=unchecked]:bg-line-soft',
        'disabled:cursor-not-allowed disabled:opacity-45',
        focusRing,
      )"
    >
      <SwitchThumb
        class="block size-3 translate-x-[3px] rounded-full bg-white shadow-sm transition-transform duration-150 ease-out data-[state=checked]:translate-x-[16px]"
      />
    </SwitchRoot>
    <label class="min-w-0 cursor-pointer select-none" @click="!props.disabled && (model = !model)">
      <span :id="labelId" :class="cn('block text-xs text-ink', props.srOnly && 'sr-only')">{{ props.label }}</span>
      <span v-if="props.hint" class="block text-2xs text-faint">{{ props.hint }}</span>
    </label>
  </div>
</template>
