<script setup lang="ts">
import type { ProxyRouteView } from '@shared/contracts'
import type { ProxyWorkspace, RouteDraft } from '@/lib/proxy'
import { Pencil, Plus, Trash2, Waypoints } from '@lucide/vue'
import { accessSummary } from '@shared/proxy-access'
import { computed } from 'vue'
import RetryCertificateButton from '@/components/proxy/RetryCertificateButton.vue'
import Notice from '@/components/settings/Notice.vue'
import AppButton from '@/components/ui/AppButton.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import ToggleSwitch from '@/components/ui/ToggleSwitch.vue'
import ToneBadge from '@/components/ui/ToneBadge.vue'
import { t } from '@/i18n'
import { retryInLabel, ROUTE_STATUS_META, routeCertificate, routeUrl, targetSummary, tlsSummary } from '@/lib/proxy'

/**
 * The route table. Rows are a draft: the whole list is written by the page's
 * Save, which is why removing one is a plain button and not a confirmation.
 */
const props = defineProps<{
  routes: RouteDraft[]
  /** Live state per saved route; a draft that was never saved has none. */
  views: ProxyRouteView[]
  workspaces: ProxyWorkspace[]
  /** Where the engine listens, so a hostname can be opened where it really answers. */
  httpPort: number
  httpsPort: number
  disabled: boolean
  /** The table holds edits only Save applies. */
  pending?: boolean
}>()

const emit = defineEmits<{
  add: []
  edit: [route: RouteDraft]
  remove: [route: RouteDraft]
  retry: [route: RouteDraft]
  toggle: [route: RouteDraft, enabled: boolean]
}>()

/**
 * Only the fallback is worth forcing: the CA refused, the engine is serving its own
 * CA, and the next automatic attempt is hours away. A `pending` name is still being
 * worked on, so offering a restart there would only interrupt the engine mid-ACME.
 */
function forceable(state: string | undefined): boolean {
  return state === 'fallback'
}

const rows = computed(() => props.routes.map((route) => {
  const view = props.views.find(entry => entry.route.id === route.id) ?? null
  return {
    route,
    view,
    meta: view === null ? null : ROUTE_STATUS_META[view.status],
    target: targetSummary(route, props.workspaces),
    opensFor: accessSummary(route.access, t('proxy.routes.signedIn')),
    tls: tlsSummary(route),
    certificate: view === null ? null : routeCertificate(view),
    url: routeUrl(route, props.httpPort, props.httpsPort),
  }
}))

const problems = computed(() => rows.value.filter(row => row.view?.status === 'error'))
</script>

<template>
  <FieldGroup
    :title="t('proxy.routes.title')"
    :description="t('proxy.routes.description')"
  >
    <template #actions>
      <ToneBadge v-if="props.pending" tone="warn" dot>
        {{ t('proxy.listener.pendingSave') }}
      </ToneBadge>
      <AppButton size="xs" variant="secondary" :disabled="props.disabled" @click="emit('add')">
        <Plus class="size-3.5" />
        {{ t('proxy.routes.add') }}
      </AppButton>
    </template>

    <div v-if="problems.length > 0" class="sm:col-span-2">
      <Notice tone="danger" :title="t('proxy.routes.cannotSaveTitle')">
        <ul class="list-disc space-y-0.5 pl-4">
          <li v-for="problem in problems" :key="problem.route.id">
            {{ problem.view?.message ?? t('proxy.routes.cannotRoute', { host: problem.route.host }) }}
          </li>
        </ul>
      </Notice>
    </div>

    <div v-if="rows.length === 0" class="sm:col-span-2">
      <EmptyState
        compact
        :title="t('proxy.routes.emptyTitle')"
        :description="t('proxy.routes.emptyDescription')"
      >
        <template #icon>
          <Waypoints class="size-5" />
        </template>
        <template #action>
          <AppButton variant="primary" :disabled="props.disabled" @click="emit('add')">
            {{ t('proxy.routes.addFirst') }}
          </AppButton>
        </template>
      </EmptyState>
    </div>

    <div v-else class="overflow-x-auto scroll-hint-x sm:col-span-2">
      <table class="w-full text-left text-xs">
        <thead>
          <tr class="text-2xs text-faint">
            <th class="py-1 pr-3 font-medium">
              {{ t('proxy.routes.columnHostname') }}
            </th>
            <th class="py-1 pr-3 font-medium">
              {{ t('proxy.routes.columnTarget') }}
            </th>
            <th class="py-1 pr-3 font-medium">
              {{ t('proxy.routes.columnUpstream') }}
            </th>
            <th class="py-1 pr-3 font-medium">
              {{ t('proxy.routes.columnTls') }}
            </th>
            <th class="py-1 pr-3 font-medium">
              {{ t('proxy.routes.columnState') }}
            </th>
            <th class="py-1 pr-3 font-medium">
              {{ t('proxy.routes.columnOn') }}
            </th>
            <th class="py-1 font-medium">
              <span class="sr-only">{{ t('common.actions') }}</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.route.key" class="border-t border-line-soft align-top">
            <td class="py-1.5 pr-3">
              <p class="font-mono text-xs text-ink">
                <!-- Plain text until hovered: the list stays a table of names, but a live
                     route can be opened where it answers. -->
                <a
                  v-if="row.url !== null && row.route.enabled"
                  :href="row.url"
                  target="_blank"
                  rel="noopener noreferrer"
                  class="transition-colors duration-150 hover:text-accent hover:underline"
                  :title="t('proxy.routes.openInTab', { url: row.url })"
                >{{ row.route.host }}</a>
                <template v-else>
                  {{ row.route.host.trim().length > 0 ? row.route.host : t('proxy.routes.noHostname') }}
                </template>
                <span v-if="row.route.path.length > 0" class="text-accent">{{ row.route.path }}</span>
              </p>
              <p class="font-mono text-2xs text-faint">
                {{ row.route.id }}
              </p>
            </td>
            <td class="py-1.5 pr-3 text-2xs text-muted">
              {{ row.target }}
              <p v-if="row.opensFor !== null" class="mt-0.5 text-faint">
                {{ t('proxy.routes.opensFor', { who: row.opensFor }) }}
              </p>
            </td>
            <td class="py-1.5 pr-3 font-mono text-2xs text-muted">
              {{ row.view?.upstream ?? '—' }}
            </td>
            <td class="py-1.5 pr-3 text-2xs text-muted">
              {{ row.tls }}
              <div v-if="row.certificate" class="mt-0.5">
                <ToneBadge :tone="row.certificate.tone" dot>
                  {{ t(row.certificate.labelKey) }}
                </ToneBadge>
                <p
                  v-if="row.certificate.message"
                  class="mt-0.5 text-2xs"
                  :class="row.certificate.tone === 'danger' ? 'text-danger' : 'text-faint'"
                >
                  {{ row.certificate.message }}
                </p>
                <div v-if="forceable(row.view?.certificate?.state)" class="mt-1">
                  <RetryCertificateButton
                    :host="row.route.host"
                    :retry-in="retryInLabel(row.certificate?.retryInMinutes ?? null)"
                    :busy="props.disabled"
                    @confirm="emit('retry', row.route)"
                  />
                </div>
              </div>
            </td>
            <td class="py-1.5 pr-3">
              <ToneBadge v-if="row.meta" :tone="row.meta.tone" dot>
                {{ t(row.meta.labelKey) }}
              </ToneBadge>
              <ToneBadge v-else tone="info" dot>
                {{ t('proxy.status.unapplied') }}
              </ToneBadge>
              <p
                v-if="row.view?.message"
                class="mt-0.5 text-2xs"
                :class="row.view.status === 'error' ? 'text-danger' : 'text-warn'"
              >
                {{ row.view.message }}
              </p>
            </td>
            <td class="py-1.5 pr-3">
              <ToggleSwitch
                :model-value="row.route.enabled"
                :label="t('proxy.routes.toggle', { name: row.route.host || row.route.id })"
                sr-only
                :disabled="props.disabled"
                @update:model-value="value => emit('toggle', row.route, value)"
              />
            </td>
            <td class="py-1.5">
              <span class="flex items-center justify-end gap-1">
                <AppButton size="xs" variant="ghost" :disabled="props.disabled" :aria-label="t('proxy.routes.edit', { name: row.route.host || row.route.id })" @click="emit('edit', row.route)">
                  <Pencil class="size-3.5" />
                </AppButton>
                <AppButton size="xs" variant="danger-ghost" :disabled="props.disabled" :aria-label="t('proxy.routes.remove', { name: row.route.host || row.route.id })" @click="emit('remove', row.route)">
                  <Trash2 class="size-3.5" />
                </AppButton>
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </FieldGroup>
</template>
