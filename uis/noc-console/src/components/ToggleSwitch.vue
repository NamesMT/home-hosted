<script setup lang="ts">
/** A single on/off setting: the switch and its label are one button, so either toggles it. */
const props = defineProps<{
  /** Plain text; rich text (a `<code>`) goes in the default slot instead. */
  label?: string
  hint?: string
  disabled?: boolean
}>()

const model = defineModel<boolean>({ required: true })
</script>

<template>
  <div class="field field--switch">
    <button
      type="button"
      role="switch"
      class="switch"
      :aria-checked="model"
      :disabled="props.disabled"
      @click="model = !model"
    >
      <span class="switch__track" aria-hidden="true"><span class="switch__thumb" /></span>
      <span class="switch__label"><slot>{{ props.label }}</slot></span>
    </button>
    <span v-if="props.hint" class="field__hint">{{ props.hint }}</span>
  </div>
</template>
