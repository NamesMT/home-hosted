<script setup lang="ts">
import { secretLookingEnv } from '@shared/env-secrets'
import { computed } from 'vue'
import { textToEnv } from '@/lib/fields'

/** Under the env box: names that look like secrets, never their values. It warns and refuses nothing. */
const props = defineProps<{
  env: string
  /** The form can move a variable to the secret names; without it only the advice is shown. */
  movable?: boolean
}>()

const emit = defineEmits<{ move: [name: string] }>()

const names = computed(() => secretLookingEnv(textToEnv(props.env)))
</script>

<template>
  <div v-if="names.length > 0" class="grid__full" role="status">
    <p class="note note--warn">
      may be a secret: {{ names.join(', ') }} — env is stored in the config and shown by the panel, the API and backups.
      {{ movable ? 'move it to the secret names; its value is stored as a secret when you save' : 'remove it here, list the name in secret env names, and set its value once the server is added' }}
    </p>
    <div v-if="movable" class="row">
      <button v-for="name in names" :key="name" type="button" class="btn btn--sm" @click="emit('move', name)">
        move {{ name }} to secrets
      </button>
    </div>
  </div>
</template>
