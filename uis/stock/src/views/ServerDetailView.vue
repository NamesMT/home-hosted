<script setup lang="ts">
import type { ServerView } from '@shared/contracts'
import { Code2, ExternalLink, MoreHorizontal, Pencil, Play, Power, RotateCw, Square, Trash2 } from '@lucide/vue'
import { cpuCapacity } from '@shared/cpu-scale'
import { crashExcerpt } from '@shared/crash-cause'
import { existingLogFile } from '@shared/log-download'
import { portReading } from '@shared/port-reading'
import { liveProcessParts, liveReadings } from '@shared/server-readings'
import { browserServerUrl, pageHostname } from '@shared/server-url'
import { DropdownMenuContent, DropdownMenuItem, DropdownMenuPortal, DropdownMenuRoot, DropdownMenuSeparator, DropdownMenuTrigger } from 'reka-ui'
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { onBeforeRouteLeave, useRoute } from 'vue-router'
import LogViewer from '@/components/log/LogViewer.vue'
import ActivityFeed from '@/components/server/ActivityFeed.vue'
import KillPortButton from '@/components/server/KillPortButton.vue'
import ServerConfigEditor from '@/components/server/ServerConfigEditor.vue'
import MetricSpark from '@/components/telemetry/MetricSpark.vue'
import AppButton from '@/components/ui/AppButton.vue'
import CopyButton from '@/components/ui/CopyButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import Modal from '@/components/ui/Modal.vue'
import PageHeader from '@/components/ui/PageHeader.vue'
import Panel from '@/components/ui/Panel.vue'
import SegmentedControl from '@/components/ui/SegmentedControl.vue'
import StatusPill from '@/components/ui/StatusPill.vue'
import Tip from '@/components/ui/Tip.vue'
import TransText from '@/components/ui/TransText.vue'
import { useControlPlane, useServerLogs } from '@/composables/useControlPlane'
import { useWorkspaces } from '@/composables/useWorkspaces'
import { t, tc } from '@/i18n'
import * as api from '@/lib/api'
import {
  formatAgo,
  formatBytesShort,
  formatCpuPercent,
  formatDuration,
  formatRatio,
  relativeFrom,
} from '@/lib/format'
import { healthLabel, statusLabel } from '@/lib/status'
import { workspacePath } from '@/router'

const route = useRoute()
const control = useControlPlane()
const workspace = useWorkspaces()

const serverId = computed(() => String(route.params.id ?? ''))

/** Ids repeat across workspaces, so a deep link into another scope follows it. */
watch([serverId, () => control.appState.value], () => {
  const id = serverId.value
  if (id.length === 0 || workspace.serverById(id) !== undefined)
    return
  const owners = control.workspaces.value.filter(entry => entry.servers.some(server => server.id === id))
  if (owners.length === 1)
    workspace.select(owners[0]!.id)
}, { immediate: true })

const server = computed<ServerView | undefined>(() => workspace.serverById(serverId.value))
const config = computed(() => server.value?.config)
const label = computed(() => {
  const value = config.value
  return value?.label && value.label.length > 0 ? value.label : serverId.value
})

const section = ref('output')
const editing = ref(false)
const showRaw = ref(false)
const confirmRemove = ref(false)
const busy = ref(false)

const logs = useServerLogs(workspace.activeId, () => (server.value ? serverId.value : null))

// `version` changes on every flushed batch (and on clear), which is what tells the
// viewer its in-place line array gained content.
const liveVersion = logs.version
const liveLines = computed(() => {
  void liveVersion.value
  return logs.lines()
})

const series = computed(() => workspace.seriesOf(serverId.value))
const now = control.now

/**
 * The link follows the hostname this page was reached at when the entry binds every interface: its
 * LAN address is unroutable for a viewer arriving over a public name or a tunnel. See `@shared/server-url`.
 */
const serverUrl = computed(() => (server.value ? browserServerUrl(server.value, pageHostname()) : null))

const cpuValues = computed(() => series.value.cpu)
const rssValues = computed(() => series.value.rss)
const probeValues = computed(() => series.value.probe)

/** As in `ServerCard`: CPU sums the tree across cores, so the ceiling is the whole machine. */
const cpuCeiling = computed(() => cpuCapacity(control.host.value?.cpus))

const uptime = computed(() => {
  const value = server.value
  if (!value || value.startedAt === null || value.status !== 'running')
    return '—'
  return formatDuration(now.value - value.startedAt)
})

const isRunning = computed(() => server.value?.status === 'running')

/** The reading renders as a word; `unknown` is the Lead's shared one, the rest are this view's. */
const PORT_STATE_LABEL_KEY: Record<string, string> = {
  'unknown': 'common.unknown',
  'none': 'views.serverDetail.portNone',
  'listening': 'views.serverDetail.portListening',
  'free': 'views.serverDetail.portFree',
  'in-use': 'views.serverDetail.portInUse',
}

const stats = computed(() => {
  const value = server.value
  if (!value)
    return []
  // The same gate the card uses: a probe latency and a CPU/RSS sample describe one process, and a
  // newer UI can meet an older panel that kept them across an adopted entry's stop. Read through
  // the shared predicate so the two surfaces cannot drift.
  const live = liveReadings(value)
  const rows = [
    { key: 'pid', label: t('views.serverDetail.pid'), value: value.pid === null ? '—' : String(value.pid) },
    { key: 'uptime', label: t('common.uptime'), value: uptime.value },
    { key: 'status', label: t('common.status'), value: statusLabel(value.status) },
    { key: 'health', label: t('views.serverDetail.health'), value: healthLabel(value.health) },
    { key: 'port', label: t('views.serverDetail.portState'), value: t(PORT_STATE_LABEL_KEY[portReading(value)] ?? 'common.unknown') },
    { key: 'probe', label: t('views.serverDetail.lastProbe'), value: live.responseMs === null ? '—' : `${live.responseMs} ms` },
    { key: 'rss', label: 'RSS', value: formatBytesShort(live.rssBytes) },
    { key: 'procs', label: t('views.serverDetail.processes'), value: live.processes === null ? '—' : String(live.processes) },
    { key: 'restarts', label: t('views.serverDetail.restarts'), value: `${value.restarts}/${value.maxRetries}` },
    { key: 'up24', label: t('views.serverDetail.uptime24'), value: formatRatio(value.history.uptimeRatio) },
    { key: 'crashes', label: t('views.serverDetail.crashes24'), value: String(value.history.crashes) },
    { key: 'lastcrash', label: t('views.serverDetail.lastCrash'), value: formatAgo(value.history.lastCrashAt, now.value) },
  ]
  for (const part of liveProcessParts(value)) {
    const label = part.role === 'application' ? t('views.serverDetail.application') : t('views.serverDetail.nanny')
    rows.push(
      { key: `${part.role}-cpu`, label: `${label} · CPU`, value: part.cpuPercent === null ? '—' : `${part.cpuPercent.toFixed(1)}%` },
      { key: `${part.role}-rss`, label: `${label} · RSS`, value: formatBytesShort(part.rssBytes) },
      { key: `${part.role}-procs`, label: `${label} · ${t('views.serverDetail.processes')}`, value: String(part.processes) },
    )
  }
  if (value.nextRetryAt !== null)
    rows.push({ key: 'retry', label: t('views.serverDetail.nextAttempt'), value: relativeFrom(value.nextRetryAt, now.value) })
  // Gated on the verdict, not just the timestamp: an older panel left the timestamp behind when a
  // process exited, and a duration beside `Health: Not Probed` is the contradiction this row exists
  // to avoid. A newer UI is served against an older panel, so the UI cannot assume the fix.
  if (value.health === 'unhealthy' && value.unhealthySince !== null)
    rows.push({ key: 'unhealthy', label: t('views.serverDetail.unhealthyFor'), value: formatDuration(now.value - value.unhealthySince) })
  return rows
})

/** The failed run's own words, beside the panel's summary of how it failed. */
const crashLines = computed(() => crashExcerpt(server.value?.lastStderr))

const outputPanel = ref<HTMLElement | null>(null)

/** The banner quotes a line or three; the rest of the story is in the output, so take the reader there. */
async function jumpToOutput(): Promise<void> {
  if (!await leaveEditor())
    return
  section.value = 'output'
  await nextTick()
  outputPanel.value?.scrollIntoView({ block: 'start', behavior: 'smooth' })
}

const rawConfig = computed(() => JSON.stringify(config.value ?? {}, null, 2))
const commandLine = computed(() => (config.value ? `${config.value.command} ${config.value.args.join(' ')}`.trim() : ''))

const bindOptions = computed(() => {
  const current = config.value?.bind ?? 'local'
  const options = [
    { value: 'local', label: t('views.serverDetail.bindLocal') },
    { value: 'lan', label: t('views.serverDetail.bindLan') },
  ]
  if (current !== 'local' && current !== 'lan')
    options.push({ value: current, label: t('views.serverDetail.bindCustom', { bind: current }) })
  return options
})

async function act(action: 'start' | 'stop' | 'restart'): Promise<void> {
  busy.value = true
  try {
    await control[action](workspace.activeId.value, serverId.value)
  }
  finally {
    busy.value = false
  }
}

/**
 * Unsaved edits are guarded wherever the editor could vanish under them: closing it, switching
 * the section, leaving the page, or closing the tab.
 */
const editor = ref<{ isDirty: () => boolean } | null>(null)
const confirmDiscard = ref(false)
let settleDiscard: ((discard: boolean) => void) | null = null

function editorDirty(): boolean {
  return editing.value && editor.value?.isDirty() === true
}

/** Resolves true when the editor may close: it was clean, or the person chose to discard. */
function leaveEditor(): Promise<boolean> {
  if (!editorDirty())
    return Promise.resolve(true)
  confirmDiscard.value = true
  return new Promise((resolve) => {
    settleDiscard = resolve
  })
}

function settle(discard: boolean): void {
  const done = settleDiscard
  settleDiscard = null
  confirmDiscard.value = false
  if (discard)
    editing.value = false
  done?.(discard)
}

// Escape or a click outside closes the modal without either button: that is "keep editing".
watch(confirmDiscard, (open) => {
  if (!open && settleDiscard !== null)
    settle(false)
})

async function closeEditor(): Promise<void> {
  if (await leaveEditor())
    editing.value = false
}

async function toggleEditor(): Promise<void> {
  if (editing.value) {
    await closeEditor()
    return
  }
  editing.value = true
  section.value = 'config'
}

/** The section switcher's model: leaving the configuration tab with edits asks first. */
const sectionModel = computed({
  get: () => section.value,
  set: (next: string) => {
    if (next === section.value)
      return
    if (section.value !== 'config') {
      section.value = next
      return
    }
    void leaveEditor().then((ok) => {
      if (ok)
        section.value = next
    })
  },
})

onBeforeRouteLeave(() => leaveEditor())

function onBeforeUnload(event: BeforeUnloadEvent): void {
  if (editorDirty())
    event.preventDefault()
}
onMounted(() => window.addEventListener('beforeunload', onBeforeUnload))
onBeforeUnmount(() => window.removeEventListener('beforeunload', onBeforeUnload))

async function removeServer(): Promise<void> {
  confirmRemove.value = false
  await workspace.removeServer(serverId.value)
}

/**
 * Frees the port this entry is blocked on. There is no confirmation step on
 * purpose: the button names the exact port, and only exists in a conflict state.
 */
async function killPortHolder(): Promise<void> {
  const value = server.value
  if (!value)
    return
  busy.value = true
  try {
    await workspace.freePort(value.id)
  }
  finally {
    busy.value = false
  }
}

/**
 * The file this page may offer for download, or `null` when the panel holds none.
 *
 * The link used to be gated on `config.logBufferLines > 0`, which describes the in-memory buffer and
 * says nothing about disk, so an entry that had never written a line still offered "Download the
 * persisted file". `GET /api/logs/:id/download` refuses an unknown name with `404 UNKNOWN_LOG_FILE` —
 * measured on the dev panel, the 32×32 link on `/w/default/servers/python` pointed at a URL that
 * answered **404** while the API reported `files: []`. The file list is the only signal that the
 * panel can serve the name.
 */
const downloads = ref<string[]>([])
watch(
  [() => workspace.activeId.value, serverId],
  async ([workspaceId, id]) => {
    if (workspaceId === null || id.length === 0) {
      downloads.value = []
      return
    }
    try {
      const list = await api.fetchLogServers(workspaceId)
      // A late answer for an entry we already left must not put a link on the new one.
      if (workspaceId !== workspace.activeId.value || id !== serverId.value)
        return
      downloads.value = list.find(entry => entry.serverId === id)?.files.map(file => file.name) ?? []
    }
    catch {
      // The link is an extra; a panel that cannot list files simply does not offer it.
      downloads.value = []
    }
  },
  { immediate: true },
)

/**
 * The name and link to offer, or `null` when the panel holds no file for this entry.
 *
 * Built in script rather than in the template: the URL is one derivation of the same facts, and
 * computing it in markup reaches into the API namespace on every render.
 */
const download = computed(() => {
  const file = existingLogFile(downloads.value.map(name => ({ name })), `${serverId.value}.log`)
  if (file === null)
    return null
  return { file, href: api.logDownloadUrl(serverId.value, file, workspace.activeId.value) }
})

const SECTIONS = [
  { value: 'output', labelKey: 'views.serverDetail.sectionOutput' },
  { value: 'config', labelKey: 'views.serverDetail.sectionConfig' },
  { value: 'history', labelKey: 'views.serverDetail.sectionHistory' },
].map(entry => ({ value: entry.value, label: t(entry.labelKey) }))
</script>

<template>
  <div v-if="!server" class="mx-auto max-w-3xl p-4 sm:p-5">
    <EmptyState
      :title="t('views.serverDetail.goneTitle')"
      :description="t('views.serverDetail.goneDescription', { id: serverId })"
    >
      <template #action>
        <RouterLink :to="workspacePath(workspace.activeId.value, 'servers')">
          <AppButton variant="primary">
            {{ t('views.serverDetail.backToServers') }}
          </AppButton>
        </RouterLink>
      </template>
    </EmptyState>
  </div>

  <div v-else class="mx-auto max-w-7xl space-y-5 p-4 sm:p-5">
    <PageHeader :title="label" :back-to="workspacePath(workspace.activeId.value, 'servers')" :back-label="t('views.serverDetail.allServers')">
      <template #badges>
        <StatusPill :status="server.status" :health="server.health" />
        <span
          v-if="!server.config.enabled"
          class="rounded-full border border-line bg-hover px-2 py-0.5 text-2xs text-muted"
        >{{ t('views.serverDetail.disabledBadge') }}</span>
        <Tip
          v-if="server.adopted"
          :label="t('views.serverDetail.detachedHint')"
        >
          <span class="rounded-full border border-line px-2 py-0.5 text-2xs text-muted">{{ t('views.serverDetail.detached') }}</span>
        </Tip>
        <Tip
          v-if="server.config.persistent"
          :label="t('views.serverDetail.persistentHint')"
        >
          <span class="rounded-full border border-line px-2 py-0.5 text-2xs text-muted">{{ t('views.serverDetail.persistent') }}</span>
        </Tip>
        <span v-if="label !== server.id" class="font-mono text-xs text-faint">{{ server.id }}</span>
        <a
          v-if="serverUrl"
          :href="serverUrl"
          target="_blank"
          rel="noreferrer"
          class="inline-flex items-center gap-1 font-mono text-xs text-accent hover:underline"
        >
          {{ serverUrl }}
          <ExternalLink class="size-3" />
        </a>
      </template>
      <template #actions>
        <AppButton
          variant="primary"
          :disabled="busy || !config?.enabled || ['running', 'starting'].includes(server.status)"
          @click="act('start')"
        >
          <Play class="size-3.5" />{{ t('views.serverDetail.start') }}
        </AppButton>
        <AppButton :disabled="busy || server.status === 'stopped'" @click="act('stop')">
          <Square class="size-3.5" />{{ t('views.serverDetail.stop') }}
        </AppButton>
        <AppButton :disabled="busy || !config?.enabled" @click="act('restart')">
          <RotateCw class="size-3.5" />{{ t('views.serverDetail.restart') }}
        </AppButton>
        <Tip :label="t('views.serverDetail.editHint')">
          <AppButton :variant="editing ? 'secondary' : 'ghost'" @click="toggleEditor">
            <Pencil class="size-3.5" />{{ editing ? t('views.serverDetail.closeEditor') : t('common.edit') }}
          </AppButton>
        </Tip>
        <DropdownMenuRoot>
          <DropdownMenuTrigger as-child>
            <AppButton variant="ghost" size="icon-sm" :aria-label="t('views.serverDetail.moreActions', { label })">
              <MoreHorizontal class="size-4" />
            </AppButton>
          </DropdownMenuTrigger>
          <DropdownMenuPortal>
            <DropdownMenuContent
              :side-offset="4"
              align="end"
              class="z-50 min-w-56 rounded-panel border border-line bg-raise p-1 shadow-float data-[state=open]:animate-[hh-fade-in_120ms_ease-out]"
            >
              <DropdownMenuItem
                class="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-xs text-muted outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink"
                @select="workspace.setEnabled(server.id, !server.config.enabled)"
              >
                {{ config?.enabled ? t('views.serverDetail.disableServer') : t('views.serverDetail.enableServer') }}
              </DropdownMenuItem>
              <DropdownMenuItem
                class="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-xs text-muted outline-none data-[highlighted]:bg-hover data-[highlighted]:text-ink"
                @select="workspace.setAutostart(server.id, !server.config.autostart)"
              >
                {{ config?.autostart ? t('views.serverDetail.removeAutostart') : t('views.serverDetail.autostart') }}
              </DropdownMenuItem>
              <DropdownMenuSeparator class="my-1 h-px bg-line" />
              <div class="px-2 py-1.5">
                <p class="mb-1 text-2xs text-faint">
                  {{ t('views.serverDetail.bind') }}
                </p>
                <div class="flex flex-col gap-0.5">
                  <button
                    v-for="option in bindOptions"
                    :key="option.value"
                    type="button"
                    class="rounded-control px-2 py-1 text-left font-mono text-2xs transition-colors duration-150 hover:bg-hover"
                    :class="option.value === config?.bind ? 'text-accent' : 'text-muted'"
                    @click="workspace.setBind(server.id, option.value)"
                  >
                    {{ option.label }}
                  </button>
                </div>
              </div>
              <DropdownMenuSeparator class="my-1 h-px bg-line" />
              <DropdownMenuItem
                class="flex cursor-pointer items-center gap-2 rounded-control px-2 py-1.5 text-xs text-danger outline-none data-[highlighted]:bg-danger-soft"
                @select="confirmRemove = true"
              >
                <Trash2 class="size-3.5" />
                {{ t('views.serverDetail.removeServer') }}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenuPortal>
        </DropdownMenuRoot>
      </template>
    </PageHeader>

    <div class="space-y-2">
      <!--
        A disabled entry greys out Start and Restart with no on-screen reason: the one control that
        would explain it (Enable) is inside the `⋯` menu. `noc-console` already answered this in a
        note; stock's detail page did not.
      -->
      <div
        v-if="config && !config.enabled"
        class="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-control border border-line bg-hover px-3 py-2 text-2xs leading-4 text-muted"
      >
        <span class="min-w-0 flex-1">{{ t('views.serverDetail.disabledNote') }}</span>
        <AppButton size="sm" variant="primary" @click="workspace.setEnabled(server.id, true)">
          <Power class="size-3.5" />{{ t('views.serverDetail.enableServer') }}
        </AppButton>
      </div>
      <div
        v-if="server.lastError"
        class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-control border border-danger/25 bg-danger-soft px-3 py-2"
      >
        <div class="min-w-0 flex-1 text-2xs leading-4 text-danger">
          <p>{{ server.lastError }}</p>
          <!-- The run's own last words: the summary above says *that* it failed, these say why. -->
          <pre
            v-if="crashLines.length > 0"
            class="mt-1 whitespace-pre-wrap break-words font-mono text-2xs leading-4 text-ink"
          >{{ crashLines.join('\n') }}</pre>
        </div>
        <AppButton v-if="crashLines.length > 0" size="sm" variant="ghost" @click="jumpToOutput">
          {{ t('views.serverDetail.jumpToOutput') }}
        </AppButton>
        <KillPortButton
          v-if="server.status === 'conflict' && server.config.port !== null"
          :port="server.config.port"
          :busy="busy"
          @confirm="killPortHolder"
        />
      </div>
      <!--
        The running process predates a config change. The button restarts it in place, because the
        badge's whole job is to be actionable — a "Restart to apply" note with no restart beside it
        sends the person looking for one.
      -->
      <div
        v-if="server.restartRequired"
        class="flex items-center justify-between gap-3 rounded-control border border-warn/25 bg-warn-soft px-3 py-2 text-2xs leading-4 text-warn"
      >
        <span>{{ t('serverCard.restartRequiredHint') }}</span>
        <AppButton size="sm" :disabled="busy" @click="act('restart')">
          {{ t('serverCard.restartRequired') }}
        </AppButton>
      </div>
      <p
        v-if="server.health === 'unhealthy'"
        class="rounded-control border border-warn/25 bg-warn-soft px-3 py-2 text-2xs leading-4 text-warn"
      >
        <template v-if="server.unhealthySince !== null">
          {{ t('views.serverDetail.probeFailedFor', { duration: formatDuration(now - server.unhealthySince) }) }}
        </template>
        <template v-else>
          {{ t('views.serverDetail.probeFailed') }}
        </template>
      </p>
    </div>

    <Panel class="p-0">
      <dl class="grid grid-cols-2 gap-x-4 gap-y-3 p-4 sm:grid-cols-4 lg:grid-cols-6">
        <div v-for="row in stats" :key="row.key" class="min-w-0">
          <dt class="truncate text-2xs text-faint">
            {{ row.label }}
          </dt>
          <dd class="truncate font-mono text-xs tabular-nums text-ink">
            {{ row.value }}
          </dd>
        </div>
      </dl>
    </Panel>

    <Panel>
      <template #header>
        <h2 class="text-sm font-semibold text-ink">
          {{ t('views.serverDetail.telemetry') }}
        </h2>
        <p class="text-2xs text-muted">
          {{ t('views.serverDetail.telemetryNote') }}
        </p>
      </template>
      <!--
        The same rule the card states: "collecting…" is a promise that data is on its way, and on a
        stopped or disabled entry nothing is. The detail page read that default for every metric, so
        the one page a person opens to ask *why* it is down answered "collecting…" forever.
      -->
      <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
        <MetricSpark
          :label="t('common.cpu')"
          :values="cpuValues"
          :format="formatCpuPercent"
          :max="cpuCeiling"
          color-class="text-cpu"
          :height="40"
          :empty-hint="isRunning ? undefined : t('metric.notRunning')"
        />
        <MetricSpark
          :label="t('views.serverDetail.memoryRss')"
          :values="rssValues"
          :format="formatBytesShort"
          color-class="text-mem"
          :height="40"
          :empty-hint="isRunning ? undefined : t('metric.notRunning')"
        />
        <MetricSpark
          :label="t('views.serverDetail.healthProbe')"
          :values="probeValues"
          :format="v => (v === null ? '—' : `${v} ms`)"
          color-class="text-probe"
          :height="40"
          :empty-hint="t('serverCard.notProbed')"
        />
      </div>
    </Panel>

    <div ref="outputPanel" class="flex scroll-mt-4 items-center justify-between gap-3">
      <SegmentedControl v-model="sectionModel" :options="SECTIONS" size="md" tabs="server-section" class="shrink-0" />
      <p class="hidden min-w-0 truncate font-mono text-2xs text-faint sm:block" :title="commandLine">
        {{ commandLine }}
      </p>
    </div>

    <LogViewer
      v-if="section === 'output'"
      id="server-section-panel-output"
      role="tabpanel"
      aria-labelledby="server-section-tab-output"
      :lines="liveLines"
      :version="liveVersion"
      live
      clearable
      :download-url="download?.href"
      :download-name="download?.file"
      :empty-hint="isRunning ? t('views.serverDetail.waitingFirstLine') : t('views.serverDetail.neverWritten')"
      min-height="22rem"
      @clear="workspace.clearLogs(server.id)"
    />

    <div
      v-else-if="section === 'config'"
      id="server-section-panel-config"
      role="tabpanel"
      aria-labelledby="server-section-tab-config"
      class="space-y-4"
    >
      <ServerConfigEditor
        v-if="editing"
        ref="editor"
        :server-id="server.id"
        :workspace-id="workspace.activeId.value"
        :config="server.config"
        :secret-env-set="server.secretEnvSet ?? []"
        @saved="editing = false"
        @cancel="closeEditor"
      />

      <Panel v-else>
        <template #header>
          <h2 class="text-sm font-semibold text-ink">
            {{ t('views.serverDetail.effectiveConfig') }}
          </h2>
          <p class="text-2xs text-muted">
            {{ t('views.serverDetail.effectiveConfigNote') }}
          </p>
        </template>
        <template #actions>
          <AppButton size="xs" variant="ghost" @click="showRaw = !showRaw">
            <Code2 class="size-3" />{{ showRaw ? t('views.serverDetail.fields') : t('views.serverDetail.rawJson') }}
          </AppButton>
          <CopyButton :value="rawConfig" :label="t('views.serverDetail.copyJson')" />
          <AppButton size="xs" variant="primary" @click="editing = true">
            <Pencil class="size-3" />{{ t('common.edit') }}
          </AppButton>
        </template>

        <!--
          `scroll-hint-x`: `white-space: pre` (the computed value — nothing here sets a wrap) means a long
          JSON line scrolls sideways. Measured at 390 px on a server with a long label: scrollWidth 640
          against clientWidth 322, with no hint, so the box scrolls and says nothing. It fits at desktop
          width, which is exactly why this one went unnoticed while the four table scrollers got the hint.
        -->
        <pre
          v-if="showRaw"
          class="scroll-hint-x scroll-hint-page max-h-96 overflow-auto rounded-control border border-line bg-page/60 p-3 font-mono text-2xs leading-5 text-muted"
        >{{ rawConfig }}</pre>

        <dl v-else class="grid grid-cols-1 gap-x-6 gap-y-2 sm:grid-cols-2">
          <div
            v-for="row in [
              { label: t('views.serverDetail.fieldCommand'), value: config?.command },
              { label: t('views.serverDetail.fieldArgs'), value: config?.args.join(' ') || '—' },
              { label: t('views.serverDetail.fieldCwd'), value: config?.cwd },
              { label: t('views.serverDetail.fieldEnv'), value: Object.keys(config?.env ?? {}).join(', ') || '—' },
              { label: t('views.serverDetail.fieldDataEnvs'), value: Object.entries(config?.dataEnvs ?? {}).map(([k, v]) => `${k}=${v}`).join(', ') || '—' },
              { label: t('views.serverDetail.fieldEnvFile'), value: config?.envFile || '—' },
              { label: t('views.serverDetail.fieldPortBind'), value: `${config?.port ?? '—'} · ${config?.bind}` },
              { label: t('views.serverDetail.fieldOnPortConflict'), value: config?.onPortConflict },
              { label: t('views.serverDetail.fieldLogBuffer'), value: tc('logs.lines', config?.logBufferLines ?? 0) },
              { label: t('views.serverDetail.fieldRssLimit'), value: config?.resources.maxRssBytes ? formatBytesShort(config.resources.maxRssBytes) : '—' },
              { label: t('views.serverDetail.fieldHealth'), value: config?.health.enabled ? t('views.serverDetail.healthEvery', { mode: config.health.mode, seconds: config.health.intervalMs / 1000 }) : t('common.disabled') },
              { label: t('views.serverDetail.fieldRestart'), value: config?.restart.enabled ? t('views.serverDetail.restartSummary', { retries: config.restart.maxRetries, factor: config.restart.factor }) : t('common.disabled') },
              { label: t('views.serverDetail.fieldStop'), value: config ? t('views.serverDetail.stopAfter', { signal: config.stop.signal, seconds: config.stop.graceMs / 1000 }) : '—' },
              { label: t('views.serverDetail.fieldBootstrap'), value: config?.bootstrap ? `${config.bootstrap.command} ${config.bootstrap.args.join(' ')}` : '—' },
              { label: t('views.serverDetail.fieldBackupPaths'), value: config?.backupPaths.join(', ') || '—' },
              { label: t('views.serverDetail.fieldDependsOn'), value: config?.dependsOn.join(', ') || '—' },
            ]" :key="row.label" class="min-w-0 border-b border-line-soft pb-1.5 last:border-0"
          >
            <dt class="text-2xs text-faint">
              {{ row.label }}
            </dt>
            <dd class="truncate font-mono text-xs text-ink" :title="String(row.value)">
              {{ row.value }}
            </dd>
          </div>
        </dl>
      </Panel>
    </div>

    <div
      v-else
      id="server-section-panel-history"
      role="tabpanel"
      aria-labelledby="server-section-tab-history"
      class="grid grid-cols-1 gap-4 lg:grid-cols-3"
    >
      <Panel class="lg:col-span-2">
        <template #header>
          <h2 class="text-sm font-semibold text-ink">
            {{ t('views.serverDetail.eventHistory') }}
          </h2>
          <p class="text-2xs text-muted">
            {{ t('views.serverDetail.eventHistoryNote') }}
          </p>
        </template>
        <ActivityFeed :servers="[server]" :now="now" :limit="30" />
      </Panel>

      <Panel>
        <template #header>
          <h2 class="text-sm font-semibold text-ink">
            {{ t('views.serverDetail.dependencies') }}
          </h2>
        </template>
        <div v-if="config && config.dependsOn.length > 0" class="flex flex-wrap gap-1.5">
          <RouterLink
            v-for="id in config.dependsOn"
            :key="id"
            :to="workspacePath(workspace.activeId.value, 'servers', id)"
            class="rounded-full border border-line px-2 py-0.5 font-mono text-2xs text-muted transition-colors duration-150 hover:border-accent/40 hover:text-accent"
          >
            {{ id }}
          </RouterLink>
        </div>
        <p v-else class="text-xs text-muted">
          <TransText k="views.serverDetail.startsOnItsOwn">
            <template #code>
              <code>dependsOn</code>
            </template>
          </TransText>
        </p>
      </Panel>
    </div>

    <Modal
      v-model:open="confirmDiscard"
      :title="t('views.serverDetail.discardTitle')"
      :description="t('views.serverDetail.discardDescription')"
      width="w-[min(92vw,26rem)]"
    >
      <template #footer>
        <AppButton variant="ghost" @click="settle(false)">
          {{ t('views.serverDetail.keepEditing') }}
        </AppButton>
        <AppButton variant="danger" @click="settle(true)">
          {{ t('views.serverDetail.discardChanges') }}
        </AppButton>
      </template>
    </Modal>

    <Modal
      v-model:open="confirmRemove"
      :title="t('views.serverDetail.removeTitle')"
      :description="t('views.serverDetail.removeDescription', { label })"
      width="w-[min(92vw,26rem)]"
    >
      <p class="text-xs text-muted">
        {{ t('views.serverDetail.removeNote') }}
      </p>
      <template #footer>
        <AppButton variant="ghost" @click="confirmRemove = false">
          {{ t('common.keepIt') }}
        </AppButton>
        <AppButton variant="danger" @click="removeServer">
          <Trash2 class="size-3.5" />{{ t('common.remove') }}
        </AppButton>
      </template>
    </Modal>
  </div>
</template>
