<script setup lang="ts">
import type { WorkspacePage } from '@/router'
import { computed, onMounted, onScopeDispose, ref, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import AddServerDialog from '@/components/AddServerDialog.vue'
import HelpOverlay from '@/components/HelpOverlay.vue'
import HostRail from '@/components/HostRail.vue'
import LogDrawer from '@/components/LogDrawer.vue'
import SettingsProblem from '@/components/SettingsProblem.vue'
import UpdateNotice from '@/components/UpdateNotice.vue'
import WorkspaceSwitcher from '@/components/WorkspaceSwitcher.vue'
import { connect, disconnect, useControlPlane } from '@/composables/useControlPlane'
import { currentKeyHints, isTyping, runKeyHandlers } from '@/composables/useKeymap'
import { closeTopLayer, modalOpen, useModalLayer } from '@/composables/useModalLayer'
import { streamDecision, useSession } from '@/composables/useSession'
import { useUi } from '@/composables/useUi'
import { useWorkspaces } from '@/composables/useWorkspaces'
import { workspacePath } from '@/router'

const router = useRouter()
const route = useRoute()
const control = useControlPlane()
const workspace = useWorkspaces()
const { session, logout } = useSession()
const { selectedId, drawerOpen, helpOpen, addOpen, workspaceOpen, changesOpen, configChangesOpen, keyPrefix, toast } = useUi()

const servers = computed(() => workspace.servers.value)
const activeId = computed(() => workspace.activeId.value)
const workspaceLabel = computed(() => workspace.selected.value?.label ?? '—')
const connectionLabel = computed(() => ({
  connecting: 'connecting',
  open: 'live',
  closed: 'reconnecting',
}[control.connection.value]))

/**
 * The phone nav's overflow: a page row cannot fit seven labels at 390 px, and a hidden
 * horizontal scroll hid two of them with no signal. Closed on every navigation so the menu is
 * never left covering the page it opened.
 */
const navMore = ref(false)

/** The shortcuts the mounted view registered; the registry is reactive, so a mount updates it. */
const keyHints = computed(() => currentKeyHints())

watch(() => route.fullPath, () => {
  navMore.value = false
})

const selected = computed(() => workspace.serverById(selectedId.value))
const authenticated = computed(() => session.value?.authenticated === true)
const authRequired = computed(() => session.value?.authRequired === true)
const dataRoot = computed(() => control.dataRoot.value)

/** Falls back to the global overview until the first frame names a workspace. */
function path(page: WorkspacePage): string {
  return activeId.value.length > 0 ? workspacePath(activeId.value, page) : '/global/overview'
}

const serversPath = computed(() => path('servers'))
const jobsPath = computed(() => path('jobs'))
const logsPath = computed(() => path('logs'))
const settingsPath = computed(() => path('settings'))

let prefixTimer: ReturnType<typeof setTimeout> | null = null

function go(page: 'overview' | 'global-settings' | 'proxy' | WorkspacePage): void {
  if (page === 'overview') {
    void router.push('/global/overview')
    return
  }
  if (page === 'global-settings') {
    void router.push('/global/settings')
    return
  }
  if (page === 'proxy') {
    void router.push('/proxy')
    return
  }
  if (activeId.value.length === 0)
    return
  void router.push(workspacePath(activeId.value, page))
}

const GOTO: Record<string, 'overview' | 'global-settings' | 'proxy' | WorkspacePage> = {
  o: 'overview',
  g: 'global-settings',
  p: 'proxy',
  s: 'servers',
  j: 'jobs',
  l: 'logs',
  t: 'settings',
}

function focusFilter(): void {
  const field = document.querySelector<HTMLInputElement>('[data-filter]')
  field?.focus()
  field?.select()
}

/**
 * The overlays whose open state this shell owns register here, so Escape reaches the topmost one
 * and every single-key shortcut is refused while any is up. The drawer is not modal: it sits beside
 * the page and does not block `j`/`s`.
 */
useModalLayer(() => helpOpen.value, () => { helpOpen.value = false })
useModalLayer(() => addOpen.value, () => { addOpen.value = false })
useModalLayer(() => workspaceOpen.value, () => { workspaceOpen.value = false })
useModalLayer(() => changesOpen.value, () => { changesOpen.value = false })
useModalLayer(() => configChangesOpen.value, () => { configChangesOpen.value = false })

function onKeydown(event: KeyboardEvent): void {
  const key = event.key

  if (key === 'Escape') {
    closeTopLayer(() => {
      drawerOpen.value = false
    })
    if (isTyping(event))
      (event.target as HTMLElement).blur()
    keyPrefix.value = null
    return
  }

  // No shortcut may act on the page behind an open overlay: the list this used to test held only
  // the shell's own flags, so `x` stopped a server under an open confirmation and `j` moved the
  // selection it covered.
  if (modalOpen() || isTyping(event))
    return
  if (event.metaKey || event.ctrlKey || event.altKey)
    return

  if (keyPrefix.value === 'g') {
    keyPrefix.value = null
    if (prefixTimer)
      clearTimeout(prefixTimer)
    const target = GOTO[key]
    if (target) {
      event.preventDefault()
      go(target)
    }
    return
  }

  if (key === 'g') {
    keyPrefix.value = 'g'
    if (prefixTimer)
      clearTimeout(prefixTimer)
    prefixTimer = setTimeout(() => {
      keyPrefix.value = null
    }, 1300)
    return
  }

  if (key === '?') {
    helpOpen.value = true
    event.preventDefault()
    return
  }

  if (key === '/') {
    focusFilter()
    event.preventDefault()
    return
  }

  if (runKeyHandlers(key, event)) {
    event.preventDefault()
    return
  }

  if (key === 'a') {
    addOpen.value = true
    event.preventDefault()
  }
}

// A dropped session (or a 401 from any call) must land on the login view.
const stream = computed(() => streamDecision(session.value))

watch(stream, (decision) => {
  if (decision === 'wait')
    return
  if (decision === 'login') {
    disconnect()
    void router.push({ name: 'login' })
    return
  }
  connect()
}, { immediate: true })

onMounted(async () => {
  window.addEventListener('keydown', onKeydown)
  if (!authRequired.value || authenticated.value)
    await control.refresh()
})

onScopeDispose(() => {
  window.removeEventListener('keydown', onKeydown)
  disconnect()
})
</script>

<template>
  <div class="shell">
    <div class="brand">
      <span class="brand__mark" />
      <span class="brand__name" :title="control.control.value?.label">{{ control.control.value?.label ?? 'home-hosted' }}</span>
    </div>

    <HostRail />

    <nav class="nav" :class="{ 'nav--more-open': navMore }">
      <div class="nav__group">
        global
      </div>
      <RouterLink to="/global/overview" class="nav__item" active-class="nav__item--active">
        overview
        <span class="nav__key">g o</span>
      </RouterLink>
      <RouterLink to="/global/settings" class="nav__item nav__item--secondary" active-class="nav__item--active">
        global settings
        <span class="nav__key">g g</span>
      </RouterLink>

      <div class="nav__group">
        workspace · {{ workspaceLabel }}
      </div>
      <WorkspaceSwitcher />
      <RouterLink :to="serversPath" class="nav__item" active-class="nav__item--active">
        servers
        <span class="nav__key">g s</span>
      </RouterLink>
      <RouterLink :to="jobsPath" class="nav__item" active-class="nav__item--active">
        jobs
        <span class="nav__key">g j</span>
      </RouterLink>
      <RouterLink :to="logsPath" class="nav__item" active-class="nav__item--active">
        logs
        <span class="nav__key">g l</span>
      </RouterLink>
      <RouterLink :to="settingsPath" class="nav__item nav__item--secondary" active-class="nav__item--active">
        workspace settings
        <span class="nav__key">g t</span>
      </RouterLink>

      <div class="nav__group">
        others
      </div>
      <RouterLink to="/proxy" class="nav__item nav__item--secondary" active-class="nav__item--active">
        reverse proxy
        <span class="nav__key">g p</span>
      </RouterLink>

      <button type="button" class="nav__item nav__item--secondary" @click="helpOpen = true">
        keyboard
        <span class="nav__key">?</span>
      </button>

      <button type="button" class="nav__item nav__more" :aria-expanded="navMore" @click="navMore = !navMore">
        {{ navMore ? 'less' : 'more' }}
        <span class="nav__key">{{ navMore ? '‹' : '›' }}</span>
      </button>

      <div class="nav__foot">
        <span v-if="authenticated" class="row">
          <button type="button" class="btn btn--xs btn--ghost" @click="logout()">
            sign out
          </button>
        </span>
        <span class="truncate" :title="dataRoot"><code>{{ dataRoot || '—' }}</code></span>
      </div>
    </nav>

    <!--
      A real `<main>`: the console had no main landmark at all, so a screen reader's "jump to
      content" had nothing to jump to and the nav rail was the only region, on every route.
      The element is the same box `.main` sized before, so the layout is unchanged.
    -->
    <main class="main">
      <!-- Panel-wide, so above every page. -->
      <SettingsProblem :problem="control.settingsError.value" />
      <UpdateNotice :update="control.update.value" />
      <RouterView />
      <LogDrawer v-if="drawerOpen && selectedId && activeId" :server-id="selectedId" :workspace-id="activeId" />
    </main>

    <footer class="status">
      <span class="status__seg">
        <span class="led" :class="`led--${control.connection.value}`" />
        <span class="status__v" :class="{ 'status__v--danger': control.connection.value === 'closed' }">{{ connectionLabel }}</span>
      </span>
      <span class="status__seg">
        <span class="status__k">ws</span>
        <span class="status__v status__v--accent">{{ workspaceLabel }}</span>
      </span>
      <span class="status__seg">
        <span class="status__k">run</span>
        <span class="status__v">{{ workspace.runningCount.value }}/{{ servers.length }}</span>
      </span>
      <span class="status__seg">
        <span class="status__k">sel</span>
        <span class="status__v status__v--accent">{{ selected?.id ?? '—' }}</span>
        <span v-if="selected" class="faint">{{ selected.status }}</span>
      </span>
      <span v-if="keyPrefix" class="status__seg">
        <span class="status__v status__v--warn">{{ keyPrefix }}…</span>
      </span>
      <span class="status__seg status__seg--grow" />
      <!--
        The bar names the shortcuts **this page** answers, not a fixed sentence. It used to be
        one hard-coded list on every route (`j k move · s start · … · / filter · ? keys`), so on
        the overview, both settings pages, jobs and the proxy page all nine keys it named did
        nothing, while the logs page answered `/`, `v` and `R` two of which it never mentioned.
        Views register through `useKeyHints`; every page can still open the overlay with `?`.
      -->
      <span class="status__hint">
        <template v-for="hint in keyHints" :key="hint.label">
          · <kbd v-for="key in hint.keys" :key="key" class="kbd">{{ key }}</kbd> {{ hint.label }}
        </template>
        <!-- `?` is the shell's own key, so it is always live; see the comment above. -->
        <template v-if="keyHints.length > 0">
          ·
        </template>
        <kbd class="kbd">?</kbd> keys
      </span>
    </footer>
  </div>

  <HelpOverlay />
  <AddServerDialog :open="addOpen" @close="addOpen = false" />
  <div v-if="toast" class="toast" :class="{ 'toast--error': toast.kind === 'error' }">
    {{ toast.text }}
  </div>
</template>
