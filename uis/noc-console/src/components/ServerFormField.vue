<script setup lang="ts">
import type { FieldValue } from '@/lib/serverForm'
import { computed, useTemplateRef } from 'vue'

/**
 * One field of the server form, drawn from its catalogue entry. The value is `string | boolean`
 * because the entry chooses a text box or a toggle.
 * `v-model` on a writable computed, so the element keeps its own IME composition handling; a
 * hand-written `@input` would break it.
 */
const props = defineProps<{
  label: string
  control: 'text' | 'textarea' | 'select' | 'check' | 'readonly'
  hint?: string
  placeholder?: string
  rows?: number
  required?: boolean
  numeric?: boolean
  full?: boolean
  options?: Array<{ value: string, label: string }>
  modelValue: FieldValue | undefined
  /** Set while the section's own toggle is off, so its boxes are inert. */
  disabled?: boolean
  /** The `live bind address` readout, which is not a form value at all. */
  readout?: string
  /** Drawn in a section's head beside its title, without the `field--check` top padding. */
  head?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [FieldValue] }>()

const asText = computed<string>({
  get: () => (props.modelValue === undefined ? '' : String(props.modelValue)),
  set: (value) => { emit('update:modelValue', value) },
})
const asChecked = computed<boolean>({
  get: () => props.modelValue === true,
  set: (value) => { emit('update:modelValue', value) },
})

/** `field--check` lays the label beside its toggle; `grid__full` spans every column. */
const fieldClass = computed(() => ({
  'field--check': props.control === 'check',
  'grid__full': props.full === true,
}))

/** The hint, with its `` `code` `` spans split out, so the catalogue stays plain text. */
const hintParts = computed(() => (props.hint ?? '')
  .split('`')
  .map((text, index) => ({ text, code: index % 2 === 1 })))

const input = useTemplateRef<HTMLInputElement>('input')

defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <label class="field" :class="fieldClass" :style="head ? 'padding-top: 0' : undefined">
    <input
      v-if="control === 'check'"
      v-model="asChecked"
      type="checkbox"
      :disabled="disabled"
    >
    <span class="field__label">{{ label }}</span>

    <!--
      A `check` field is the tick and its label: it needs its own branch, or the `v-else` below adds
      a text box bound to the same boolean.
    -->
    <template v-if="control === 'check'" />
    <template v-else-if="control === 'textarea'">
      <textarea
        v-model="asText"
        :rows="rows"
        spellcheck="false"
        :placeholder="placeholder"
        :disabled="disabled"
      />
    </template>
    <template v-else-if="control === 'select'">
      <select v-model="asText" :disabled="disabled">
        <option v-for="option in options" :key="option.value" :value="option.value">
          {{ option.label }}
        </option>
      </select>
    </template>
    <template v-else-if="control === 'readonly'">
      <input ref="input" :value="readout" disabled>
    </template>
    <template v-else>
      <input
        ref="input"
        v-model="asText"
        :placeholder="placeholder"
        :required="required"
        :disabled="disabled"
        :inputmode="numeric ? 'numeric' : undefined"
      >
    </template>

    <span v-if="hint" class="field__hint">
      <template v-for="(part, index) in hintParts" :key="index">
        <code v-if="part.code">{{ part.text }}</code>
        <template v-else>{{ part.text }}</template>
      </template>
    </span>
  </label>
</template>
