<script setup lang="ts">
import type { DdnsConfig, LogsConfig, ServerDefaults } from '@shared/contracts'
import type { DraftConfig } from '@shared/ddns-form'
import type { Patch } from '@shared/patch-diff'
import type { DestinationDraft, PolicyDraft } from '@/lib/workspaceSettingsPatch'
import { ddnsConfigPatch, toDdnsConfig } from '@shared/ddns-form'
import { errorMessage } from '@shared/error-message'
import { countLeaves, describeChanges, replacedListConflicts } from '@shared/patch-diff'
import { quietHoursForm } from '@shared/quiet-hours-form'
import { msToSeconds, secondsToMs } from '@shared/ui-format'
import { useFormBlocks } from '@ui-shared/useFormBlocks'
import { useUnsavedGuard } from '@ui-shared/useUnsavedGuard'
import { computed, onMounted, reactive, ref, watch } from 'vue'
import BindField from '@/components/BindField.vue'
import ConfigHistorySection from '@/components/ConfigHistorySection.vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import DdnsPanel from '@/components/DdnsPanel.vue'
import LifecycleFields from '@/components/LifecycleFields.vue'
import ToggleSwitch from '@/components/ToggleSwitch.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { vFocusTrap } from '@/composables/useFocusTrap'
import { useReviewSheet } from '@/composables/useReviewSheet'
import { changesOpen, flash } from '@/composables/useUi'
import { useWorkspaces } from '@/composables/useWorkspaces'
import * as api from '@/lib/api'
import { formatChangeValue } from '@/lib/format'
import { secondsOf } from '@/lib/forms'
import {
  buildWorkspacePatch,
  cloneHealth,
  destinationConfig,
  filledDestinations,
  policyConfig,
  repairWorkspaceForm,
} from '@/lib/workspaceSettingsPatch'

/**
 * The selected workspace's own groups: server defaults, log retention,
 * notifications and dynamic DNS. Listener, auth, TLS, host vitals and backups
 * are panel-wide and live on the global settings page.
 */
const control = useControlPlane()
const workspace = useWorkspaces()

const activeId = computed(() => workspace.activeId.value)
const selected = computed(() => workspace.selected.value)
const defaultsView = computed<ServerDefaults | null>(() => workspace.defaults.value)

const settingsMessage = ref<string | null>(null)
const settingsError = ref<string | null>(null)
const saving = ref(false)
/** What the DDNS panel would change, and the block it started from. */
const ddnsPatch = ref<DdnsConfig | null>(null)
const ddnsBaseline = ref<DraftConfig | null>(null)
const ddnsSection = ref<{ reload: () => Promise<void> } | null>(null)

/** The other blocks follow the live state. This one reads its own copy, so an edit in progress is kept. */
async function afterUndo(): Promise<void> {
  await control.refresh()
  if (ddnsPatch.value === null)
    await ddnsSection.value?.reload()
}

const form = reactive({
  logs: {
    persist: true,
    maxBytes: 2000000,
    keep: 3,
  },
  notifications: {
    /** The general block: what a destination inherits unless it opts out. */
    policy: {
      onCrash: true,
      onUnhealthy: true,
      onForcedRestart: true,
      onRecovered: false,
      onHost: true,
      onDdns: true,
      onBackup: true,
      onCertificate: true,
      onAccess: true,
      cooldownMs: 120000,
    } as PolicyDraft,
    quiet: quietHoursForm(),
    /** One list, whatever the kind, because a panel alerts more than one place. */
    destinations: [] as DestinationDraft[],
  },
  defaults: {
    enabled: true,
    autostart: false,
    bind: 'local' as ServerDefaults['bind'],
    onPortConflict: 'block' as ServerDefaults['onPortConflict'],
    logBufferLines: 500,
    restart: { enabled: true, maxRetries: 3, baseDelayMs: 1000, factor: 2, maxDelayMs: 30000, resetAfterMs: 60000 },
    health: {
      enabled: true,
      mode: 'port' as 'port' | 'http',
      http: { scheme: 'http' as 'http' | 'https', allowInvalidCert: false, path: '/', method: 'GET' as 'GET' | 'HEAD', expectStatus: undefined as number | null | undefined, expectStatusBelow: 400, expectBody: '' },
      intervalMs: 5000,
      timeoutMs: 1500,
      unhealthyThreshold: 3,
      forceRestartAfterMs: 0,
      startTimeoutMs: 20000,
    },
    stop: { signal: 'SIGTERM' as ServerDefaults['stop']['signal'], killGroup: true, graceMs: 5000, killPortHolders: false },
  },
})

/**
 * One webhook draft as the route's `target`, with the view's nullable columns resolved: the route
 * validates its body strictly, and a null refuses the whole request.
 */
function webhookTargetOf(entry: DestinationDraft): api.WebhookTestTarget {
  return {
    url: entry.url ?? '',
    method: entry.method ?? 'POST',
    format: entry.format ?? 'json',
    headers: entry.headers ?? '',
    enabled: entry.enabled,
    cooldownMs: entry.cooldownMs,
    onCrash: entry.onCrash,
    onUnhealthy: entry.onUnhealthy,
    onForcedRestart: entry.onForcedRestart,
    onRecovered: entry.onRecovered,
    onHost: entry.onHost,
    // `onDdns` is optional on the view (a panel from before DDNS sends no flag) and absent means on,
    // which is the same reading `policyConfig` applies when it fills the form.
    onDdns: entry.onDdns !== false,
  }
}

/** The per-event toggles, as one list the template renders for every target. */
const POLICY_TOGGLES = [
  { key: 'onCrash', label: 'crashed' },
  { key: 'onUnhealthy', label: 'unhealthy' },
  { key: 'onForcedRestart', label: 'force restarted' },
  { key: 'onRecovered', label: 'recovered' },
  { key: 'onHost', label: 'host vitals' },
  { key: 'onDdns', label: 'dynamic DNS' },
  { key: 'onBackup', label: 'scheduled backups' },
  { key: 'onCertificate', label: 'expiring certificates' },
  { key: 'onAccess', label: 'access changes' },
] as const

/** A row's own message (test result, token saved), by destination id. */
const hookResults = ref<Record<string, string>>({})
const hookError = ref<string | null>(null)

/**
 * The throttle, edited in seconds and stored in milliseconds. `0` is the "off" sentinel; a cleared
 * box reports `''`, whose `Number()` is also `0`, so it keeps the value that was there instead of
 * silently disabling the throttle.
 */
function setCooldown(target: { cooldownMs: number }, event: Event): void {
  const seconds = secondsOf(event)
  if (Number.isNaN(seconds))
    return
  target.cooldownMs = secondsToMs(seconds)
}

function uniqueId(kind: DestinationDraft['kind']): string {
  const existing = new Set(form.notifications.destinations.map(entry => entry.id))
  if (!existing.has(kind))
    return kind
  let suffix = 2
  while (existing.has(`${kind}-${suffix}`))
    suffix += 1
  return `${kind}-${suffix}`
}

function addDestination(kind: DestinationDraft['kind']): void {
  form.notifications.destinations = [...form.notifications.destinations, {
    id: uniqueId(kind),
    kind,
    enabled: true,
    // A destination created here opts into inheritance.
    useOwnSettings: false,
    chatId: '',
    tokenSet: false,
    url: '',
    method: 'POST',
    format: 'json',
    headers: '',
    policy: undefined as never,
    ...form.notifications.policy,
  } as DestinationDraft]
}

function removeDestination(id: string): void {
  form.notifications.destinations = form.notifications.destinations.filter(entry => entry.id !== id)
}

/** Tests the destination as the form holds it, so an unsaved URL and headers are what is tried. */
async function testDestination(entry: DestinationDraft): Promise<void> {
  hookError.value = null
  try {
    if (entry.kind === 'telegram')
      await api.sendTelegramTest(entry.id, { chatId: entry.chatId || undefined }, activeId.value)
    else
      // `destinationConfig` resolves the view's nullable fields, so the test sends exactly what a
      // save would store.
      await api.testWebhook(activeId.value, { target: webhookTargetOf(entry), id: entry.id })
    hookResults.value[entry.id] = 'test sent'
  }
  catch (caught) {
    hookResults.value[entry.id] = ''
    hookError.value = errorMessage(caught)
  }
}

type FormBlock = 'defaults' | 'logs' | 'notifications'

function fillDefaults(): boolean {
  const defaults = defaultsView.value
  if (!defaults)
    return false
  Object.assign(form.defaults, {
    enabled: defaults.enabled,
    autostart: defaults.autostart,
    bind: defaults.bind,
    onPortConflict: defaults.onPortConflict,
    logBufferLines: defaults.logBufferLines,
  })
  Object.assign(form.defaults.restart, defaults.restart)
  Object.assign(form.defaults.health, cloneHealth(defaults.health))
  Object.assign(form.defaults.stop, defaults.stop)
  return true
}

function fillLogs(): boolean {
  const logs: LogsConfig | undefined = selected.value?.logs
  if (!logs)
    return false
  Object.assign(form.logs, logs)
  return true
}

function fillNotifications(): boolean {
  const configured = selected.value?.notifications
  if (!configured?.defaults)
    return false
  Object.assign(form.notifications.policy, policyConfig(configured.defaults))
  Object.assign(form.notifications.quiet, quietHoursForm(configured.quietHours))
  form.notifications.destinations = (configured.destinations ?? []).map(destinationConfig)
  return true
}

function blockSnapshot(block: FormBlock): unknown {
  switch (block) {
    case 'defaults': return {
      ...form.defaults,
      restart: { ...form.defaults.restart },
      health: cloneHealth(form.defaults.health),
      stop: { ...form.defaults.stop },
    }
    case 'logs': return { ...form.logs }
    // The block owns the general policy **and** the destination list: with only one, a state frame
    // re-fills the other over an edit.
    case 'notifications': return {
      policy: { ...form.notifications.policy },
      quiet: { ...form.notifications.quiet },
      destinations: form.notifications.destinations.map(entry => ({ ...entry })),
    }
  }
}

const { snapshots, forget: forgetSnapshots, refill, syncFromLive } = useFormBlocks<FormBlock>({
  defaults: fillDefaults,
  logs: fillLogs,
  notifications: fillNotifications,
}, blockSnapshot)

onMounted(() => refill())

watch([defaultsView, selected], () => {
  syncFromLive()
}, { immediate: true })

// Switching workspace swaps every source under the form, so nothing may look edited.
watch(activeId, () => {
  forgetSnapshots()
  refill()
})

const pendingPatch = computed(() => {
  const defaults = defaultsView.value
  const live = selected.value
  if (!defaults || activeId.value.length === 0)
    return null
  if (live !== null)
    repairWorkspaceForm(form, defaults, live)
  return buildWorkspacePatch({ form, defaults, live, snapshots })
})

/**
 * The DDNS block is **replaced** by its route, so only the fields that moved are news for the count
 * and the list.
 */
const ddnsChanges = computed(() => (ddnsPatch.value === null || ddnsBaseline.value === null
  ? null
  : ddnsConfigPatch(ddnsBaseline.value, ddnsPatch.value)))

const changedCount = computed(() => (pendingPatch.value === null ? 0 : countLeaves(pendingPatch.value as Patch)) + (ddnsChanges.value === null ? 0 : countLeaves(ddnsChanges.value as Patch)))

/** What every patched field is compared against, keyed the way the patch is. */
const currentSnapshot = computed<Patch>(() => {
  const configured = selected.value
  return {
    defaults: defaultsView.value ?? {},
    logs: configured?.logs ?? {},
    notifications: configured === null
      ? {}
      : { defaults: configured.notifications.defaults ?? {}, quietHours: configured.notifications.quietHours, destinations: (configured.notifications.destinations ?? []).map(destinationConfig) },
    // Wire shape, so a row key never shows up as a change of its own.
    ddns: ddnsBaseline.value === null ? {} : toDdnsConfig(ddnsBaseline.value),
  }
})

const changes = computed(() => {
  const pending = { ...(pendingPatch.value ?? {}), ...(ddnsChanges.value === null ? {} : { ddns: ddnsChanges.value }) }
  return Object.keys(pending).length === 0 ? [] : describeChanges(pending as Patch, currentSnapshot.value)
})

/** Leaving with edits pending asks first, in the same review sheet the header opens. */
const guard = useUnsavedGuard(() => changedCount.value > 0)

const { openChanges, closeChanges, saveFromDialog } = useReviewSheet(guard, saveSettings)

/** Another workspace's page re-fills the form on its own (`activeId`); a new page starts clean. */
function leaveWithoutSaving(): void {
  changesOpen.value = false
  guard.leave()
}

async function saveSettings(): Promise<void> {
  // A replaced list cannot carry both sides of a same-entry edit, so refuse rather than silently
  // lose one.
  const clashes = replacedListConflicts({
    filled: filledDestinations(snapshots.notifications),
    draft: form.notifications.destinations,
    live: (selected.value?.notifications.destinations ?? []).map(destinationConfig),
    key: entry => entry.id,
  })
  if (clashes.length > 0) {
    settingsMessage.value = null
    settingsError.value = `someone else changed ${clashes.join(', ')} — reload and reapply`
    return
  }

  saving.value = true
  settingsError.value = null
  settingsMessage.value = null

  try {
    const defaults = defaultsView.value
    if (!defaults || activeId.value.length === 0) {
      settingsError.value = 'the settings are still loading'
      return
    }

    if (selected.value !== null)
      repairWorkspaceForm(form, defaults, selected.value)
    const patch = buildWorkspacePatch({ form, defaults, live: selected.value, snapshots })
    if (Object.keys(patch).length === 0 && ddnsPatch.value === null) {
      // The inline note sits at the end of a long scrolling body, so flash the outcome as well.
      flash('nothing changed')
      settingsMessage.value = 'nothing changed'
      return
    }

    if (Object.keys(patch).length > 0) {
      const outcome = await workspace.saveSettings(patch)
      if (!outcome.ok) {
        settingsError.value = outcome.error
        return
      }
    }

    // DDNS has its own route (`PUT /api/ddns`); the panel owns its draft.
    if (ddnsPatch.value !== null)
      await api.saveDdns(ddnsPatch.value, activeId.value)

    // What was saved is what live state holds now, so every block may follow it again.
    forgetSnapshots()
    refill()
    await ddnsSection.value?.reload()
    settingsMessage.value = 'saved'
    flash('workspace settings saved')
  }
  catch (caught) {
    settingsError.value = errorMessage(caught)
    flash(errorMessage(caught), 'error')
  }
  finally {
    saving.value = false
  }
}

/**
 * The Telegram destination the token controls act on: the first one. Each destination's token is
 * saved under its own id, so this pick is a convenience, never a limit.
 */
const tokenTarget = computed<DestinationDraft | null>(() =>
  form.notifications.destinations.find(entry => entry.kind === 'telegram') ?? null)

const tokenInput = ref('')
const tokenMessage = ref<string | null>(null)
const tokenError = ref<string | null>(null)
const detectedChats = ref<Array<{ id: number | string, title: string }>>([])
const notifyBusy = ref(false)

async function saveToken(): Promise<void> {
  tokenError.value = null
  tokenMessage.value = null
  try {
    if (tokenTarget.value === null)
      return
    const result = await api.saveTelegramToken(tokenTarget.value.id, tokenInput.value.trim(), activeId.value)
    tokenInput.value = ''
    tokenMessage.value = `token saved${result.username ? ` (bot @${result.username})` : ''}`
    await control.refresh()
  }
  catch (caught) {
    tokenError.value = errorMessage(caught)
  }
}

async function removeToken(): Promise<void> {
  tokenError.value = null
  tokenMessage.value = null
  try {
    if (tokenTarget.value === null)
      return
    await api.clearTelegramToken(tokenTarget.value.id, activeId.value)
    tokenMessage.value = 'token removed'
    await control.refresh()
  }
  catch (caught) {
    tokenError.value = errorMessage(caught)
  }
}

async function detectChats(): Promise<void> {
  notifyBusy.value = true
  tokenError.value = null
  try {
    if (tokenTarget.value === null)
      return
    const override = tokenInput.value.trim()
    const result = await api.detectTelegramChats(tokenTarget.value.id, override.length > 0 ? { botToken: override } : {}, activeId.value)
    detectedChats.value = result.chats
    if (result.chats.length === 0)
      tokenError.value = 'no chats found — send /start to the bot first, then detect again'
  }
  catch (caught) {
    tokenError.value = errorMessage(caught)
  }
  finally {
    notifyBusy.value = false
  }
}

async function sendTest(): Promise<void> {
  notifyBusy.value = true
  tokenError.value = null
  tokenMessage.value = null
  try {
    if (tokenTarget.value === null)
      return
    const result = await api.sendTelegramTest(tokenTarget.value.id, {
      chatId: (tokenTarget.value.chatId ?? '').length > 0 ? tokenTarget.value.chatId ?? undefined : undefined,
    }, activeId.value)
    if (result.ok)
      tokenMessage.value = 'test message sent'
    else tokenError.value = result.error ?? 'the test message failed'
    await control.refresh()
  }
  catch (caught) {
    tokenError.value = errorMessage(caught)
  }
  finally {
    notifyBusy.value = false
  }
}
</script>

<template>
  <div class="view">
    <header class="view__head">
      <h1 class="view__title">
        workspace settings
      </h1>
      <span class="view__count">{{ selected?.label ?? '—' }} · <span class="mono">{{ activeId || '—' }}</span></span>
      <span v-if="workspace.configError.value" class="chip chip--danger">config problem</span>
      <span v-if="selected?.configWarnings?.length" class="chip chip--warn">{{ selected.configWarnings.length }} warning{{ selected.configWarnings.length === 1 ? '' : 's' }}</span>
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
      <p v-if="workspace.configError.value" class="banner banner--warn">
        <strong>config problem</strong>
        <span>{{ workspace.configError.value }}</span>
        <code>{{ workspace.configPath.value }}</code>
        <span class="faint">running the last good config; fixing the file reloads it</span>
      </p>

      <section class="pane">
        <div class="pane__head">
          <span class="pane__title">server defaults</span>
          <span class="view__spacer" />
          <span class="faint">a server that sets its own value wins</span>
        </div>
        <div class="pane__body">
          <div class="group">
            <div class="grid">
              <ToggleSwitch v-model="form.defaults.enabled" label="enabled" />
              <ToggleSwitch v-model="form.defaults.autostart">
                autostart with <code>up</code>
              </ToggleSwitch>
              <BindField v-model="form.defaults.bind" :seed="control.control.value?.lanAddress ?? ''" />
              <label class="field">
                <span class="field__label">on port conflict</span>
                <select v-model="form.defaults.onPortConflict">
                  <option value="block">block</option>
                  <option value="warn">warn</option>
                  <option value="follow">follow</option>
                  <option value="reclaim">reclaim</option>
                  <option value="kill">kill</option>
                </select>
              </label>
              <label class="field">
                <span class="field__label">log buffer lines</span>
                <input v-model.number="form.defaults.logBufferLines" inputmode="numeric">
              </label>
            </div>
          </div>

          <LifecycleFields
            v-model:restart="form.defaults.restart"
            v-model:health="form.defaults.health"
            v-model:stop="form.defaults.stop"
          />
        </div>
      </section>

      <section class="pane">
        <div class="pane__head">
          <span class="pane__title">logs</span>
          <span class="view__spacer" />
          <RouterLink class="mono faint" :to="`/w/${activeId}/logs`">
            open logs
          </RouterLink>
        </div>
        <div class="pane__body">
          <div class="group">
            <div class="grid">
              <ToggleSwitch v-model="form.logs.persist" label="keep logs on disk" />
              <label class="field">
                <span class="field__label">rotate at (bytes)</span>
                <input v-model.number="form.logs.maxBytes" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">keep rotated files</span>
                <input v-model.number="form.logs.keep" inputmode="numeric">
              </label>
              <label class="field">
                <span class="field__label">directory</span>
                <input :value="workspace.logsDir.value ?? '—'" disabled>
              </label>
            </div>
            <p class="note">
              The live view always comes from memory; persisted files feed the
              <RouterLink :to="`/w/${activeId}/logs`">
                Logs
              </RouterLink> page and survive a restart.
            </p>
          </div>
        </div>
      </section>

      <section id="notifications" class="pane">
        <div class="pane__head">
          <span class="pane__title">notifications</span>
          <span class="view__spacer" />
          <span class="faint">{{ form.notifications.destinations.length }} destination{{ form.notifications.destinations.length === 1 ? '' : 's' }}</span>
        </div>
        <div class="pane__body">
          <!-- The general block: a destination that does not carry its own settings follows this. -->
          <div class="group">
            <div class="group__title">
              general
            </div>
            <p class="note">
              What every destination follows unless it sets its own.
            </p>
            <div class="grid">
              <ToggleSwitch v-for="toggle in POLICY_TOGGLES" :key="toggle.key" v-model="form.notifications.policy[toggle.key]">
                {{ toggle.label }}
              </ToggleSwitch>
              <label class="field">
                <!-- Seconds, stored as ms. A cleared box keeps the live value. -->
                <span class="field__label">cooldown (s)</span>
                <input :value="msToSeconds(form.notifications.policy.cooldownMs)" inputmode="numeric" @input="setCooldown(form.notifications.policy, $event)">
                <span class="field__hint">per destination, server and reason</span>
              </label>
            </div>
          </div>

          <div class="group">
            <div class="group__title">
              quiet hours
            </div>
            <p class="note">
              Alerts wait and arrive as one message when the hours end. A server that gave up restarting, and a change of
              who can reach the panel, are still sent at once.
            </p>
            <div class="grid">
              <ToggleSwitch v-model="form.notifications.quiet.enabled">
                quiet hours
              </ToggleSwitch>
              <template v-if="form.notifications.quiet.enabled">
                <label class="field">
                  <span class="field__label">from</span>
                  <input v-model="form.notifications.quiet.from" type="time" required>
                </label>
                <label class="field">
                  <span class="field__label">to</span>
                  <input v-model="form.notifications.quiet.to" type="time" required>
                  <span class="field__hint">the clock of the panel's machine; past midnight is fine</span>
                </label>
              </template>
            </div>
            <p v-if="selected?.notifications.held" class="note">
              {{ selected.notifications.held }} waiting
            </p>
          </div>

          <div class="group">
            <div class="group__title">
              destinations
            </div>
            <p class="note">
              Where events go. A Telegram chat or a webhook — the same list, because both are just
              somewhere an alert lands. A bot token is a secret, stored per destination.
            </p>

            <div v-for="entry in form.notifications.destinations" :key="entry.id" class="hook">
              <div class="grid">
                <ToggleSwitch v-model="entry.enabled">
                  {{ entry.kind }} · {{ entry.id }}
                </ToggleSwitch>

                <template v-if="entry.kind === 'telegram'">
                  <label class="field">
                    <span class="field__label">chat id</span>
                    <input v-model="entry.chatId" placeholder="123456789 or @channel">
                  </label>
                </template>
                <template v-else>
                  <label class="field grid__full">
                    <span class="field__label">url</span>
                    <input v-model="entry.url" placeholder="https://ntfy.sh/my-topic">
                  </label>
                  <label class="field">
                    <span class="field__label">method</span>
                    <select v-model="entry.method">
                      <option value="POST">POST</option>
                      <option value="PUT">PUT</option>
                    </select>
                  </label>
                  <label class="field">
                    <span class="field__label">body</span>
                    <select v-model="entry.format">
                      <option value="json">JSON</option>
                      <option value="text">plain text</option>
                    </select>
                  </label>
                  <label class="field grid__full">
                    <span class="field__label">headers (Name: value per line)</span>
                    <textarea v-model="entry.headers" rows="2" placeholder="Authorization: Bearer …" />
                  </label>
                </template>

                <ToggleSwitch v-model="entry.useOwnSettings" class="grid__full" label="own settings" hint="off follows the general block above" />
                <template v-if="entry.useOwnSettings">
                  <ToggleSwitch v-for="toggle in POLICY_TOGGLES" :key="toggle.key" :model-value="entry[toggle.key] === true" @update:model-value="entry[toggle.key] = $event">
                    {{ toggle.label }}
                  </ToggleSwitch>
                  <label class="field">
                    <span class="field__label">cooldown (s)</span>
                    <input :value="msToSeconds(entry.cooldownMs)" inputmode="numeric" @input="setCooldown(entry, $event)">
                  </label>
                </template>
              </div>

              <div class="hook__actions">
                <button class="btn btn--ghost" type="button" @click="testDestination(entry)">
                  send a test
                </button>
                <span v-if="hookResults[entry.id]" class="faint">{{ hookResults[entry.id] }}</span>
                <span class="view__spacer" />
                <!-- One click away and destructive, so it confirms in a popover. -->
                <ConfirmButton
                  label="remove"
                  tone="danger"
                  :title="`Remove ${entry.id}?`"
                  :hint="entry.kind === 'telegram' ? 'Its alerts stop, and any stored bot token for it is removed.' : 'Its alerts stop being sent.'"
                  @confirm="removeDestination(entry.id)"
                />
              </div>
            </div>

            <div class="row">
              <button class="btn btn--ghost" type="button" @click="addDestination('telegram')">
                add telegram
              </button>
              <button class="btn btn--ghost" type="button" @click="addDestination('webhook')">
                add webhook
              </button>
            </div>

            <!-- The token belongs to one Telegram destination; this box edits the first one. -->
            <template v-if="tokenTarget !== null">
              <div class="grid">
                <label class="field grid__full">
                  <span class="field__label">bot token — {{ tokenTarget.id }}</span>
                  <input v-model="tokenInput" :placeholder="tokenTarget.tokenSet ? '•••••• (saved) — type to replace' : '123456:ABC-DEF...'">
                </label>
              </div>
              <div class="row">
                <button class="btn btn--ghost" type="button" :disabled="tokenInput.trim().length === 0" @click="saveToken">
                  save token
                </button>
                <button class="btn btn--ghost" type="button" @click="detectChats">
                  detect chats
                </button>
                <button class="btn btn--ghost" type="button" @click="sendTest">
                  send test
                </button>
                <ConfirmButton
                  v-if="tokenTarget.tokenSet"
                  label="remove token"
                  tone="danger"
                  title="Remove the bot token?"
                  hint="This destination stops sending until a token is saved again."
                  @confirm="removeToken"
                />
              </div>
              <p v-if="detectedChats.length > 0" class="note">
                <button
                  v-for="chat in detectedChats"
                  :key="String(chat.id)"
                  class="btn btn--ghost"
                  type="button"
                  @click="tokenTarget.chatId = String(chat.id)"
                >
                  {{ chat.title }}
                </button>
              </p>
              <p v-if="tokenMessage" class="note note--ok">
                {{ tokenMessage }}
              </p>
              <p v-if="tokenError" class="note note--error">
                {{ tokenError }}
              </p>
            </template>

            <p v-if="hookError" class="note note--error">
              {{ hookError }}
            </p>
          </div>
        </div>
      </section>

      <section id="ddns" class="pane">
        <div class="pane__head">
          <span class="pane__title">dynamic dns</span>
          <span class="view__spacer" />
          <span class="faint">provider tokens stay in the secrets file</span>
        </div>
        <div class="pane__body">
          <DdnsPanel
            ref="ddnsSection"
            :key="activeId"
            v-model:patch="ddnsPatch"
            v-model:baseline="ddnsBaseline"
          />
        </div>
      </section>

      <section id="history" class="pane">
        <div class="pane__head">
          <span class="pane__title">config history</span>
          <span class="view__spacer" />
          <span class="faint">servers, jobs and settings</span>
        </div>
        <div class="pane__body">
          <ConfigHistorySection v-if="activeId.length > 0" :workspace-id="activeId" :saving="saving" :undone="afterUndo" />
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
          <span class="faint">{{ changedCount }} field{{ changedCount === 1 ? '' : 's' }} → workspace settings</span>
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
