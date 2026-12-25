<script setup lang="ts">
import type { ControlView } from '@shared/contracts'
import type { ListenerMove } from '@ui-shared/followMove'
import type { Ref } from 'vue'
import { errorMessage } from '@shared/error-message'
import { computed, ref } from 'vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import * as api from '@/lib/api'

/** The switch, which the page saves, and the certificate pair, which is stored at once. */
const props = defineProps<{
  view: ControlView | null
  /** Follows a panel that moves its listener; `false` once the browser is leaving this page. */
  follow: (move: ListenerMove, message: Ref<string | null>, error: Ref<string | null>) => Promise<boolean>
}>()
const enabled = defineModel<boolean>('enabled', { required: true })

const control = useControlPlane()

const tlsAddress = computed(() => {
  const { view } = props
  return view ? `${view.protocol}://${view.bindHost}:${view.port}` : '—'
})

const certInput = ref('')
const keyInput = ref('')
const tlsMessage = ref<string | null>(null)
const tlsError = ref<string | null>(null)

async function readFileInto(event: Event, target: 'cert' | 'key'): Promise<void> {
  const input = event.target as HTMLInputElement
  const file = input.files?.[0]
  if (!file)
    return
  const text = await file.text()
  if (target === 'cert')
    certInput.value = text
  else keyInput.value = text
}

async function uploadCertificate(): Promise<void> {
  tlsError.value = null
  tlsMessage.value = null
  try {
    const result = await api.uploadTls(certInput.value, keyInput.value)
    certInput.value = ''
    keyInput.value = ''
    tlsMessage.value = 'certificate stored'
    if (await props.follow(result, tlsMessage, tlsError))
      await control.refresh()
  }
  catch (caught) {
    tlsError.value = errorMessage(caught)
  }
}

async function removeCertificate(): Promise<void> {
  tlsError.value = null
  tlsMessage.value = null
  try {
    const result = await api.clearTls()
    tlsMessage.value = 'certificate removed'
    if (await props.follow(result, tlsMessage, tlsError))
      await control.refresh()
  }
  catch (caught) {
    tlsError.value = errorMessage(caught)
  }
}
</script>

<template>
  <section class="pane">
    <div class="pane__head">
      <span class="pane__title">tls</span>
      <span class="view__spacer" />
      <span v-if="view?.tls.certPresent" class="chip chip--ok">certificate present</span>
      <span v-else class="chip chip--neutral">no certificate</span>
    </div>
    <div class="pane__body">
      <div class="group">
        <div class="grid">
          <ToggleSwitch v-model="enabled" label="serve the panel over https" />
          <label class="field">
            <span class="field__label">live address</span>
            <input :value="tlsAddress" disabled>
          </label>
        </div>

        <div v-if="view?.tls.error" class="note note--error">
          {{ view.tls.error }}
        </div>
        <p v-else-if="view?.tls.certPresent" class="note note--ok">
          {{ view.tls.subject }}
          <br>
          issued by {{ view.tls.issuer ?? '—' }} · expires {{ view.tls.validTo?.slice(0, 10) }} ({{ view.tls.daysRemaining }} days) · key matches: {{ view.tls.keyMatches ? 'yes' : 'no' }}
          <br>
          <code>{{ view.tls.fingerprint }}</code>
        </p>
        <p v-else class="note">
          No certificate uploaded. Upload a PEM pair (a self-signed one is fine for a
          home network) and tick the box above to serve https.
        </p>
      </div>

      <div class="group">
        <div class="group__head">
          <span class="group__title">upload a pem pair</span>
        </div>
        <div class="grid grid--wide">
          <label class="field">
            <span class="field__label">certificate file (.pem/.crt)</span>
            <input type="file" accept=".pem,.crt,.cer,text/plain" @change="readFileInto($event, 'cert')">
          </label>
          <label class="field">
            <span class="field__label">private key file (.pem/.key)</span>
            <input type="file" accept=".pem,.key,text/plain" @change="readFileInto($event, 'key')">
          </label>
          <label class="field grid__full">
            <span class="field__label">or paste the certificate</span>
            <textarea v-model="certInput" rows="3" spellcheck="false" placeholder="-----BEGIN CERTIFICATE-----" />
          </label>
          <label class="field grid__full">
            <span class="field__label">or paste the private key</span>
            <textarea v-model="keyInput" rows="3" spellcheck="false" placeholder="-----BEGIN PRIVATE KEY-----" />
          </label>
        </div>

        <p v-if="tlsError" class="note note--error">
          {{ tlsError }}
        </p>
        <p v-if="tlsMessage" class="note note--ok">
          {{ tlsMessage }}
        </p>

        <div class="actions actions--start">
          <ConfirmButton
            v-if="view?.tls.certPresent"
            label="Remove certificate"
            confirm-label="Confirm remove"
            tone="danger"
            title="Delete this certificate pair?"
            hint="TLS stays on but has nothing to serve, so the panel falls back to http once the listener rebinds."
            @confirm="removeCertificate"
          />
          <button
            type="button"
            class="btn btn--sm btn--primary"
            :disabled="certInput.trim().length === 0 || keyInput.trim().length === 0"
            @click="uploadCertificate"
          >
            Save certificate
          </button>
        </div>
      </div>
    </div>
  </section>
</template>
