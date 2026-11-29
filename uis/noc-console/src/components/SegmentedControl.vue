<script setup lang="ts">
/** One choice out of a few, all visible: the console's form of stock's segmented control. */
const props = defineProps<{
  options: Array<{ value: string, label: string }>
  label: string
}>()

const model = defineModel<string>({ required: true })
</script>

<template>
  <div class="segs" role="group" :aria-label="props.label">
    <button
      v-for="option in props.options"
      :key="option.value"
      type="button"
      class="segs__btn"
      :aria-pressed="model === option.value"
      @click="model = option.value"
    >
      {{ option.label }}
    </button>
  </div>
</template>
