<script setup lang="ts">
import type { HostConfig, WslTemperatureStatus } from '@shared/contracts'
import type { HostForm } from '@/components/settings/settingsForm'
import { errorMessage } from '@shared/error-message'
import { computed, onMounted, ref } from 'vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import Notice from '@/components/settings/Notice.vue'
import { numberModel, secondsModel } from '@/components/settings/settingsForm'
import AppButton from '@/components/ui/AppButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import NumberField from '@/components/ui/NumberField.vue'
import TextAreaField from '@/components/ui/TextAreaField.vue'
import TextField from '@/components/ui/TextField.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import ToneBadge from '@/components/ui/ToneBadge.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'

const props = defineProps<{
  /** The saved block, for the JSON preview and the dirty check. */
  config: HostConfig | null
  alerts: string[]
  dirty: boolean
}>()

const emit = defineEmits<{ reset: [] }>()

const host = defineModel<HostForm>('host', { required: true })

// Seconds: the floor is 5 s, so a sub-second sample interval does not exist. Shown as `15`, not
// `15000`. The command's own timeout stays in ms — its floor is 100 ms, where seconds would round
// away values the schema accepts.
const intervalSeconds = secondsModel(() => host.value.intervalMs, value => (host.value.intervalMs = value), 15_000)
const diskUsedPercent = numberModel(() => host.value.diskUsedPercent, value => (host.value.diskUsedPercent = value), 90)
const memoryUsedPercent = numberModel(() => host.value.memoryUsedPercent, value => (host.value.memoryUsedPercent = value), 90)
const swapUsedPercent = numberModel(() => host.value.swapUsedPercent, value => (host.value.swapUsedPercent = value), 50)
const loadPerCpu = numberModel(() => host.value.loadPerCpu, value => (host.value.loadPerCpu = value), 2)
const tempCelsius = numberModel(() => host.value.tempCelsius, value => (host.value.tempCelsius = value), 85)
const tempCommandTimeout = numberModel(() => host.value.tempCommandTimeoutMs, value => (host.value.tempCommandTimeoutMs = value), 5000)

/**
 * The WSL2 bridge.
 *
 * A WSL2 guest cannot read a temperature, so the panel offers to install a Windows-side helper and
 * fill the command in. Only fetched on WSL — everywhere else the block is absent, because a button
 * that cannot work is worse than no button.
 */
const bridge = ref<WslTemperatureStatus | null>(null)
const bridgeBusy = ref(false)
const bridgeError = ref<string | null>(null)
const showBridge = computed(() => bridge.value?.supported === true)

onMounted(async () => {
  try {
    const status = await api.fetchWslTemperature()
    bridge.value = status
  }
  catch {
    // Not a WSL guest, or an older panel without the route: the block simply does not appear.
    bridge.value = null
  }
})

/** Write the helper. Without the library this answers `needsDownload` and the button becomes a question. */
async function setupBridge(): Promise<void> {
  bridgeBusy.value = true
  bridgeError.value = null
  try {
    const status = await api.installWslTemperature()
    bridge.value = status
    // The panel only writes the command when the helper answered — a setup that cannot work must not
    // look configured, so mirror whatever it actually did rather than assuming it succeeded.
    if (status.configured && status.tempCommand !== null && status.tempCommand !== undefined)
      host.value.tempCommand = status.tempCommand
  }
  catch (caught) {
    bridgeError.value = errorMessage(caught)
  }
  finally {
    bridgeBusy.value = false
  }
}

/** The consented press: fetches LibreHardwareMonitor, then writes the helper. */
async function setupBridgeWithDownload(): Promise<void> {
  bridgeBusy.value = true
  bridgeError.value = null
  try {
    const status = await api.installWslTemperature({ download: true })
    bridge.value = status
    if (status.configured && status.tempCommand !== null && status.tempCommand !== undefined)
      host.value.tempCommand = status.tempCommand
  }
  catch (caught) {
    bridgeError.value = errorMessage(caught)
  }
  finally {
    bridgeBusy.value = false
  }
}

async function removeBridge(): Promise<void> {
  bridgeBusy.value = true
  bridgeError.value = null
  try {
    bridge.value = await api.removeWslTemperature()
    host.value.tempCommand = ''
  }
  catch (caught) {
    bridgeError.value = errorMessage(caught)
  }
  finally {
    bridgeBusy.value = false
  }
}
</script>

<template>
  <FieldGroup
    :title="t('settings.host.title')"
    :description="t('settings.host.description')"
  >
    <template #actions>
      <AppButton size="xs" variant="ghost" :disabled="!props.dirty" @click="emit('reset')">
        {{ t('common.reset') }}
      </AppButton>
    </template>

    <ToggleSwitch
      v-model="host.enabled"
      :label="t('settings.host.enabled')"
      :hint="t('settings.host.enabledHint')"
      wide
    />
    <NumberField v-model="intervalSeconds" :label="t('settings.host.interval')" :min="5" :hint="t('settings.host.intervalHint')" />
    <TextAreaField v-model="host.diskPaths" :label="t('settings.host.diskPaths')" :hint="t('settings.host.diskPathsHint')" :rows="2" mono />
    <NumberField v-model="diskUsedPercent" :label="t('settings.host.diskUsed')" :min="0" :max="100" :hint="t('settings.host.zeroDisables')" />
    <NumberField v-model="memoryUsedPercent" :label="t('settings.host.memoryUsed')" :min="0" :max="100" :hint="t('settings.host.zeroDisables')" />
    <NumberField v-model="swapUsedPercent" :label="t('settings.host.swapUsed')" :min="0" :max="100" :hint="t('settings.host.zeroDisables')" />
    <NumberField v-model="loadPerCpu" :label="t('settings.host.loadPerCpu')" :min="0" :hint="t('settings.host.loadPerCpuHint')" />
    <NumberField v-model="tempCelsius" :label="t('settings.host.tempCelsius')" :min="0" :hint="t('settings.host.tempCelsiusHint')" />
    <!--
      Where the platform exposes no sensor (a WSL2 guest above all) the tile reads "n/a", and this is
      how a person supplies the reading themselves. `docs/SERVERS.md` carries the WSL2 one-liner.
    -->
    <TextField
      v-model="host.tempCommand"
      :label="t('settings.host.tempCommand')"
      :hint="t('settings.host.tempCommandHint')"
      :placeholder="t('settings.host.tempCommandPlaceholder')"
      wide
    />
    <NumberField
      v-if="host.tempCommand.trim().length > 0"
      v-model="tempCommandTimeout"
      :label="t('settings.host.tempCommandTimeout')"
      :min="100"
      :max="30000"
      :hint="t('settings.host.tempCommandTimeoutHint')"
    />
  </FieldGroup>

  <!--
    The WSL2 bridge. A guest has no sensor the kernel can read, so the tile is honest but useless
    until someone bridges to the Windows host; this is that, behind one button.
  -->
  <FieldGroup
    v-if="showBridge"
    :title="t('settings.host.wslTitle')"
    :description="t('settings.host.wslDescription')"
  >
    <div class="flex flex-wrap items-center gap-2 sm:col-span-2">
      <!--
        The library is a ~6 MB third-party binary, so the click that installs it names it first. One
        press writes the helper and answers "needs the library"; the second is the question, and only
        its confirm downloads.
      -->
      <ConfirmButton
        v-if="!bridge?.configured && bridge?.needsDownload"
        :label="t('settings.host.wslDownloadNow')"
        :confirm-label="t('settings.host.wslDownloadConfirm')"
        :title="t('settings.host.wslDownloadTitle')"
        :hint="t('settings.host.wslDownloadHint')"
        variant="primary"
        confirm-variant="primary"
        size="xs"
        :loading="bridgeBusy"
        @confirm="setupBridgeWithDownload()"
      />
      <AppButton
        v-else-if="!bridge?.configured"
        size="xs"
        variant="primary"
        :loading="bridgeBusy"
        @click="setupBridge()"
      >
        {{ t('settings.host.wslSetup') }}
      </AppButton>
      <AppButton
        v-else
        size="xs"
        variant="secondary"
        :loading="bridgeBusy"
        @click="removeBridge()"
      >
        {{ t('settings.host.wslRemove') }}
      </AppButton>
      <span v-if="bridge?.lastReadingCelsius !== null && bridge?.lastReadingCelsius !== undefined" class="text-2xs font-medium text-ok">
        {{ t('settings.host.wslReading', { celsius: bridge.lastReadingCelsius }) }}
      </span>
    </div>
    <p v-if="bridge?.lastError" class="text-2xs text-danger sm:col-span-2" role="status">
      {{ t('settings.host.wslFailed', { reason: bridge.lastError }) }}
    </p>
    <p v-else-if="bridge?.configured && !bridge?.libraryPresent" class="text-2xs text-warn sm:col-span-2">
      {{ t('settings.host.wslNeedsLibrary') }}
    </p>
    <Notice v-if="bridgeError" tone="danger">
      {{ bridgeError }}
    </Notice>
  </FieldGroup>

  <div v-if="props.alerts.length > 0" class="mt-3 flex flex-wrap items-center gap-1.5">
    <span class="text-xs text-muted">{{ t('settings.host.breachingNow') }}</span>
    <ToneBadge v-for="alert in props.alerts" :key="alert" tone="danger" dot>
      {{ alert }}
    </ToneBadge>
  </div>
  <p v-else-if="host.enabled" class="mt-3 text-xs text-muted">
    {{ t('settings.host.nothingBreaching') }}
  </p>
</template>
