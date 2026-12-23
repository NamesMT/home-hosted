<script setup lang="ts">
import type { JobFieldSpec } from '@/lib/jobForm'
import { computed } from 'vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'

/**
 * One field of the job form, drawn from its catalogue entry. The value is `string | boolean`
 * because the entry chooses a text box or a switch.
 * `v-model` on a writable computed, so the element keeps its own IME composition handling; a
 * hand-written `@input` would break it.
 */
const props = defineProps<{
  spec: JobFieldSpec
  modelValue: string | boolean | undefined
  disabled?: boolean
}>()

const emit = defineEmits<{ 'update:modelValue': [string | boolean] }>()

const asText = computed<string>({
  get: () => (props.modelValue === undefined ? '' : String(props.modelValue)),
  set: (value) => { emit('update:modelValue', value) },
})

const asChecked = computed<boolean>({
  get: () => props.modelValue === true,
  set: (value) => { emit('update:modelValue', value) },
})
</script>

<template>
  <ToggleSwitch
    v-if="props.spec.control === 'check'"
    v-model="asChecked"
    :class="{ grid__full: props.spec.full }"
    :label="props.spec.label"
    :hint="props.spec.hint"
    :disabled="props.disabled"
  />
  <label v-else class="field" :class="{ grid__full: props.spec.full }">
    <span class="field__label">{{ props.spec.label }}</span>

    <textarea
      v-if="props.spec.control === 'textarea'"
      v-model="asText"
      :rows="props.spec.rows"
      spellcheck="false"
      :placeholder="props.spec.placeholder"
      :disabled="props.disabled"
    />
    <input
      v-else
      v-model="asText"
      :placeholder="props.spec.placeholder"
      :required="props.spec.required"
      :inputmode="props.spec.numeric ? 'numeric' : undefined"
      :disabled="props.disabled"
    >

    <span v-if="props.spec.hint" class="field__hint">
      {{ props.spec.hint }}
    </span>
  </label>
</template>
