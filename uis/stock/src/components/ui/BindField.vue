<script setup lang="ts">
import { parseBind } from '@shared/contracts'
import { computed, ref } from 'vue'
import SegmentedControl from '@/components/ui/SegmentedControl.vue'
import TextField from '@/components/ui/TextField.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { t } from '@/i18n'

/** A server's bind: `local`, `lan`, or one specific IPv4 address of this machine. */
const props = defineProps<{ label: string, hint?: string }>()
const bind = defineModel<string>({ required: true })

const control = useControlPlane()
const PRESETS = ['local', 'lan']
const lastCustom = ref(PRESETS.includes(bind.value) ? '' : bind.value)

const mode = computed<string>({
  get: () => (PRESETS.includes(bind.value) ? bind.value : 'custom'),
  set: (next) => {
    if (next === 'custom')
      bind.value = lastCustom.value || control.control.value?.lanAddress || ''
    else
      bind.value = next
  },
})

const address = computed<string>({
  get: () => (PRESETS.includes(bind.value) ? '' : bind.value),
  set: (next) => {
    lastCustom.value = next.trim()
    bind.value = next.trim()
  },
})

const error = computed(() => (mode.value === 'custom' && parseBind(bind.value) === null ? t('settings.listener.ipv4Error') : undefined))

// The same Local / LAN / Custom control as the panel's own listener, wherever a bind is edited.
const options = computed(() => [
  { value: 'local', label: t('settings.listener.bindLocal') },
  { value: 'lan', label: t('settings.listener.bindLan') },
  { value: 'custom', label: t('settings.listener.bindCustom') },
])

const modeHint = computed(() => {
  if (mode.value === 'local')
    return t('settings.listener.bindLocalHint')
  if (mode.value === 'lan')
    return t('settings.listener.bindLanHint')
  return t('bind.customHint')
})
</script>

<template>
  <div class="flex min-w-0 flex-col gap-2">
    <div class="flex min-w-0 flex-col gap-1">
      <span class="text-xs font-medium text-muted">{{ props.label }}</span>
      <SegmentedControl v-model="mode" :options="options" :label="props.label" class="self-start" />
      <p class="text-2xs leading-4 text-faint">
        {{ modeHint }}
        <template v-if="props.hint && mode !== 'custom'">
          {{ props.hint }}
        </template>
      </p>
    </div>
    <TextField
      v-if="mode === 'custom'"
      v-model="address"
      :label="t('settings.listener.ipv4')"
      :placeholder="t('settings.listener.ipv4Placeholder')"
      :error="error"
    />
  </div>
</template>
