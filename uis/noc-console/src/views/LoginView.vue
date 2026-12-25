<script setup lang="ts">
import { computed, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { useControlPlane } from '@/composables/useControlPlane'
import { useSession } from '@/composables/useSession'

const route = useRoute()
const router = useRouter()
const control = useControlPlane()
const { session, error, needsCode, forgetCode, login } = useSession()

const accountId = ref('')
const password = ref('')
const code = ref('')
const submitting = ref(false)

const firstRun = computed(() => session.value?.passwordSet === false)
const usingDefault = computed(() => session.value?.usingDefaultPassword === true)
const noAuth = computed(() => session.value !== null && !session.value.authRequired)
const exposed = computed(() => control.control.value?.auth.exposed === true)
const blockedReason = computed(() => control.control.value?.auth.blockedReason ?? null)
const controlUrl = computed(() => control.control.value?.url ?? '')

watch(accountId, forgetCode)

function focusCode(node: { el: unknown }): void {
  (node.el as HTMLInputElement).focus()
}

async function submit(): Promise<void> {
  submitting.value = true
  try {
    if (await login(accountId.value, password.value, code.value)) {
      password.value = ''
      code.value = ''
      await control.refresh()
      /*
       * The guard sends an unauthenticated visitor here with `?next=<page>`. Without one, `/` is
       * the only destination that needs no `:workspaceId`; the guard rewrites it.
       */
      const next = typeof route.query.next === 'string' ? route.query.next : '/'
      await router.push(next)
    }
  }
  finally {
    submitting.value = false
  }
}
</script>

<template>
  <div class="view login">
    <div class="login__panel">
      <div class="login__head">
        <span class="brand__mark" />
        <h1 class="overlay__title">
          home-hosted
        </h1>
        <span class="view__spacer" />
        <span class="chip chip--accent">sign in</span>
      </div>

      <form class="login__body" @submit.prevent="submit">
        <p v-if="firstRun" class="note note--warn">
          No password is set, so nothing protects this panel. Set one under Settings, or run
          <code>home-hosted account reset</code> on the machine itself.
        </p>
        <p v-else-if="noAuth" class="note note--warn">
          Authentication is off or has no password to check — the panel is not asking for one.
        </p>

        <p v-if="usingDefault" class="note note--warn">
          The panel is still on its first-run password — <code>home-hosted status</code> shows it on
          the machine. Change it under Settings once you are in.
        </p>

        <p v-if="blockedReason" class="note note--error">
          {{ blockedReason }}
        </p>
        <p v-else-if="exposed" class="note note--warn">
          This panel is reachable beyond <code>127.0.0.1</code>. Keep the secret strong, or
          put a TLS-terminating proxy in front of it.
        </p>

        <!--
          The id and the secret are two halves of one credential, asked for together: the panel
          refuses a wrong id and a wrong secret identically.
        -->
        <label class="field">
          <span class="field__label">account id</span>
          <input
            v-model="accountId"
            type="text"
            autocomplete="username"
            autocapitalize="none"
            spellcheck="false"
            autofocus
            placeholder="default"
            required
          >
        </label>

        <label class="field">
          <span class="field__label">secret</span>
          <input
            v-model="password"
            type="password"
            autocomplete="current-password"
            placeholder="the account's secret"
            required
          >
        </label>

        <label v-if="needsCode" class="field">
          <span class="field__label">code</span>
          <input
            v-model="code"
            type="text"
            autocomplete="one-time-code"
            autocapitalize="none"
            spellcheck="false"
            required
            @vue:mounted="focusCode"
          >
          <span class="field__hint">from your authenticator app, or a recovery code</span>
        </label>

        <button type="submit" class="btn btn--primary" :disabled="submitting || password.length === 0 || accountId.length === 0">
          {{ submitting ? 'signing in…' : 'sign in' }}
        </button>

        <p v-if="error" class="note note--error">
          {{ error }}
        </p>
      </form>

      <div class="login__foot">
        <span v-if="exposed" class="chip chip--warn">exposed</span>
        <code class="truncate">{{ controlUrl || 'control panel' }}</code>
      </div>
    </div>
  </div>
</template>
