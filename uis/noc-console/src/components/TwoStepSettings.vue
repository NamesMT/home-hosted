<script setup lang="ts">
import { useTwoStep } from '@ui-shared/useTwoStep'
import { computed } from 'vue'
import { useSession } from '@/composables/useSession'

/** Two-step sign-in of the signed-in account. Nothing to show without one. */
const { session, refresh } = useSession()
const { secret, code, setup, qr, recoveryCodes, busy, error, start, confirm, end, forget } = useTwoStep(refresh)

const on = computed(() => session.value?.twoStep === true || recoveryCodes.value.length > 0)

function submit(): void {
  if (setup.value !== null)
    void confirm()
  else if (on.value)
    void end()
  else void start()
}
</script>

<template>
  <form v-if="session?.accountId !== undefined || recoveryCodes.length > 0" class="group" @submit.prevent="submit">
    <h4 class="group__title">
      two-step sign-in of {{ session?.accountId }}: {{ on ? 'on' : 'off' }}
    </h4>
    <p class="faint" style="font-size: 11px">
      {{ on
        ? 'Signing in also takes a code from your authenticator app. Its Authorization: Bearer credential is refused.'
        : 'Signing in will also take a code from an authenticator app. Scripts can then no longer use this account: give them their own.' }}
    </p>

    <template v-if="recoveryCodes.length > 0">
      <p class="note note--warn">
        Keep these recovery codes outside your phone. Each signs you in once without the app, and they are not shown again.
      </p>
      <pre style="user-select: all">{{ recoveryCodes.join('\n') }}</pre>
      <div class="actions actions--start">
        <button type="button" class="btn btn--sm btn--primary" @click="forget">
          I have saved them
        </button>
      </div>
    </template>

    <template v-else>
      <template v-if="setup !== null">
        <p>Scan this with your authenticator app, or type the key into it. Then enter the code it shows.</p>
        <!-- Black on white: apps misread an inverted code. -->
        <svg v-if="qr" :viewBox="`0 0 ${qr.size} ${qr.size}`" width="176" height="176" style="background: #fff" shape-rendering="crispEdges" role="img" aria-label="QR code for the authenticator app">
          <path :d="qr.path" fill="#000" />
        </svg>
        <code style="overflow-wrap: anywhere; user-select: all">{{ setup.secret }}</code>
      </template>
      <div class="grid">
        <label v-if="setup === null" class="field">
          <span class="field__label">current secret</span>
          <input v-model="secret" type="password" autocomplete="current-password">
        </label>
        <label v-if="setup !== null || on" class="field">
          <span class="field__label">code</span>
          <input v-model="code" type="text" autocomplete="one-time-code" spellcheck="false">
          <span v-if="on" class="field__hint">from the app, or a recovery code</span>
        </label>
      </div>
      <p v-if="error" class="note note--error">
        {{ error }}
      </p>
      <div class="actions actions--start">
        <button v-if="setup !== null" type="button" class="btn btn--sm" @click="forget">
          Cancel
        </button>
        <button type="submit" class="btn btn--sm btn--primary" :disabled="busy || (setup === null ? secret.length === 0 || (on && code.length === 0) : code.length === 0)">
          {{ setup !== null ? 'Switch it on' : on ? 'Switch it off' : 'Set up' }}
        </button>
      </div>
    </template>
  </form>
</template>
