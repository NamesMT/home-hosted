<script setup lang="ts">
import type { SettingsPatch } from '@shared/contracts'
import type { FormSnapshots, GlobalFormBlock, GlobalSettingsForm } from '@/components/settings/settingsForm'
import type { SettingsView } from '@/lib/api'
import { errorMessage } from '@shared/error-message'
import { countLeaves, describeChanges } from '@shared/patch-diff'
import { computed, onMounted, reactive, ref, shallowReactive, watch } from 'vue'
import AuthenticationSection from '@/components/settings/AuthenticationSection.vue'
import BackupsSection from '@/components/settings/BackupsSection.vue'
import HostSection from '@/components/settings/HostSection.vue'
import InterfaceSection from '@/components/settings/InterfaceSection.vue'
import ListenerSection from '@/components/settings/ListenerSection.vue'
import Notice from '@/components/settings/Notice.vue'
import PathsSection from '@/components/settings/PathsSection.vue'
import {
  authBaseline,
  authChanged,
  backupsBaseline,
  backupsPatch,
  controlBaseline,
  controlPatch,
  createGlobalForm,
  followRebinding,
  globalBlockSnapshot,
  hostBaseline,
  hostPatch,
  isBlockEdited,
  listenerBaseline,
  listenerChanged,
  rememberControlPart,
  syncControlPart,
  tlsChanged,
} from '@/components/settings/settingsForm'
import SettingsSection from '@/components/settings/SettingsSection.vue'
import SettingsShell from '@/components/settings/SettingsShell.vue'
import TlsSection from '@/components/settings/TlsSection.vue'
import LanguageSelect from '@/components/ui/LanguageSelect.vue'
import PageHeader from '@/components/ui/PageHeader.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { useToasts } from '@/composables/useToasts'
import { t } from '@/i18n'
import * as api from '@/lib/api'

/** Panel-wide settings: they belong to the process, not to any workspace. */
const SECTIONS = computed(() => [
  { id: 'listener', title: t('views.globalSettings.sectionListener') },
  { id: 'authentication', title: t('views.globalSettings.sectionAuthentication') },
  { id: 'host', title: t('views.globalSettings.sectionHost') },
  { id: 'backups', title: t('views.globalSettings.sectionBackups') },
  { id: 'tls', title: t('views.globalSettings.sectionTls') },
  { id: 'language', title: t('language.label') },
  { id: 'interface', title: t('views.globalSettings.sectionInterface') },
  { id: 'paths', title: t('views.globalSettings.sectionPaths') },
])

const control = useControlPlane()
const toasts = useToasts()

const form = reactive<GlobalSettingsForm>(createGlobalForm())

const saving = ref(false)
const saveError = ref<string | null>(null)
const saveMessage = ref<string | null>(null)
const configLoadError = ref<string | null>(null)
/** `/api/settings`: the file-level blocks the live state frame only partly carries. */
const settingsConfig = ref<SettingsView | null>(null)

const controlView = computed(() => control.control.value)
const hostAlerts = computed(() => control.host.value?.alerts ?? [])
const hostConfig = computed(() => settingsConfig.value?.host ?? null)
const backupsPolicy = computed(() => settingsConfig.value?.backups ?? null)
const backupsState = computed(() => control.backups.value)
const uiStatus = computed(() => settingsConfig.value?.ui ?? null)
const panelVersion = computed(() => control.version.value)
const dataRoot = computed(() => control.dataRoot.value)
const projectDir = computed(() => control.projectDir.value)
const settingsPath = computed(() => control.settingsPath.value)

/**
 * What each block held when it was last filled. Reactive, because the patch is decided against it:
 * forgetting or replacing a snapshot must recompute what Save would send.
 */
const snapshots = shallowReactive<FormSnapshots>({})

/** Only fields this form changed since it was filled, and that differ from what the panel holds. */
const patch = computed<SettingsPatch>(() => {
  const out: SettingsPatch = {}
  const view = controlView.value
  if (view !== null) {
    const diff = controlPatch(view, form, snapshots.control)
    if (Object.keys(diff).length > 0)
      out.control = diff as SettingsPatch['control']
  }
  const host = hostConfig.value
  if (host !== null) {
    const diff = hostPatch(host, form.host, snapshots.host)
    if (Object.keys(diff).length > 0)
      out.host = diff as SettingsPatch['host']
  }
  const backups = backupsPolicy.value
  if (backups !== null) {
    const diff = backupsPatch(backups, form.backups, snapshots.backups)
    if (Object.keys(diff).length > 0)
      out.backups = diff as SettingsPatch['backups']
  }
  return out
})

const changedCount = computed(() => countLeaves(patch.value as Record<string, unknown>))

const currentSnapshot = computed<Record<string, unknown>>(() => {
  const view = controlView.value
  const host = hostConfig.value
  const backups = backupsPolicy.value
  return {
    // `controlBaseline` is the live shape the *patch* writes, which is what the changes list looks
    // each leaf up by path: the form's flat `tlsEnabled` had no `control.tls.enabled` counterpart, so
    // the HTTPS toggle read as "unset → true" instead of "false → true".
    control: view === null ? {} : controlBaseline(view),
    host: host ?? {},
    backups: backups === null
      ? {}
      : { enabled: backups.enabled, keep: backups.keep, includePaths: backups.includePaths, schedule: backups.schedule ?? {}, offsite: backups.offsite ?? {} },
  }
})

const changes = computed(() => describeChanges(patch.value as Record<string, unknown>, currentSnapshot.value))

const listenerDirty = computed(() => controlView.value !== null && listenerChanged(controlView.value, form))
const tlsDirty = computed(() => controlView.value !== null && tlsChanged(controlView.value, form))
const authDirty = computed(() => controlView.value !== null && authChanged(controlView.value, form))
/** Every declared server with its workspace: the account form's server grant names ids across them. */
const declaredServers = computed(() => control.workspaces.value.flatMap(workspace => workspace.servers.map(server => ({ workspaceId: workspace.id, id: server.id }))))
const hostDirty = computed(() => hostConfig.value !== null && Object.keys(hostPatch(hostConfig.value, form.host, snapshots.host)).length > 0)
const backupsDirty = computed(() => backupsPolicy.value !== null && Object.keys(backupsPatch(backupsPolicy.value, form.backups, snapshots.backups)).length > 0)

/** Fills each block from its own source, unless the user is editing that block. */
function syncFromLive(): void {
  const fill = (block: GlobalFormBlock, apply: () => void): void => {
    if (isBlockEdited(snapshots[block], globalBlockSnapshot(form, block)))
      return
    apply()
    snapshots[block] = globalBlockSnapshot(form, block)
  }

  const view = controlView.value
  if (view !== null) {
    // The three control groups are guarded separately, and `syncControlPart` is the fill *and* its
    // guard: one shared snapshot meant a Reset in any of them re-baselined the others, so a pending
    // edit elsewhere was discarded by the next frame — and filling a group with a baseline that
    // carried another group's field reverted the HTTPS toggle while it was being edited.
    for (const part of ['listener', 'auth', 'tls'] as const)
      syncControlPart(form, snapshots, view, part)
  }
  const host = hostConfig.value
  if (host !== null)
    fill('host', () => Object.assign(form.host, hostBaseline(host)))
  const backups = backupsPolicy.value
  if (backups !== null)
    fill('backups', () => Object.assign(form.backups, backupsBaseline(backups)))
}

function forgetSnapshots(): void {
  for (const key of Object.keys(snapshots))
    delete snapshots[key as GlobalFormBlock]
}

function remember(block: GlobalFormBlock): void {
  snapshots[block] = globalBlockSnapshot(form, block)
}

watch([controlView, settingsConfig], () => {
  syncFromLive()
}, { immediate: true })

async function loadConfig(): Promise<void> {
  configLoadError.value = null
  try {
    settingsConfig.value = await api.fetchSettings()
  }
  catch (caught) {
    configLoadError.value = errorMessage(caught)
  }
}

onMounted(() => {
  void loadConfig()
})

async function save(): Promise<void> {
  const pending = patch.value
  if (Object.keys(pending).length === 0 || saving.value)
    return

  saving.value = true
  saveError.value = null
  saveMessage.value = null
  try {
    const outcome = await control.saveGlobalSettings(pending)
    if (!outcome.ok) {
      saveError.value = outcome.error
      return
    }
    const result = outcome.value
    saveMessage.value = t('views.globalSettings.saved')
    toasts.success(t('views.globalSettings.savedToast'))
    await loadConfig()
    // What was saved is what live state holds now, so every block may follow it again.
    forgetSnapshots()
    syncFromLive()

    const failure = await followRebinding(result)
    if (failure !== null) {
      saveMessage.value = null
      saveError.value = failure
    }
    else if (result.rebinding) {
      saveMessage.value = t('views.globalSettings.savedRebinding')
    }
  }
  finally {
    saving.value = false
  }
}

function discard(): void {
  saveError.value = null
  saveMessage.value = null
  forgetSnapshots()
  syncFromLive()
}

function resetHost(): void {
  if (hostConfig.value !== null)
    Object.assign(form.host, hostBaseline(hostConfig.value))
  remember('host')
}

function resetBackups(): void {
  if (backupsPolicy.value !== null)
    Object.assign(form.backups, backupsBaseline(backupsPolicy.value))
  remember('backups')
}

function resetListener(): void {
  if (controlView.value !== null) {
    const baseline = listenerBaseline(controlView.value)
    form.control.label = baseline.label
    form.control.port = baseline.port
    form.control.host = baseline.host
    form.control.openBrowser = baseline.openBrowser
    form.control.updateCheck = baseline.updateCheck
    form.control.allowedHosts = baseline.allowedHosts
  }
  rememberControlPart(form, snapshots, 'listener')
}

function resetAuth(): void {
  if (controlView.value !== null)
    Object.assign(form.auth, authBaseline(controlView.value.auth))
  rememberControlPart(form, snapshots, 'auth')
}

function resetTls(): void {
  if (controlView.value !== null)
    form.control.tlsEnabled = controlView.value.tls.enabled
  rememberControlPart(form, snapshots, 'tls')
}
</script>

<template>
  <SettingsShell
    :sections="SECTIONS"
    :nav-label="t('views.globalSettings.navLabel')"
    :changes-description="t('views.globalSettings.changesDescription')"
    :changed-count="changedCount"
    :changes="changes"
    :save-error="saveError"
    :save-message="saveMessage"
    :saving="saving"
    @save="save"
    @discard="discard"
  >
    <template #header>
      <PageHeader :title="t('views.globalSettings.title')" :description="t('views.globalSettings.description')" />

      <Notice v-if="configLoadError" tone="warn" :title="t('views.globalSettings.loadErrorTitle')" class="mb-4">
        {{ configLoadError }}
      </Notice>
    </template>

    <SettingsSection id="listener" :title="t('views.globalSettings.sectionListener')" :description="t('views.globalSettings.listenerDescription')">
      <ListenerSection
        v-model:control="form.control"
        :view="controlView"
        :dirty="listenerDirty"
        @reset="resetListener"
      />
    </SettingsSection>

    <SettingsSection id="authentication" :title="t('views.globalSettings.sectionAuthentication')" :description="t('views.globalSettings.authenticationDescription')">
      <AuthenticationSection
        v-model:auth="form.auth"
        :view="controlView"
        :dirty="authDirty"
        :workspaces="control.workspaces.value"
        :servers="declaredServers"
        @reset="resetAuth"
      />
    </SettingsSection>

    <SettingsSection id="host" :title="t('views.globalSettings.sectionHost')" :description="t('views.globalSettings.hostDescription')">
      <HostSection
        v-model:host="form.host"
        :config="hostConfig"
        :alerts="hostAlerts"
        :dirty="hostDirty"
        @reset="resetHost"
      />
    </SettingsSection>

    <SettingsSection id="backups" :title="t('views.globalSettings.sectionBackups')" :description="t('views.globalSettings.backupsDescription')">
      <BackupsSection
        v-model:form="form.backups"
        :state="backupsState"
        :policy="backupsPolicy"
        :config-path="settingsPath"
        :workspaces="control.workspaces.value"
        :dirty="backupsDirty"
        @reset="resetBackups"
      />
    </SettingsSection>

    <SettingsSection id="tls" :title="t('views.globalSettings.sectionTls')" :description="t('views.globalSettings.tlsDescription')">
      <TlsSection
        v-model:tls-enabled="form.control.tlsEnabled"
        :view="controlView"
        :dirty="tlsDirty"
        @reset="resetTls"
      />
    </SettingsSection>

    <SettingsSection id="language" :title="t('language.label')" :description="t('views.globalSettings.languageDescription')">
      <LanguageSelect :wide="true" />
      <p class="text-2xs leading-4 text-faint sm:col-span-2">
        {{ t('views.globalSettings.languageNote') }}
      </p>
    </SettingsSection>

    <SettingsSection id="interface" :title="t('views.globalSettings.sectionInterface')" :description="t('views.globalSettings.interfaceDescription')">
      <InterfaceSection
        v-model:label="form.control.label"
        v-model:update-check="form.control.updateCheck"
        :update-supported="controlView?.updateCheck !== undefined"
        :update="control.update.value"
        :ui="uiStatus"
        :panel-version="panelVersion"
        :label-dirty="listenerDirty"
        @changed="loadConfig"
        @reset-label="resetListener"
      />
    </SettingsSection>

    <SettingsSection id="paths" :title="t('views.globalSettings.sectionPaths')" :description="t('views.globalSettings.pathsDescription')">
      <PathsSection
        :data-root="dataRoot"
        :settings-path="settingsPath"
        :project-dir="projectDir"
        :panel-url="controlView?.url ?? null"
        :workspaces="control.workspaces.value"
      />
    </SettingsSection>
  </SettingsShell>
</template>
