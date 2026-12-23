<script setup lang="ts">
import { PopoverClose, PopoverContent, PopoverPortal, PopoverRoot, PopoverTrigger } from 'reka-ui'
import { computed, ref } from 'vue'
import AppButton from '@/components/ui/AppButton.vue'
import { t } from '@/i18n'

/**
 * A destructive action behind an explicit confirmation popover.
 * Deliberately *not* an armed two-press button: an impatient double click would fire that. Here the
 * second click only closes the popover, and the safe choice comes first in tab order.
 */
const props = withDefaults(defineProps<{
  label: string
  confirmLabel?: string
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost'
  confirmVariant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'danger-ghost'
  size?: 'xs' | 'sm' | 'md'
  disabled?: boolean
  loading?: boolean
  /** What the popover asks; falls back to the confirm label. */
  title?: string
  /** One line saying what the action does, for an irreversible one. */
  hint?: string
  /**
   * An offered alternative, when the action has two honest answers rather than one: "Stop every
   * server" leaves persistent entries running by default, and ending them is a separate, wider
   * choice.
   */
  alternativeLabel?: string
}>(), {
  confirmLabel: undefined,
  variant: 'danger-ghost',
  confirmVariant: 'danger',
  size: 'sm',
  disabled: false,
  loading: false,
  title: undefined,
  hint: undefined,
  alternativeLabel: undefined,
})

const emit = defineEmits<{ confirm: [], alternative: [] }>()

const open = ref(false)

/** The prop wins; the translated word is the default. */
const confirmLabel = computed(() => props.confirmLabel ?? t('common.confirm'))
const confirmTitle = computed(() => props.title ?? t('common.confirmQuestion', { label: confirmLabel.value }))

function confirm(): void {
  open.value = false
  emit('confirm')
}

function alternative(): void {
  open.value = false
  emit('alternative')
}
</script>

<template>
  <PopoverRoot v-model:open="open">
    <PopoverTrigger as-child>
      <AppButton :variant="props.variant" :size="props.size" :disabled="props.disabled" :loading="props.loading">
        {{ props.label }}
      </AppButton>
    </PopoverTrigger>

    <PopoverPortal>
      <PopoverContent
        :side-offset="6"
        align="end"
        class="z-50 w-64 rounded-panel border border-line bg-raise p-3 shadow-float focus-visible:outline-none data-[state=open]:animate-[hh-fade-in_120ms_ease-out]"
      >
        <p class="text-xs font-semibold text-ink">
          {{ confirmTitle }}
        </p>
        <p v-if="props.hint" class="mt-1 text-2xs leading-4 text-muted">
          {{ props.hint }}
        </p>
        <div class="mt-2.5 flex justify-end gap-1.5">
          <PopoverClose as-child>
            <AppButton size="xs" variant="ghost">
              {{ t('common.cancel') }}
            </AppButton>
          </PopoverClose>
          <!-- The safe choice comes first in tab order; the wider one needs the second click. -->
          <AppButton size="xs" variant="ghost" :loading="props.loading" @click="confirm">
            {{ confirmLabel }}
          </AppButton>
          <AppButton v-if="props.alternativeLabel" size="xs" :variant="props.confirmVariant" :loading="props.loading" @click="alternative">
            {{ props.alternativeLabel }}
          </AppButton>
        </div>
      </PopoverContent>
    </PopoverPortal>
  </PopoverRoot>
</template>
