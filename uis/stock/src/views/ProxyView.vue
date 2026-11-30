<script setup lang="ts">
import type { ProxyRoute, ProxyView } from '@shared/contracts'
import type { ListenerDraft, ProxyAction, ProxyWorkspace, RouteDraft } from '@/lib/proxy'
import { errorMessage } from '@shared/error-message'
import { computed, onMounted, ref, watch } from 'vue'
import CertificatePanel from '@/components/proxy/CertificatePanel.vue'
import EnginePanel from '@/components/proxy/EnginePanel.vue'
import ListenerPanel from '@/components/proxy/ListenerPanel.vue'
import RouteDialog from '@/components/proxy/RouteDialog.vue'
import RouteTable from '@/components/proxy/RouteTable.vue'
import Notice from '@/components/settings/Notice.vue'
import { isBlockEdited } from '@/components/settings/settingsForm'
import AppButton from '@/components/ui/AppButton.vue'
import Modal from '@/components/ui/Modal.vue'
import PageHeader from '@/components/ui/PageHeader.vue'
import { useControlPlane } from '@/composables/useControlPlane'
import { useToasts } from '@/composables/useToasts'
import { useUnsavedGuard } from '@/composables/useUnsavedGuard'
import { t, tc } from '@/i18n'
import * as api from '@/lib/api'
import {
  applyRouteDraft,
  cloneListenerDraft,
  cloneRoutes,
  firstPublicHost,
  proxyPatch,
  requiresEmail,
  routeConflicts,
  routesPatch,
  toProxyRoutes,
} from '@/lib/proxy'

/**
 * The reverse proxy: panel-wide, because one engine exposes every workspace.
 *
 * The policy — whether it runs, the ports, the ACME account and the route table —
 * is written by this page's Save. The engine binary and its lifecycle are actions
 * of their own. Live state rides the panel's state stream; a panel that does not
 * carry the field yet is read once from `/api/proxy`.
 */
const control = useControlPlane()
const toasts = useToasts()

const fetched = ref<ProxyView | null>(null)
const loadError = ref<string | null>(null)
const actionError = ref<string | null>(null)
const saving = ref(false)
const busy = ref<ProxyAction | null>(null)

const form = ref<ListenerDraft>({ enabled: false, httpPort: 80, httpsPort: 443, email: '', staging: false, dns01: false, resolvers: '' })
const routes = ref<RouteDraft[]>([])

const dialogOpen = ref(false)
const editing = ref<RouteDraft | null>(null)

/** The live frame wins; the fetched view is what a panel without the field leaves us. */
const view = computed<ProxyView | null>(() => control.proxy.value ?? fetched.value)
const config = computed(() => view.value?.config ?? null)
const enginePath = computed(() => view.value?.engine.path ?? null)
const workspaces = computed<ProxyWorkspace[]>(() => control.workspaces.value.map(workspace => ({
  id: workspace.id,
  label: workspace.label,
  // A route reaches a server through its port; one without a port can never be an upstream.
  servers: workspace.servers.filter(server => server.config.port !== null).map(server => ({ id: server.id })),
})))

const emailHost = computed(() => (requiresEmail(form.value, routes.value) ? firstPublicHost(routes.value) : null))
const routesChanged = computed(() => config.value !== null && routesPatch(config.value.routes, routes.value, filledRoutes()) !== null)
const pendingPatch = computed(() => (config.value === null ? null : proxyPatch(config.value, form.value, routes.value, filledRoutes())))
/** Save applies these; the engine buttons act at once, so the page says which is which. */
const listenerPending = computed(() => pendingPatch.value !== null && Object.keys(pendingPatch.value).some(key => key !== 'routes'))
const routesPending = computed(() => pendingPatch.value?.routes !== undefined)
const changedCount = computed(() => {
  const patch = pendingPatch.value
  if (patch === null)
    return 0
  const listenerKeys = Object.keys(patch).filter(key => key !== 'routes').length
  return listenerKeys + (patch.routes === undefined ? 0 : 1)
})

const guard = useUnsavedGuard(() => changedCount.value > 0)
const leaveOpen = computed({
  get: () => guard.leaving.value,
  set: (open) => {
    if (!open)
      guard.stay()
  },
})

function leaveWithoutSaving(): void {
  discard()
  guard.leave()
}

/**
 * A route in error blocks every save, because the panel validates the whole
 * config a patch would produce. Once the table has been edited the save is let
 * through and the panel answers with the reason — a stale live view must never
 * lock the page out of its own fix.
 */
const liveProblems = computed(() => (view.value?.routes ?? []).filter(entry => entry.status === 'error'))
const blockedReasons = computed(() => (routesChanged.value ? [] : liveProblems.value.map(entry => entry.message ?? t('proxy.routes.cannotRoute', { host: entry.route.host }))))

const snapshots: { listener?: unknown, routes?: unknown } = {}
/**
 * The route table this page was **filled with**.
 *
 * A replaced list is all-or-nothing on the wire, so the patch is a three-way merge against this:
 * without it, saving a listener field sends the route drafts alone and deletes a route another
 * client added while this page was open.
 */
let filledRouteTable: ProxyRoute[] | undefined

function filledRoutes(): ProxyRoute[] | undefined {
  return filledRouteTable
}

function syncFromLive(): void {
  const current = config.value
  if (current === null)
    return

  if (!isBlockEdited(snapshots.listener, { ...form.value })) {
    Object.assign(form.value, cloneListenerDraft(current))
    snapshots.listener = { ...form.value }
  }

  const wire = toProxyRoutes(routes.value)
  if (!isBlockEdited(snapshots.routes, wire)) {
    routes.value = cloneRoutes(current.routes)
    snapshots.routes = toProxyRoutes(routes.value)
    filledRouteTable = current.routes.map(route => ({ ...route }))
  }
}

watch(view, syncFromLive, { immediate: true })

async function load(): Promise<void> {
  loadError.value = null
  try {
    fetched.value = await api.fetchProxy()
  }
  catch (caught) {
    loadError.value = errorMessage(caught)
  }
}

onMounted(() => {
  // The frame is the normal source; this is the panel that predates the field.
  if (control.proxy.value === null)
    void load()
})

const CALLS: Record<ProxyAction, () => Promise<ProxyView>> = {
  install: () => api.installProxyEngine(),
  start: api.startProxy,
  stop: api.stopProxy,
  apply: api.applyProxy,
  revert: api.revertProxy,
}

const ACTION_LABELS: Record<ProxyAction, string> = {
  install: 'proxy.view.engineInstalled',
  start: 'proxy.view.engineStarting',
  stop: 'proxy.view.engineStopping',
  apply: 'proxy.view.configApplied',
  revert: 'proxy.view.configReverted',
}

async function act(action: ProxyAction): Promise<void> {
  if (busy.value !== null)
    return
  busy.value = action
  actionError.value = null
  try {
    fetched.value = await CALLS[action]()
    toasts.success(t(ACTION_LABELS[action]))
    await control.refresh()
  }
  catch (caught) {
    actionError.value = errorMessage(caught)
  }
  finally {
    busy.value = null
  }
}

const saveError = ref<string | null>(null)
const saveMessage = ref<string | null>(null)

async function save(): Promise<void> {
  const current = config.value
  const patch = current === null ? null : proxyPatch(current, form.value, routes.value, filledRoutes())
  if (patch === null || saving.value || blockedReasons.value.length > 0)
    return

  // The route table is replaced, so a route both clients edited cannot carry both values.
  const clashes = current === null ? [] : routeConflicts(current.routes, routes.value, filledRoutes())
  if (clashes.length > 0) {
    saveMessage.value = null
    saveError.value = t('proxy.view.concurrentEdit', { ids: clashes.join(', ') })
    return
  }

  saving.value = true
  saveError.value = null
  saveMessage.value = null
  try {
    const saved = await api.patchProxy(patch)
    fetched.value = saved
    // Re-read the frame before re-filling the form, so the copy comes from what
    // was saved rather than from the frame that was still in flight.
    await control.refresh()
    saveMessage.value = t('proxy.view.settingsSaved')
    // Saved, but the engine refused it: the settings stay, and the reason must not read as success.
    if (saved.applyError !== undefined) {
      saveError.value = t('proxy.view.savedNotApplied', { error: saved.applyError })
      toasts.failure(t('proxy.view.savedNotAppliedToast'), saved.applyError)
    }
    else {
      toasts.success(t('proxy.view.settingsSavedToast'))
    }
    delete snapshots.listener
    delete snapshots.routes
    syncFromLive()
  }
  catch (caught) {
    saveError.value = errorMessage(caught)
  }
  finally {
    saving.value = false
  }
}

function discard(): void {
  saveError.value = null
  saveMessage.value = null
  delete snapshots.listener
  delete snapshots.routes
  syncFromLive()
}

function openAdd(): void {
  editing.value = null
  dialogOpen.value = true
}

function openEdit(route: RouteDraft): void {
  editing.value = route
  dialogOpen.value = true
}

/**
 * Matched by route `id`, not by the row's `key` — see `applyRouteDraft`.
 */
function applyRoute(next: RouteDraft): void {
  routes.value = applyRouteDraft(routes.value, editing.value, next)
  editing.value = null
}

function removeRoute(route: RouteDraft): void {
  routes.value = routes.value.filter(entry => entry.key !== route.key)
}

/**
 * Ask the CA again for one name. The engine restarts, which is what clears the
 * certificate it is holding — the page is unreachable for a moment.
 */
async function retryCertificate(route: RouteDraft): Promise<void> {
  busy.value = 'apply'
  try {
    fetched.value = await api.retryProxyCertificate(route.id)
    await control.refresh()
    toasts.success(t('proxy.view.retryAsked', { host: route.host }))
  }
  catch (caught) {
    toasts.failure(t('proxy.view.retryFailed'), errorMessage(caught))
  }
  finally {
    busy.value = null
  }
}

function toggleRoute(route: RouteDraft, enabled: boolean): void {
  route.enabled = enabled
}

async function applyCertificateView(next: ProxyView): Promise<void> {
  fetched.value = next
  // The frame is preferred over this fallback, so re-read it: a certificate is
  // not a settings write, and nothing else would push a fresh frame.
  await control.refresh()
}
</script>

<template>
  <div class="min-h-full">
    <div class="mx-auto w-full max-w-5xl px-4 pb-6 pt-5 sm:px-6">
      <PageHeader :title="t('proxy.view.title')" :description="t('proxy.view.description')" class="mb-5">
        <p class="mt-1 max-w-2xl text-2xs leading-4 text-faint">
          {{ t('proxy.view.dnsNote') }}
        </p>
      </PageHeader>

      <Notice v-if="loadError" tone="danger" :title="t('proxy.view.readFailed')" class="mb-4">
        {{ loadError }}
      </Notice>

      <Notice v-if="view === null && loadError === null" tone="info" class="mb-4">
        {{ t('proxy.view.reading') }}
      </Notice>

      <div v-if="view !== null" class="space-y-6">
        <EnginePanel :view="view" :busy="busy" @act="act" />

        <Notice v-if="actionError" tone="danger">
          {{ actionError }}
        </Notice>

        <ListenerPanel
          v-model:form="form"
          :engine-path="enginePath"
          :email-host="emailHost"
          :dns-accounts="view?.dnsAccounts ?? []"
          :pending="listenerPending"
          :run-pending="pendingPatch?.enabled !== undefined"
        />

        <RouteTable
          :routes="routes"
          :views="view.routes"
          :workspaces="workspaces"
          :http-port="view.config.httpPort"
          :https-port="view.config.httpsPort"
          :disabled="saving"
          :pending="routesPending"
          @add="openAdd"
          @edit="openEdit"
          @remove="removeRoute"
          @retry="retryCertificate"
          @toggle="toggleRoute"
        />

        <CertificatePanel
          :certificates="view.certificates"
          :disabled="saving"
          @changed="applyCertificateView"
        />
      </div>
    </div>

    <div v-if="view !== null" class="sticky bottom-0 z-30 border-t border-line bg-panel/95 backdrop-blur">
      <div class="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3 sm:px-6">
        <div class="min-w-0 flex-1">
          <p class="text-xs text-muted">
            <template v-if="changedCount > 0">
              <span class="font-mono tabular-nums text-ink">{{ changedCount }}</span>
              {{ tc('proxy.view.fieldChanged', changedCount) }}
            </template>
            <template v-else>
              {{ t('proxy.view.noChanges') }}
            </template>
          </p>
          <p v-if="blockedReasons.length > 0" class="mt-0.5 text-xs text-danger">
            {{ blockedReasons.join(' · ') }}
          </p>
          <p v-else-if="saveError" class="mt-0.5 text-xs text-danger">
            {{ saveError }}
          </p>
          <p v-else-if="saveMessage" class="mt-0.5 text-xs text-ok">
            {{ saveMessage }}
          </p>
        </div>
        <div class="flex shrink-0 items-center gap-2">
          <AppButton variant="ghost" :disabled="changedCount === 0 || saving" @click="discard">
            {{ t('proxy.view.discard') }}
          </AppButton>
          <AppButton
            variant="primary"
            :disabled="changedCount === 0 || blockedReasons.length > 0"
            :loading="saving"
            @click="save"
          >
            {{ t('proxy.view.save') }}
          </AppButton>
        </div>
      </div>
    </div>

    <Modal v-model:open="leaveOpen" :title="t('settings.shell.unsavedTitle')" :description="t('settings.shell.leaveDescription')">
      <p class="text-xs text-muted">
        <span class="font-mono tabular-nums text-ink">{{ changedCount }}</span>
        {{ tc('proxy.view.fieldChanged', changedCount) }}
      </p>
      <template #footer>
        <AppButton size="sm" variant="ghost" @click="leaveOpen = false">
          {{ t('settings.shell.stay') }}
        </AppButton>
        <AppButton size="sm" variant="danger" @click="leaveWithoutSaving">
          {{ t('settings.shell.leave') }}
        </AppButton>
      </template>
    </Modal>

    <RouteDialog
      v-model:open="dialogOpen"
      :draft="editing"
      :others="routes.filter(route => route.key !== editing?.key)"
      :workspaces="workspaces"
      :dns-accounts="view?.dnsAccounts ?? []"
      @save="applyRoute"
    />
  </div>
</template>
