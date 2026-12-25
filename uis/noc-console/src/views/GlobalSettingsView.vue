<script setup lang="ts">
import type { AuthStatus, BackupScope, ConfigUndone, ControlView } from '@shared/contracts'
import type { Patch } from '@shared/patch-diff'
import type { ListenerMove } from '@ui-shared/followMove'
import type { Ref } from 'vue'
import type { SettingsSaved, SettingsView } from '@/lib/api'
import { offsiteForm } from '@shared/backup-offsite-form'
import { errorMessage } from '@shared/error-message'
import { arrayToLines } from '@shared/fields'
import { countLeaves, describeChanges } from '@shared/patch-diff'
import { msToSeconds, secondsToMsOr } from '@shared/ui-format'
import { followMove, moveKept, moveTarget } from '@ui-shared/followMove'
import { useFormBlocks } from '@ui-shared/useFormBlocks'
import { useUnsavedGuard } from '@ui-shared/useUnsavedGuard'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import BackupSettings from '@/components/BackupSettings.vue'
import BindField from '@/components/BindField.vue'
import ConfigHistorySection from '@/components/ConfigHistorySection.vue'
import InterfaceSettings from '@/components/InterfaceSettings.vue'
import PasswordSettings from '@/components/PasswordSettings.vue'
import PathsSettings from '@/components/PathsSettings.vue'
import TlsSettings from '@/components/TlsSettings.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { vFocusTrap } from '@/composables/useFocusTrap'
import { useReviewSheet } from '@/composables/useReviewSheet'
import { changesOpen, flash } from '@/composables/useUi'
import * as api from '@/lib/api'
import { formatChangeValue, formatDateTime } from '@/lib/format'
import { secondsOf } from '@/lib/forms'
import { authConfig, buildGlobalPatch, repairGlobalForm } from '@/lib/settingsPatch'

/**
 * The panel-wide groups. Server defaults, log retention, notifications and DDNS belong to a
 * workspace and live on the workspace settings page.
 */
const control = useControlPlane()

const state = computed(() => control.appState.value)
const controlView = computed<ControlView | null>(() => control.control.value)
/** What the last update check learned; `null` while it is off. */
const updateState = computed(() => {
  const update = control.update.value
  if (update === null)
    return null
  const checked = update.checkedAt === null ? 'no update check has succeeded yet' : `last update check ${formatDateTime(update.checkedAt)}: latest is ${update.latest ?? '—'}`
  return update.error === null ? checked : `${checked} · the last attempt failed: ${update.error}`
})
/** The panel's own *config* (not the derived view) drives the host/backups forms. */
const settings = ref<SettingsView | null>(null)
const settingsMessage = ref<string | null>(null)
const settingsError = ref<string | null>(null)
const saving = ref(false)

const form = reactive({
  control: {
    label: 'NOC console',
    port: 3999,
    host: 'local' as string,
    openBrowser: false,
    updateCheck: false,
    allowedHosts: '',
    tlsEnabled: false,
  },
  host: {
    enabled: true,
    intervalMs: 15000,
    diskPaths: '.',
    diskUsedPercent: 90,
    memoryUsedPercent: 90,
    swapUsedPercent: 50,
    loadPerCpu: 2,
    tempCelsius: 85,
    tempCommand: '',
    tempCommandTimeoutMs: 5000,
  },
  backups: {
    enabled: true,
    keep: 5,
    includePaths: '',
    scheduleEnabled: false,
    scheduleHours: 24,
    scheduleKeep: 7,
    // `null` is the whole default scope — what an untouched schedule has always captured.
    scheduleScope: null as BackupScope | null,
    scheduleEncrypt: false,
    offsite: offsiteForm(undefined),
  },
  auth: {
    enabled: false,
    sessionTtlMs: 604800000,
    cookieSecure: 'auto' as AuthStatus['cookieSecure'],
    trustProxy: 'off',
    maxLoginAttempts: 5,
    lockoutMs: 60000,
  },
})

type FormBlock = 'control' | 'auth' | 'host' | 'backups'

function fillControl(): boolean {
  const view = controlView.value
  if (!view)
    return false
  Object.assign(form.control, {
    label: view.label,
    port: view.port,
    host: view.host,
    openBrowser: view.openBrowser,
    updateCheck: view.updateCheck ?? false,
    allowedHosts: (view.allowedHosts ?? []).join('\n'),
    tlsEnabled: view.tls.enabled,
  })
  return true
}

function fillAuth(): boolean {
  const view = controlView.value
  if (!view)
    return false
  Object.assign(form.auth, authConfig(view.auth))
  return true
}

function fillHost(): boolean {
  const configured = settings.value
  if (!configured)
    return false
  Object.assign(form.host, { ...configured.host, diskPaths: arrayToLines(configured.host.diskPaths) })
  return true
}

function fillBackups(): boolean {
  const configured = settings.value
  if (!configured)
    return false
  Object.assign(form.backups, {
    enabled: configured.backups.enabled,
    keep: configured.backups.keep,
    includePaths: arrayToLines(configured.backups.includePaths),
    // Absent means an older panel, which has no schedule to honour: the schema default says "off".
    scheduleEnabled: (configured.backups.schedule?.intervalMs ?? 0) > 0,
    // Rounded for display only; the patch leaves `intervalMs` out unless the field was edited.
    scheduleHours: Math.max(1, Math.round((configured.backups.schedule?.intervalMs ?? 0) / 3_600_000) || 1),
    scheduleKeep: configured.backups.schedule?.keep ?? 7,
    scheduleScope: configured.backups.schedule?.scope ?? null,
    scheduleEncrypt: configured.backups.schedule?.encrypt === true,
    offsite: offsiteForm(configured.backups.offsite),
  })
  return true
}

function blockSnapshot(block: FormBlock): unknown {
  switch (block) {
    case 'control': return { ...form.control }
    case 'auth': return { ...form.auth }
    case 'host': return { ...form.host }
    case 'backups': return { ...form.backups, offsite: { ...form.backups.offsite } }
  }
}

const { snapshots, forget: forgetSnapshots, refill, syncFromLive } = useFormBlocks<FormBlock>({
  control: fillControl,
  auth: fillAuth,
  host: fillHost,
  backups: fillBackups,
}, blockSnapshot)

async function loadSettings(): Promise<void> {
  try {
    settings.value = await api.fetchSettings()
    refill()
  }
  catch (caught) {
    settingsError.value = errorMessage(caught)
  }
}

onMounted(loadSettings)

watch([controlView, settings, state], () => {
  syncFromLive()
}, { immediate: true })

/** Switching to "custom" starts from the live address when it is already a specific one. */
const bindSeed = computed(() => {
  const live = controlView.value?.bindHost ?? ''
  return live !== '' && live !== '0.0.0.0' && live !== '127.0.0.1' ? live : (controlView.value?.lanAddress ?? '')
})

const liveAddress = computed(() => controlView.value?.url ?? '—')

const passwordSet = computed(() => controlView.value?.auth.passwordSet === true)
const blockedReason = computed(() => controlView.value?.auth.blockedReason ?? null)
const exposed = computed(() => controlView.value?.auth.exposed === true)
const usingDefaultPassword = computed(() => controlView.value?.auth.usingDefaultPassword === true)
const authEnabledWithoutPassword = computed(() => form.auth.enabled && !passwordSet.value)

/** Listener, auth, TLS, host vitals and backups — the panel-wide groups. */
const pendingPatch = computed(() => {
  const view = controlView.value
  if (!view)
    return null
  if (settings.value !== null)
    repairGlobalForm(form, view, settings.value.host, settings.value.backups)
  return buildGlobalPatch({
    form,
    view,
    configured: settings.value === null ? null : { host: settings.value.host, backups: settings.value.backups },
    snapshots,
  })
})

const changedCount = computed(() => (pendingPatch.value === null ? 0 : countLeaves(pendingPatch.value as Patch)))

/** Leaving with edits pending asks first, in the same review sheet the header opens. */
const guard = useUnsavedGuard(() => changedCount.value > 0)

const { openChanges, closeChanges, saveFromDialog } = useReviewSheet(guard, saveSettings)

function leaveWithoutSaving(): void {
  forgetSnapshots()
  refill()
  changesOpen.value = false
  guard.leave()
}

/** What every patched field is compared against, keyed the way the patch is. */
const currentSnapshot = computed<Patch>(() => {
  const view = controlView.value
  const configured = settings.value
  return {
    control: view === null
      ? {}
      : {
          label: view.label,
          port: view.port,
          host: view.host,
          openBrowser: view.openBrowser,
          updateCheck: view.updateCheck ?? false,
          allowedHosts: view.allowedHosts ?? [],
          tls: { enabled: view.tls.enabled },
          auth: authConfig(view.auth),
        },
    host: configured === null ? {} : { ...configured.host, diskPaths: configured.host.diskPaths },
    backups: configured === null
      ? {}
      : {
          enabled: configured.backups.enabled,
          keep: configured.backups.keep,
          includePaths: configured.backups.includePaths,
          schedule: configured.backups.schedule ?? {},
          offsite: configured.backups.offsite ?? {},
        },
  }
})

const changes = computed(() => (pendingPatch.value === null ? [] : describeChanges(pendingPatch.value as Patch, currentSnapshot.value)))

/** Follows a panel that restarts or moves its listener; `false` once the browser is leaving this page. */
async function followPanel(move: ListenerMove, message: Ref<string | null>, error: Ref<string | null>): Promise<boolean> {
  const target = moveTarget(move)
  if (target === null)
    return true
  message.value = target === window.location.origin ? 'saved — the control panel is restarting, reconnecting…' : `saved — moving to ${target}…`
  flash(message.value)
  const outcome = await followMove(target)
  if (outcome === 'reconnected') {
    message.value = 'saved — reconnected'
    flash(message.value)
  }
  else if (outcome === 'failed') {
    message.value = null
    error.value = `the control panel did not answer on ${target} — check the console`
    flash(error.value, 'error')
  }
  return outcome !== 'leaving'
}

async function afterUndo({ move }: ConfigUndone): Promise<void> {
  if (move !== undefined && !await followPanel(move, settingsMessage, settingsError))
    return
  await control.refresh()
  try {
    settings.value = await api.fetchSettings()
    syncFromLive()
  }
  catch (caught) {
    settingsError.value = errorMessage(caught)
  }
}

async function saveSettings(): Promise<void> {
  saving.value = true
  settingsError.value = null
  settingsMessage.value = null

  try {
    const view = controlView.value
    if (!view) {
      settingsError.value = 'the settings are still loading'
      flash(settingsError.value, 'error')
      return
    }

    if (settings.value !== null)
      repairGlobalForm(form, view, settings.value.host, settings.value.backups)
    const globalPatch = buildGlobalPatch({
      form,
      view,
      configured: settings.value === null ? null : { host: settings.value.host, backups: settings.value.backups },
      snapshots,
    })
    if (Object.keys(globalPatch).length === 0) {
      // The inline note sits at the end of a long scrolling body, so flash the outcome as well.
      flash('nothing changed')
      settingsMessage.value = 'nothing changed'
      return
    }

    const outcome = await control.saveSettings(globalPatch)
    if (!outcome.ok) {
      settingsError.value = outcome.error
      flash(outcome.error, 'error')
      return
    }
    const saved: SettingsSaved = outcome.value

    settings.value = saved
    // What was saved is what live state holds now, so every block may follow it again.
    forgetSnapshots()
    refill()

    if (!saved.rebinding) {
      settingsMessage.value = 'saved'
      flash('panel settings saved')
      return
    }

    if (await followPanel(saved, settingsMessage, settingsError))
      await control.refresh()
    if (saved.rebinding && settingsError.value === null && controlView.value !== null && !moveKept(globalPatch.control, controlView.value)) {
      settingsMessage.value = null
      settingsError.value = 'the control panel could not listen that way, so it went back to its old listener settings'
      flash(settingsError.value, 'error')
    }
  }
  finally {
    saving.value = false
  }
}

const globalSettingsPath = computed(() => control.settingsPath.value ?? '—')

function applyUiStatus(ui: SettingsView['ui']): void {
  if (settings.value !== null)
    settings.value = { ...settings.value, ui }
}
</script>

<template>
  <div class="view">
    <header class="view__head">
      <h1 class="view__title">
        global settings
      </h1>
      <span class="view__count">panel-wide · shared by every workspace</span>
      <span v-if="controlView?.restartRequired" class="chip chip--warn">restart required</span>
      <span class="view__spacer" />
      <button
        v-if="changedCount > 0"
        type="button"
        class="btn btn--sm btn--ghost changelink"
        @click="openChanges"
      >
        <span class="mono">{{ changedCount }}</span> field{{ changedCount === 1 ? '' : 's' }} changed
      </button>
      <button type="button" class="btn btn--sm btn--primary" :disabled="saving || changedCount === 0" @click="saveSettings">
        {{ saving ? 'Saving…' : 'Save settings' }}
      </button>
    </header>

    <div class="view__body">
      <section class="pane">
        <div class="pane__head">
          <span class="pane__title">control panel listener</span>
          <span class="view__spacer" />
          <span class="mono faint">{{ controlView?.bindHost ?? '—' }}:{{ controlView?.port ?? '—' }}</span>
        </div>
        <div class="pane__body">
          <div class="group">
            <div class="grid">
              <label class="field">
                <span class="field__label">panel label</span>
                <input v-model="form.control.label" maxlength="60">
              </label>
              <label class="field">
                <span class="field__label">port</span>
                <input v-model.number="form.control.port" inputmode="numeric">
              </label>
              <BindField v-model="form.control.host" :seed="bindSeed" />
              <ToggleSwitch v-model="form.control.openBrowser">
                open a browser on <code>up</code>
              </ToggleSwitch>
              <!-- A panel that predates the check refuses the setting, so it is not offered. -->
              <ToggleSwitch
                v-if="controlView?.updateCheck !== undefined"
                v-model="form.control.updateCheck"
                label="tell me when a new release is out"
                hint="About once a day the panel requests the public home-hosted package metadata from registry.npmjs.org, which sees this machine's IP address like any request; no identity or version is sent, and nothing is installed."
              />
              <label class="field">
                <span class="field__label">allowed public hostnames <small>one per line — only for a name an external proxy forwards here</small></span>
                <textarea v-model="form.control.allowedHosts" rows="2" spellcheck="false" placeholder="panel.example.com" />
              </label>
              <label class="field">
                <span class="field__label">live address</span>
                <input :value="liveAddress" disabled>
              </label>
            </div>
            <p v-if="updateState" class="note">
              {{ updateState }}
            </p>
            <p v-if="controlView?.restartRequired" class="note note--warn">
              The listener is running on a different address than the config. Saving
              (or restarting) moves it.
            </p>
          </div>
        </div>
      </section>

      <InterfaceSettings :ui="settings?.ui ?? null" @changed="applyUiStatus" />

      <section class="pane">
        <div class="pane__head">
          <span class="pane__title">authentication</span>
          <span class="view__spacer" />
          <span v-if="passwordSet" class="chip chip--ok">password set</span>
          <span v-else class="chip chip--danger">no password</span>
        </div>
        <div class="pane__body">
          <div class="group">
            <div class="grid">
              <ToggleSwitch v-model="form.auth.enabled" label="require a password" />
              <label class="field">
                <span class="field__label">behind a reverse proxy</span>
                <select v-model="form.auth.trustProxy">
                  <option value="off">no — ignore x-forwarded-*</option>
                  <option value="loopback">yes, from this machine only</option>
                  <option value="any">yes, from any caller</option>
                </select>
              </label>
              <label class="field">
                <span class="field__label">session lifetime (s)</span>
                <input :value="msToSeconds(form.auth.sessionTtlMs)" inputmode="numeric" @input="form.auth.sessionTtlMs = secondsToMsOr(secondsOf($event), form.auth.sessionTtlMs)">
              </label>
              <label class="field">
                <span class="field__label">cookie secure</span>
                <select v-model="form.auth.cookieSecure">
                  <option value="auto">auto — https only</option>
                  <option value="always">always</option>
                  <option value="never">never (plain http)</option>
                </select>
              </label>
              <label class="field">
                <span class="field__label">max login attempts</span>
                <input v-model.number="form.auth.maxLoginAttempts" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">lockout (s)</span>
                <input :value="msToSeconds(form.auth.lockoutMs)" inputmode="numeric" @input="form.auth.lockoutMs = secondsToMsOr(secondsOf($event), form.auth.lockoutMs)">
              </label>
            </div>

            <p v-if="usingDefaultPassword" class="note note--warn">
              The panel is still using the first-run password it started with. Change it below —
              binding beyond <code>127.0.0.1</code> stays refused until you do.
            </p>
            <p v-if="blockedReason" class="note note--error">
              {{ blockedReason }}
            </p>
            <p v-else-if="authEnabledWithoutPassword" class="note note--warn">
              Authentication is on but no password is set, so nothing is required yet — and
              binding beyond <code>127.0.0.1</code> stays refused until one exists.
            </p>
            <p v-else-if="exposed" class="note note--warn">
              This panel is reachable beyond <code>127.0.0.1</code>. Keep the password strong,
              or put a TLS-terminating proxy in front of it.
            </p>
          </div>
        </div>
      </section>

      <PasswordSettings :password-set="passwordSet" :exposed="exposed" />

      <section class="pane">
        <div class="pane__head">
          <span class="pane__title">host vitals thresholds</span>
          <span class="view__spacer" />
          <span v-if="control.host.value?.alerts.length" class="chip chip--danger">{{ control.host.value?.alerts.length }} alert{{ control.host.value?.alerts.length === 1 ? '' : 's' }}</span>
          <span v-else class="chip chip--ok">quiet</span>
        </div>
        <div class="pane__body">
          <div class="group">
            <div class="grid">
              <ToggleSwitch v-model="form.host.enabled" label="sample this machine" />
              <label class="field">
                <span class="field__label">interval (s)</span>
                <input :value="msToSeconds(form.host.intervalMs)" inputmode="numeric" @input="form.host.intervalMs = secondsToMsOr(secondsOf($event), form.host.intervalMs)">
              </label>
              <label class="field grid__full">
                <span class="field__label">disk paths <small>one per line</small></span>
                <textarea v-model="form.host.diskPaths" rows="2" spellcheck="false" placeholder=".&#10;{home}" />
              </label>
              <label class="field">
                <span class="field__label">disk used %</span>
                <input v-model.number="form.host.diskUsedPercent" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">memory used %</span>
                <input v-model.number="form.host.memoryUsedPercent" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">swap used %</span>
                <input v-model.number="form.host.swapUsedPercent" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">load per cpu</span>
                <input v-model.number="form.host.loadPerCpu" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">cpu temp °C</span>
                <input v-model.number="form.host.tempCelsius" inputmode="numeric">
              </label>
              <label class="field grid__full">
                <span class="field__label">temperature command</span>
                <input v-model="form.host.tempCommand" placeholder="cat /sys/class/hwmon/hwmon0/temp1_input">
              </label>
              <label v-if="form.host.tempCommand.trim()" class="field">
                <span class="field__label">command timeout ms</span>
                <input v-model.number="form.host.tempCommandTimeoutMs" inputmode="numeric">
              </label>
            </div>
            <p class="note">
              The command prints one number in °C. For a machine with no readable sensor — a WSL2
              guest above all; docs/SERVERS.md has the setup. Empty uses the built-in probe.
            </p>
            <p class="note">
              A threshold of 0 disables that alert. Breaches notify once (and once on recovery).
              <template v-if="control.host.value?.alerts.length">
                <br>Now: <span class="warn">{{ control.host.value?.alerts.join(' · ') }}</span>
              </template>
            </p>
          </div>
        </div>
      </section>

      <BackupSettings v-model:form="form.backups" />

      <TlsSettings v-model:enabled="form.control.tlsEnabled" :view="controlView" :follow="followPanel" />

      <PathsSettings :settings-path="globalSettingsPath" />

      <section class="pane">
        <div class="pane__head">
          <span class="pane__title">config history</span>
          <span class="view__spacer" />
          <span class="faint">panel-wide settings and the reverse proxy</span>
        </div>
        <div class="pane__body">
          <ConfigHistorySection :saving="saving" :undone="afterUndo" />
        </div>
      </section>

      <p v-if="settingsError" class="note note--error settings-note">
        {{ settingsError }}
      </p>
      <p v-if="settingsMessage" class="note note--ok settings-note">
        {{ settingsMessage }}
      </p>
    </div>

    <div v-if="changesOpen" class="overlay" @click.self="closeChanges">
      <div v-focus-trap class="overlay__panel overlay__panel--sheet" role="dialog" aria-modal="true" aria-label="unsaved settings changes">
        <div class="overlay__head">
          <span class="overlay__title">{{ guard.leaving.value ? 'leave without saving?' : 'unsaved changes' }}</span>
          <span class="view__spacer" />
          <span class="faint" :title="globalSettingsPath">{{ changedCount }} field{{ changedCount === 1 ? '' : 's' }} → settings.json</span>
          <kbd class="kbd">esc</kbd>
          <button type="button" class="btn btn--xs btn--ghost" @click="closeChanges">
            close
          </button>
        </div>
        <div class="overlay__body">
          <div v-if="changes.length > 0" class="change-list">
            <div v-for="change in changes" :key="change.path" class="change-row">
              <code class="change-row__path">{{ change.path }}</code>
              <span class="change-row__from">{{ formatChangeValue(change.from) }}</span>
              <span class="change-row__arrow">→</span>
              <span class="change-row__to">{{ formatChangeValue(change.to) }}</span>
            </div>
          </div>
          <p v-else class="empty">
            nothing changed
          </p>
        </div>
        <div class="group">
          <div v-if="guard.leaving.value" class="actions">
            <span class="faint">these edits are not saved and will be lost</span>
            <span class="view__spacer" />
            <button type="button" class="btn btn--sm" @click="closeChanges">
              stay on this page
            </button>
            <button type="button" class="btn btn--sm btn--danger" @click="leaveWithoutSaving">
              discard and leave
            </button>
          </div>
          <div v-else class="actions">
            <button type="button" class="btn btn--sm" @click="closeChanges">
              close
            </button>
            <button type="button" class="btn btn--sm btn--primary" :disabled="saving || changes.length === 0" @click="saveFromDialog">
              save {{ changes.length }} change{{ changes.length === 1 ? '' : 's' }}
            </button>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>

<style scoped>
.settings-note {
  margin: 0.5rem 0.75rem;
}
</style>
