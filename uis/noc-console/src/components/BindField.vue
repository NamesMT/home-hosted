<script setup lang="ts">
import { parseBind } from '@shared/contracts'
import { computed, ref, useId } from 'vue'
import SegmentedControl from '@/components/SegmentedControl.vue'

/** A bind: `local`, `lan`, or one specific IPv4 address of this machine — the same control everywhere. */
const props = withDefaults(defineProps<{
  label?: string
  /** The address a switch to "custom" starts from, when the current value is a preset. */
  seed?: string
}>(), {
  label: 'bind',
  seed: '127.0.0.1',
})

const bind = defineModel<string>({ required: true })

const PRESETS = ['local', 'lan']
const lastCustom = ref(PRESETS.includes(bind.value) ? '' : bind.value)
const addressId = useId()

const mode = computed<string>({
  get: () => (PRESETS.includes(bind.value) ? bind.value : 'custom'),
  set: (next) => {
    if (next !== 'custom')
      bind.value = next
    else if (PRESETS.includes(bind.value))
      bind.value = lastCustom.value !== '' ? lastCustom.value : props.seed
  },
})

const address = computed<string>({
  get: () => (PRESETS.includes(bind.value) ? '' : bind.value),
  set: (next) => {
    lastCustom.value = next.trim()
    bind.value = next.trim()
  },
})

const hint = computed(() => {
  if (mode.value === 'local')
    return '127.0.0.1 — this machine only'
  if (mode.value === 'lan')
    return '0.0.0.0 — every interface, reachable from the network'
  return parseBind(bind.value) === null ? 'not an ipv4 address of this machine' : 'one of this machine\'s addresses — reachable only on that network'
})
</script>

<template>
  <div class="field">
    <span class="field__label">{{ props.label }}</span>
    <SegmentedControl
      v-model="mode"
      :label="props.label"
      :options="[
        { value: 'local', label: 'local' },
        { value: 'lan', label: 'lan' },
        { value: 'custom', label: 'custom' },
      ]"
    />
    <input
      v-if="mode === 'custom'"
      :id="addressId"
      v-model="address"
      :aria-label="`${props.label} address`"
      placeholder="192.168.1.20"
      inputmode="decimal"
      spellcheck="false"
    >
    <span class="field__hint" :class="{ danger: mode === 'custom' && parseBind(bind) === null }">{{ hint }}</span>
  </div>
</template>
