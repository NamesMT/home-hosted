<script setup lang="ts">
import { useDeployHook } from '@ui-shared/useDeployHook'
import ConfirmButton from '@/components/ConfirmButton.vue'
import * as api from '@/lib/api'

/** The push webhook that deploys a server. Saved at once, unlike the form around it. */
const props = defineProps<{
  serverId: string
  workspaceId: string
  active: boolean
  /** The stored entry has deploy steps; without them there is nothing to deploy. */
  deployable: boolean
}>()

const emit = defineEmits<{ changed: [] }>()

const { made, busy, error, set, remove } = useDeployHook({
  create: () => api.createDeployHook(props.serverId, props.workspaceId),
  end: () => api.endDeployHook(props.serverId, props.workspaceId),
  changed: () => emit('changed'),
})
</script>

<template>
  <section class="group">
    <h4 class="group__title">
      deploy on push
    </h4>
    <p class="faint" style="font-size: 11px">
      a webhook of GitHub, Gitea, Forgejo, Gogs or GitLab that runs the deploy steps after a push
    </p>
    <p v-if="!deployable" class="faint" style="font-size: 11px">
      add deploy steps and save first
    </p>
    <template v-else>
      <div v-if="made" class="note note--warn">
        <p>URL <code class="mono" style="overflow-wrap: anywhere; user-select: all">{{ made.url }}</code></p>
        <p>secret <code class="mono" style="overflow-wrap: anywhere; user-select: all">{{ made.secret }}</code></p>
        <p>paste both into the repository's webhook settings, for push events. The secret is shown this once, and the Git host must be able to reach this address</p>
      </div>
      <div class="actions actions--start">
        <span :class="active ? '' : 'faint'">{{ active ? 'on' : 'off' }}</span>
        <button v-if="!active" type="button" class="btn btn--sm" :disabled="busy" @click="set">
          set up
        </button>
        <template v-else>
          <ConfirmButton label="replace the secret" confirm-label="replace" tone="danger" :disabled="busy" title="Replace the webhook secret?" hint="The one your Git host has stops working at once." @confirm="set" />
          <ConfirmButton label="end" confirm-label="end it" tone="danger" :disabled="busy" title="End this webhook?" hint="Pushes no longer deploy this server. The webhook at your Git host stays, and fails until you delete it there." @confirm="remove" />
        </template>
      </div>
    </template>
    <p v-if="error" class="note note--error" role="alert">
      {{ error }}
    </p>
  </section>
</template>
