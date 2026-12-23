<script setup lang="ts">
import { PopoverClose, PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import { ref } from 'vue'
import AppButton from '@/components/ui/AppButton.vue'
import { t } from '@/i18n'

/**
 * Frees the port a blocked entry wants, behind a confirmation popover. Not an armed button: an
 * impatient double click would fire that, while here the second click only closes the popover.
 */
const props = withDefaults(defineProps<{
  port: number
  busy?: boolean
}>(), {
  busy: false,
})

const emit = defineEmits<{ confirm: [] }>()

const open = ref(false)

function confirm(): void {
  open.value = false
  emit('confirm')
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child>
      <AppButton variant="danger-ghost" size="xs" :loading="props.busy">
        {{ t('killPort.trigger', { port: props.port }) }}
      </AppButton>
    </PopoverTrigger>

    <PopoverPortal>
      <PopoverContent
        :side-offset="6"
        align="start"
        class="z-50 w-64 rounded-panel border border-line bg-raise p-3 shadow-float focus-visible:outline-none data-[state=open]:animate-[hh-fade-in_120ms_ease-out]"
      >
        <p class="text-xs font-semibold text-ink">
          {{ t('killPort.title', { port: props.port }) }}
        </p>
        <p class="mt-1 text-2xs leading-4 text-muted">
          {{ t('killPort.body') }}
        </p>
        <div class="mt-2.5 flex justify-end gap-1.5">
          <PopoverClose as-child>
            <AppButton size="xs" variant="ghost">
              {{ t('common.keepIt') }}
            </AppButton>
          </PopoverClose>
          <AppButton size="xs" variant="danger" :loading="props.busy" @click="confirm">
            {{ t('killPort.confirm') }}
          </AppButton>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
