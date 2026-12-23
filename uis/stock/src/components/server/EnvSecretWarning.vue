<script setup lang="ts">
import { secretLookingEnv } from '@shared/env-secrets'
import { computed } from 'vue'
import AppButton from '@/components/ui/AppButton.vue'
import { t } from '@/i18n'
import { textToEnv } from '@/lib/fields'

/** Under the environment box: names that look like secrets, never their values. It warns and refuses nothing. */
const props = defineProps<{
  env: string
  /** The form can move a variable to the secret names; without it only the advice is shown. */
  movable?: boolean
}>()

const emit = defineEmits<{ move: [name: string] }>()

const names = computed(() => secretLookingEnv(textToEnv(props.env)))
</script>

<template>
  <div v-if="names.length > 0" class="flex flex-col items-start gap-1.5 sm:col-span-2" role="status">
    <p class="text-2xs leading-4 text-warn">
      {{ t('secretEnv.plainWarning', { names: names.join(', ') }) }}
      {{ props.movable ? t('secretEnv.moveHint') : t('secretEnv.addLater') }}
    </p>
    <div v-if="props.movable" class="flex flex-wrap gap-1.5">
      <AppButton v-for="name in names" :key="name" size="xs" @click="emit('move', name)">
        {{ t('secretEnv.move', { name }) }}
      </AppButton>
    </div>
  </div>
</template>
