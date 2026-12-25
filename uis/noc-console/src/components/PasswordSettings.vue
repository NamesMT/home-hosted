<script setup lang="ts">
import { computed, ref } from 'vue'
import AccountsSection from '@/components/AccountsSection.vue'
import AuditSection from '@/components/AuditSection.vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import TwoStepSettings from '@/components/TwoStepSettings.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { useSession } from '@/composables/useSession'

/** The signed-in account's own password, then the accounts and the audit log. */
const props = defineProps<{ passwordSet: boolean, exposed: boolean }>()

const control = useControlPlane()
const sessionApi = useSession()

const workspaces = computed(() => control.workspaces.value)
/** Every declared server with its workspace: the account form's server grant names ids across them. */
const declaredServers = computed(() => workspaces.value.flatMap(workspace => workspace.servers.map(server => ({ workspaceId: workspace.id, id: server.id }))))

const currentPassword = ref('')
const newPassword = ref('')
const confirmPassword = ref('')
const passwordMessage = ref<string | null>(null)
const passwordError = ref<string | null>(null)
const passwordSaving = ref(false)

async function savePassword(): Promise<void> {
  passwordError.value = null
  passwordMessage.value = null

  if (newPassword.value !== confirmPassword.value) {
    passwordError.value = 'the two passwords do not match'
    return
  }
  if (newPassword.value.length === 0) {
    passwordError.value = 'enter a new password'
    return
  }

  passwordSaving.value = true
  try {
    const failure = await sessionApi.setMySecret(props.passwordSet ? currentPassword.value : undefined, newPassword.value)
    if (failure !== null) {
      passwordError.value = failure
      return
    }
    currentPassword.value = ''
    newPassword.value = ''
    confirmPassword.value = ''
    passwordMessage.value = 'password updated — other sessions were signed out'
  }
  finally {
    passwordSaving.value = false
  }
}

async function turnAuthOff(): Promise<void> {
  passwordError.value = null
  passwordMessage.value = null
  const failure = await sessionApi.disableAuth()
  if (failure !== null)
    passwordError.value = failure
  else passwordMessage.value = 'password cleared and authentication disabled'
}
</script>

<template>
  <section class="pane">
    <div class="pane__head">
      <span class="pane__title">password</span>
      <span class="view__spacer" />
      <span class="faint">{{ passwordSet ? 'change or clear' : 'set one to enable auth' }}</span>
    </div>
    <div class="pane__body">
      <div class="group">
        <div class="grid">
          <label v-if="passwordSet" class="field">
            <span class="field__label">current password</span>
            <input v-model="currentPassword" type="password" autocomplete="current-password">
          </label>
          <label class="field">
            <span class="field__label">new password</span>
            <input v-model="newPassword" type="password" autocomplete="new-password">
          </label>
          <label class="field">
            <span class="field__label">repeat new password</span>
            <input v-model="confirmPassword" type="password" autocomplete="new-password">
            <span v-if="confirmPassword.length > 0 && confirmPassword !== newPassword" class="field__hint danger">does not match</span>
          </label>
        </div>

        <p v-if="newPassword.length > 0 && newPassword.length < 8" class="note note--warn">
          That is a short password. It is allowed, but only you can guess it — exposure
          beyond <code>127.0.0.1</code> stays available once the default is replaced.
        </p>
        <p v-if="passwordError" class="note note--error">
          {{ passwordError }}
        </p>
        <p v-if="passwordMessage" class="note note--ok">
          {{ passwordMessage }}
        </p>

        <div class="actions actions--start">
          <ConfirmButton
            v-if="passwordSet"
            label="Clear password"
            confirm-label="Confirm clear"
            tone="danger"
            :title="exposed ? 'Refused while the panel is reachable beyond loopback' : 'Removes the password and disables auth'"
            @confirm="turnAuthOff"
          />
          <button type="button" class="btn btn--sm btn--primary" :disabled="passwordSaving" @click="savePassword">
            {{ passwordSet ? 'Update password' : 'Set password and enable auth' }}
          </button>
        </div>

        <TwoStepSettings />
        <AccountsSection :workspaces="workspaces" :servers="declaredServers" />
        <AuditSection />

        <!-- A note, and **no controls**: the table above creates, lists and revokes tokens. -->
        <p class="note">
          Scripts and apps send a token as <code>Authorization: Bearer …</code>. Changing the
          password does not revoke one; revoke it in the table above.
        </p>
      </div>
    </div>
  </section>
</template>
