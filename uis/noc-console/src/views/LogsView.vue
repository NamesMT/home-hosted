<script setup lang="ts">
import type { LogLine } from '@shared/contracts'
import type { LogServerInfo } from '@/lib/api'
import { errorMessage } from '@shared/error-message'
import { existingLogFile } from '@shared/log-download'
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import LogPane from '@/components/LogPane.vue'
import StatusChip from '@/components/StatusChip.vue'
import { resetLogs, unwatchLogs, watchLogs } from '@/composables/useControlPlane'
import { useKeyHandler, useKeyHints } from '@/composables/useKeymap'
import { flash, useUi } from '@/composables/useUi'
import { useWorkspaces } from '@/composables/useWorkspaces'
import * as api from '@/lib/api'
import { formatBytes } from '@/lib/format'
import { serverKey } from '@/lib/servers'

const workspace = useWorkspaces()
const { selectedId } = useUi()

const activeId = computed(() => workspace.activeId.value)
const servers = ref<LogServerInfo[]>([])
const mode = ref<'disk' | 'live'>('disk')
const tail = ref(500)
const search = ref('')
const stream = ref('')
const diskLines = ref<LogLine[]>([])
const liveLines = ref<LogLine[]>([])
const searched = ref<number | null>(null)
const loading = ref(false)
const error = ref<string | null>(null)

/** The workspace/server pair behind the open live stream. */
let liveRef: { workspaceId: string, serverId: string } | null = null
let searchTimer: ReturnType<typeof setTimeout> | null = null

const current = computed(() => servers.value.find(server => server.serverId === selectedId.value) ?? null)

/**
 * The file the header's download names, or `null` when there is nothing to download.
 *
 * The link was gated on `enabled` — the workspace's `logs.persist` setting — and named
 * `<id>.log` by convention. With persistence on and no file written yet, that rendered
 * "download python.log" for a URL the panel answers `404 UNKNOWN_LOG_FILE`; measured on the dev
 * panel at 1280 px, the same page reported `files: []` and listed no row on disk. Gate on the list,
 * which the panel builds from the files that are actually there.
 */
const currentFile = computed(() => {
  const server = current.value
  if (server === null)
    return null
  const file = existingLogFile(server.files, `${server.serverId}.log`)
  return file === null ? null : { file, href: api.logDownloadUrl(server.serverId, file, activeId.value) }
})

/**
 * The rotations, each with its link. Built here rather than in the template so the URL is computed
 * once per render and the component never reaches into the API namespace from markup.
 */
const fileLinks = computed(() => (current.value?.files ?? []).map(file => ({
  name: file.name,
  sizeBytes: file.sizeBytes,
  href: api.logDownloadUrl(current.value!.serverId, file.name, activeId.value),
})))

/**
 * The one stream filter and search box mean the same thing in both modes. From disk they go to the
 * panel, which searches past the tail window; live, the stream that already arrived is filtered here.
 */
const shownLive = computed<LogLine[]>(() => {
  const needle = search.value.trim().toLowerCase()
  const wanted = stream.value
  if (needle.length === 0 && wanted.length === 0)
    return liveLines.value
  return liveLines.value.filter(line =>
    (wanted.length === 0 || line.stream === wanted)
    && (needle.length === 0 || line.text.toLowerCase().includes(needle)))
})

function message(caught: unknown): string {
  return errorMessage(caught)
}

async function loadServers(): Promise<void> {
  const workspaceId = activeId.value
  if (workspaceId.length === 0) {
    servers.value = []
    return
  }
  try {
    const list = await api.fetchLogServers(workspaceId)
    // A late answer for a workspace we already left must not overwrite the list.
    if (workspaceId !== activeId.value)
      return
    servers.value = list
    if (selectedId.value === null || !list.some(server => server.serverId === selectedId.value))
      selectedId.value = list[0]?.serverId ?? null
  }
  catch (caught) {
    error.value = message(caught)
  }
}

/**
 * Bumped per request, so a slow answer cannot overwrite a newer one. Picking another server
 * while a tail is still in flight used to leave the header on the new one and the viewer
 * showing the old one's lines — whichever request landed last won.
 */
let tailRequest = 0

async function loadTail(): Promise<void> {
  const id = selectedId.value
  if (id === null || activeId.value.length === 0)
    return
  const token = ++tailRequest
  loading.value = true
  error.value = null
  try {
    const history = await api.fetchLogHistory(id, {
      tail: tail.value,
      search: search.value,
      ...(stream.value.length > 0 ? { stream: stream.value } : {}),
    }, activeId.value)
    if (token !== tailRequest)
      return
    diskLines.value = history.lines
    searched.value = history.searched
  }
  catch (caught) {
    if (token !== tailRequest)
      return
    error.value = message(caught)
  }
  finally {
    if (token === tailRequest)
      loading.value = false
  }
}

async function refresh(): Promise<void> {
  await loadServers()
  if (mode.value === 'disk')
    await loadTail()
  flash('logs refreshed')
}

async function clearFile(): Promise<void> {
  const id = selectedId.value
  if (id === null || activeId.value.length === 0)
    return
  try {
    await api.clearLogHistory(id, activeId.value)
    diskLines.value = []
    resetLogs(activeId.value, id)
    await loadServers()
    flash(`${id}: stored logs cleared`)
  }
  catch (caught) {
    error.value = message(caught)
  }
}

function toggleMode(): void {
  mode.value = mode.value === 'disk' ? 'live' : 'disk'
}

watch([selectedId, tail, stream], () => {
  if (mode.value === 'disk')
    void loadTail()
})

watch(search, () => {
  if (searchTimer)
    clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    if (mode.value === 'disk')
      void loadTail()
  }, 300)
})

watch(mode, (next) => {
  // The tail, stream and search controls are all disk-only, and so is the "searched n lines"
  // label that describes the last search. Clearing it on the way out means returning to disk
  // cannot show a count from a request that is no longer the current one.
  if (next === 'disk') {
    void loadTail()
  }
  else {
    searched.value = null
  }
})

// A workspace switch swaps the server list under the selection; drop the old
// stream and start the new workspace's own server list from scratch.
watch(activeId, () => {
  servers.value = []
  diskLines.value = []
  selectedId.value = null
  void (async () => {
    await loadServers()
    if (mode.value === 'disk')
      await loadTail()
  })()
})

watch([activeId, selectedId, mode], ([workspaceId, id, next]) => {
  const previous = liveRef
  const wanted = next === 'live' && id !== null && workspaceId.length > 0 ? { workspaceId, serverId: id } : null
  if (previous !== null && (wanted === null || serverKey(previous.workspaceId, previous.serverId) !== serverKey(wanted.workspaceId, wanted.serverId))) {
    unwatchLogs(previous.workspaceId, previous.serverId)
    liveRef = null
  }
  if (wanted !== null && liveRef === null) {
    liveLines.value = watchLogs(wanted.workspaceId, wanted.serverId)
    liveRef = wanted
  }
}, { immediate: true })

/** The keys this page answers, for the status bar — see `useKeyHints`. */
useKeyHints([
  { keys: ['j', 'k'], label: 'move selection' },
  { keys: ['v'], label: 'disk / live' },
  { keys: ['R'], label: 'refresh' },
])

useKeyHandler((key) => {
  switch (key) {
    case 'j':
    case 'k': {
      const list = servers.value
      if (list.length === 0)
        return true
      const index = list.findIndex(server => server.serverId === selectedId.value)
      const delta = key === 'j' ? 1 : -1
      const next = index === -1 ? 0 : (index + delta + list.length) % list.length
      selectedId.value = list[next]?.serverId ?? selectedId.value
      return true
    }
    case 'v':
    case 'Enter':
      toggleMode()
      return true
    case 'R':
      void refresh()
      return true
    default:
      return false
  }
})

onMounted(async () => {
  await loadServers()
  await loadTail()
})

onScopeDispose(() => {
  if (liveRef !== null)
    unwatchLogs(liveRef.workspaceId, liveRef.serverId)
  if (searchTimer)
    clearTimeout(searchTimer)
})
</script>

<template>
  <div class="view">
    <div class="view__head">
      <h1 class="view__title">
        logs
      </h1>
      <span class="view__count">{{ workspace.selected.value?.label ?? '—' }} · <span class="mono">{{ activeId || '—' }}</span></span>
      <span class="view__count">{{ servers.length }} server{{ servers.length === 1 ? '' : 's' }}</span>

      <select v-model="mode" title="source" aria-label="log source">
        <option value="disk">
          tail from disk
        </option>
        <option value="live">
          live stream
        </option>
      </select>
      <select v-model.number="tail" :disabled="mode === 'live'" title="lines" aria-label="lines to read from disk">
        <option :value="200">
          200 lines
        </option>
        <option :value="500">
          500 lines
        </option>
        <option :value="2000">
          2000 lines
        </option>
      </select>
      <select v-model="stream" title="stream" aria-label="stream">
        <option value="">
          all streams
        </option>
        <option value="stdout">
          stdout
        </option>
        <option value="stderr">
          stderr
        </option>
        <option value="system">
          system
        </option>
      </select>

      <label class="search">
        <span class="search__icon">/</span>
        <input
          v-model="search"
          data-filter
          type="search"
          :aria-label="mode === 'live' ? 'filter the live stream' : 'search the stored file'"
          :placeholder="mode === 'live' ? 'filter the live stream' : 'search the stored file'"
        >
      </label>

      <span class="view__spacer" />

      <button type="button" class="btn btn--sm" :disabled="loading" @click="refresh">
        refresh <kbd class="kbd">R</kbd>
      </button>
      <ConfirmButton
        label="clear"
        confirm-label="confirm clear"
        tone="danger"
        title="Delete the stored logs for this server?"
        hint="The stored files and the lines shown here are both cleared; the server keeps logging."
        :disabled="selectedId === null"
        @confirm="clearFile"
      />
    </div>

    <div class="logpage">
      <aside class="logpage__side">
        <div class="logsrv">
          <button
            v-for="server in servers"
            :key="server.serverId"
            type="button"
            class="logsrv__item"
            :class="{ 'logsrv__item--active': server.serverId === selectedId }"
            @click="selectedId = server.serverId"
          >
            <span class="row" style="gap: 0.35rem">
              <span class="led" :class="server.status === 'running' ? 'led--running' : 'led--stopped'" />
              <span class="mono">{{ server.label }}</span>
              <StatusChip :status="server.status" />
            </span>
            <span class="logsrv__meta">
              <span>{{ server.enabled ? formatBytes(server.sizeBytes) : 'not persisted' }}</span>
              <span v-if="server.files.length > 0">· {{ server.files.length }} file{{ server.files.length === 1 ? '' : 's' }}</span>
            </span>
          </button>
          <p v-if="servers.length === 0" class="empty">
            no servers configured yet
          </p>
        </div>
      </aside>

      <div class="logpage__main">
        <div class="log__bar">
          <template v-if="current">
            <span class="accent mono">{{ current.serverId }}</span>
            <span v-if="current.enabled">{{ formatBytes(current.sizeBytes) }} on disk</span>
            <span v-else>persistence off — the live stream is all there is</span>
            <span v-if="searched !== null">· searched {{ searched }} lines</span>
            <span v-if="loading">· loading…</span>
          </template>
          <span class="view__spacer" />
          <a v-if="currentFile" :href="currentFile.href">download {{ currentFile.file }}</a>
        </div>

        <div v-if="fileLinks.length > 0" class="filelist">
          <div v-for="file in fileLinks" :key="file.name" class="filelist__row">
            <a :href="file.href">{{ file.name }}</a>
            <span class="size">{{ formatBytes(file.sizeBytes) }}</span>
          </div>
        </div>

        <p v-if="error" class="note note--error" style="margin: 0.4rem 0.6rem">
          {{ error }}
        </p>

        <LogPane
          :lines="mode === 'live' ? shownLive : diskLines"
          :live="mode === 'live'"
          :search="search"
          :empty="mode === 'live' ? 'waiting for output…' : (loading ? 'loading…' : 'nothing logged yet')"
        />
      </div>
    </div>
  </div>
</template>
