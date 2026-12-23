<script setup lang="ts">
import type { SelectOption } from './SelectField.vue'
import { computed, ref } from 'vue'
import SelectField from '@/components/ui/SelectField.vue'
import { currentLocale, setLocale, t } from '@/i18n'
import { LOCALES } from '@/i18n/locales'

/**
 * The language picker, shared by the login page and Global settings. A native `<select>`: it
 * renders an endonym in a font that has the coverage, which matters for `日本語`.
 */
const props = withDefaults(defineProps<{
  /** Stacked label for the settings form; a bare control for the login corner. */
  labelled?: boolean
  wide?: boolean
}>(), {
  labelled: true,
  wide: false,
})
const busy = ref(false)

const options = computed<SelectOption[]>(() => LOCALES.map(locale => ({ value: locale.code, label: locale.name })))

// Switching loads a chunk; the select shows the pending choice meanwhile, so it never snaps back.
const pending = ref<string | null>(null)
const value = computed<string>({
  get: () => pending.value ?? currentLocale(),
  set: (next) => {
    if (next === currentLocale())
      return
    pending.value = next
    busy.value = true
    void setLocale(next).finally(() => {
      pending.value = null
      busy.value = false
    })
  },
})
</script>

<template>
  <SelectField
    v-model="value"
    :label="props.labelled ? t('language.label') : undefined"
    :options="options"
    :wide="props.wide"
    :disabled="busy"
    :aria-label="props.labelled ? undefined : t('language.select')"
    data-testid="language-select"
  />
</template>
