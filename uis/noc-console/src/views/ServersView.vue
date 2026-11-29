<script setup lang="ts">
import type { ServerView } from '@shared/contracts'
import { Pane, Splitpanes } from 'splitpanes'
import { computed, reactive, watch } from 'vue'
import { useRouter } from 'vue-router'
import ConfirmButton from '@/components/ConfirmButton.vue'
import ServerDetail from '@/components/ServerDetail.vue'
import ServerList from '@/components/ServerList.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { useKeyHandler, useKeyHints } from '@/composables/useKeymap'
import { useMediaQuery } from '@/composables/useMediaQuery'
import { addOpen, flash, helpOpen, useUi } from '@/composables/useUi'
import { useWorkspaces } from '@/composables/useWorkspaces'
import { workspacePath } from '@/router'

const control = useControlPlane()
const workspace = useWorkspaces()
const router = useRouter()
const { selectedId, filter, drawerOpen } = useUi()

const activeId = computed(() => workspace.activeId.value)
const servers = computed<ServerView[]>(() => workspace.servers.value)

const visible = computed<ServerView[]>(() => {
  const needle = filter.value.trim().toLowerCase()
  if (needle.length === 0)
    return servers.value
  return servers.value.filter(server =>
    server.id.toLowerCase().includes(needle)
    || (server.config.label ?? '').toLowerCase().includes(needle),
  )
})

const selected = computed(() => workspace.serverById(selectedId.value))

/** Processes the panel started that no entry owns any more; nothing else in this UI shows them. */
const orphans = computed(() => workspace.selected.value?.orphans ?? [])

async function stopOrphan(id: string): Promise<void> {
  const outcome = await control.stopOrphan(activeId.value, id)
  flash(outcome.ok ? `${id}: orphaned process stopped` : outcome.error, outcome.ok ? 'info' : 'error')
}

watch(visible, (list) => {
  if (list.length === 0)
    return
  if (selectedId.value === null || !list.some(server => server.id === selectedId.value))
    selectedId.value = list[0]?.id ?? null
}, { immediate: true })

// A server id is only unique inside its workspace: re-resolve on a switch.
watch(activeId, () => {
  selectedId.value = visible.value[0]?.id ?? null
})

/** The split is wrong on a phone; the same content stacks and the page scrolls instead. */
const isNarrow = useMediaQuery('(width <= 860px)')

const PANES_KEY = 'noc.panes.servers'
const DEFAULT_SIZES = { list: 46, detail: 54 }

function clampSize(value: number): number {
  return Math.min(88, Math.max(12, value))
}

function storedSizes(): { list: number, detail: number } {
  try {
    const raw = window.localStorage.getItem(PANES_KEY)
    if (raw === null)
      return { ...DEFAULT_SIZES }
    const parsed: unknown = JSON.parse(raw)
    if (!Array.isArray(parsed) || parsed.length !== 2)
      return { ...DEFAULT_SIZES }
    const [list, detail] = parsed as unknown[]
    if (typeof list !== 'number' || typeof detail !== 'number' || !Number.isFinite(list) || !Number.isFinite(detail))
      return { ...DEFAULT_SIZES }
    return { list: clampSize(list), detail: clampSize(detail) }
  }
  catch {
    return { ...DEFAULT_SIZES }
  }
}

const sizes = reactive(storedSizes())

interface ResizePayload {
  panes: { size: number }[]
}

function onResized(payload: ResizePayload): void {
  const [first, second] = payload.panes
  if (first === undefined || second === undefined)
    return
  sizes.list = first.size
  sizes.detail = second.size
  try {
    window.localStorage.setItem(PANES_KEY, JSON.stringify([sizes.list, sizes.detail]))
  }
  catch {
    // A full or unavailable storage is never worth interrupting the layout for.
  }
}

function move(delta: number): void {
  const list = visible.value
  if (list.length === 0)
    return
  const index = list.findIndex(server => server.id === selectedId.value)
  const next = index === -1 ? 0 : (index + delta + list.length) % list.length
  selectedId.value = list[next]?.id ?? selectedId.value
}

function editTo(id: string): void {
  if (activeId.value.length === 0)
    return
  void router.push(workspacePath(activeId.value, 'servers', id))
}

function edit(): void {
  const server = selected.value
  if (server)
    editTo(server.id)
}

/** One action per server at a time: a second press while the first is running is dropped. */
function actOn(id: string, action: 'start' | 'stop' | 'restart'): void {
  if (!workspace.isBusy(id))
    void workspace.act(id, action)
}

/** A held key repeats, and a press while that server's action is still running would stack another. */
function act(action: 'start' | 'stop' | 'restart', event?: KeyboardEvent): void {
  const server = selected.value
  if (!server || event?.repeat === true)
    return
  actOn(server.id, action)
}

async function clearServer(id: string): Promise<void> {
  const outcome = await workspace.clearLogs(id)
  flash(outcome.ok ? `${id}: buffered logs cleared` : outcome.error, outcome.ok ? 'info' : 'error')
}

async function startAll(): Promise<void> {
  const outcome = await workspace.startAll()
  flash(outcome.ok ? 'starting every enabled server' : outcome.error, outcome.ok ? 'info' : 'error')
}

async function stopAll(options: { withPersistent?: boolean } = {}): Promise<void> {
  const outcome = await workspace.stopAll(options)
  flash(outcome.ok ? 'stopping every server' : outcome.error, outcome.ok ? 'info' : 'error')
}

async function clearSelected(): Promise<void> {
  const server = selected.value
  if (server)
    await clearServer(server.id)
}

/** The keys this page answers, for the status bar — see `useKeyHints`. */
useKeyHints([
  { keys: ['j', 'k'], label: 'move selection' },
  { keys: ['Home', 'G'], label: 'first / last' },
  { keys: ['s'], label: 'start' },
  { keys: ['x'], label: 'stop' },
  { keys: ['r'], label: 'restart' },
  { keys: ['e'], label: 'edit' },
  { keys: ['l'], label: 'logs' },
  { keys: ['c'], label: 'clear logs' },
])

useKeyHandler((key, event) => {
  switch (key) {
    case 'j':
      move(1)
      return true
    case 'k':
      move(-1)
      return true
    case 'Home': {
      const first = visible.value[0]
      if (first)
        selectedId.value = first.id
      return true
    }
    case 'G': {
      const last = visible.value[visible.value.length - 1]
      if (last)
        selectedId.value = last.id
      return true
    }
    case 's':
      act('start', event)
      return true
    case 'x':
      act('stop', event)
      return true
    case 'r':
      act('restart', event)
      return true
    case 'e':
    case 'Enter':
      edit()
      return true
    case 'l':
      if (selected.value)
        drawerOpen.value = !drawerOpen.value
      return true
    case 'c':
      void clearSelected()
      return true
    default:
      return false
  }
})
</script>

<template>
  <div class="view">
    <div class="view__head">
      <h1 class="view__title">
        servers
      </h1>
      <span class="view__count">{{ workspace.selected.value?.label ?? '—' }} · <span class="mono">{{ activeId || '—' }}</span></span>
      <span class="view__count">{{ workspace.runningCount.value }}/{{ servers.length }} running</span>

      <label class="search">
        <span class="search__icon">/</span>
        <input v-model="filter" data-filter type="search" placeholder="filter by id or label">
      </label>
      <span v-if="filter.trim().length > 0" class="view__count">{{ visible.length }} shown</span>

      <span class="view__spacer" />

      <button type="button" class="btn btn--sm" title="keyboard shortcuts" @click="helpOpen = true">
        keys <kbd class="kbd">?</kbd>
      </button>
      <button type="button" class="btn btn--sm" :disabled="servers.length === 0" @click="startAll()">
        start all
      </button>
      <ConfirmButton
        label="stop all"
        :disabled="servers.length === 0"
        confirm-label="ignore persistent"
        alternative-label="with persistent"
        title="Stop every server in this workspace?"
        hint="Persistent entries keep running unless you choose “with persistent”."
        tone="ghost"
        @confirm="stopAll()"
        @alternative="stopAll({ withPersistent: true })"
      />
      <button type="button" class="btn btn--sm btn--primary" @click="addOpen = true">
        add <kbd class="kbd">a</kbd>
      </button>
    </div>

    <p v-if="workspace.configError.value" class="banner banner--warn">
      <strong>config problem</strong>
      <span>{{ workspace.configError.value }}</span>
      <code>{{ workspace.configPath.value }}</code>
      <span class="faint">running the last good config; fixing the file reloads it</span>
    </p>
    <p v-for="warning in workspace.configWarnings.value" :key="warning" class="banner banner--warn">
      <strong>config warning</strong>
      <span>{{ warning }}</span>
    </p>
    <!-- Started by the panel, owned by no entry: no row, no health line, and no other way to stop it. -->
    <div v-for="orphan in orphans" :key="orphan.serverId" class="banner banner--warn">
      <strong>orphaned process</strong>
      <span class="mono">{{ orphan.serverId }}</span>
      <span class="faint mono">pid {{ orphan.pid }}</span>
      <span class="faint">no entry owns it any more</span>
      <span class="view__spacer" />
      <ConfirmButton
        label="stop"
        confirm-label="stop it"
        tone="danger"
        :title="`Stop the orphaned ${orphan.serverId} process?`"
        :hint="`Ends pid ${orphan.pid}. No entry owns it, so nothing restarts it.`"
        @confirm="stopOrphan(orphan.serverId)"
      />
    </div>

    <Splitpanes
      v-if="!isNarrow"
      class="split-panes split-panes--servers"
      horizontal
      @resized="onResized"
    >
      <Pane :size="sizes.list" :min-size="15" :max-size="85">
        <ServerList
          :servers="visible"
          :total="servers.length"
          :workspace-id="activeId"
          :config-path="workspace.configPath.value"
          @select="selectedId = $event"
          @edit="editTo"
          @act="actOn"
          @clear="clearServer"
        />
      </Pane>
      <Pane :size="sizes.detail" :min-size="15" :max-size="85">
        <ServerDetail v-if="selected" :server="selected" :workspace-id="activeId" :now="control.now.value" />
        <p v-else class="empty">
          select a server to see its detail
        </p>
      </Pane>
    </Splitpanes>

    <div v-else class="split split--stacked">
      <ServerList
        :servers="visible"
        :total="servers.length"
        :workspace-id="activeId"
        :config-path="workspace.configPath.value"
        @select="selectedId = $event"
        @edit="editTo"
        @act="actOn"
        @clear="clearServer"
      />
      <ServerDetail v-if="selected" :server="selected" :workspace-id="activeId" :now="control.now.value" />
      <p v-else class="empty">
        select a server to see its detail
      </p>
    </div>
  </div>
</template>
