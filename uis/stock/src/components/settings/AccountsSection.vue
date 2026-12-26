<script setup lang="ts">
import type { ServerMode } from '@shared/account-form'
import type { AccountRow } from '@shared/api-client'
import { grantableScopes, sameGrant, serverChoices, serverGrant, serverGrantLabel, serverGrantValid, serverModeOf, TEMPORARY_LENGTHS, temporaryPatch } from '@shared/account-form'
import { computed, onMounted, ref } from 'vue'
import ConfirmButton from '@/components/settings/ConfirmButton.vue'
import Notice from '@/components/settings/Notice.vue'
import AppButton from '@/components/ui/AppButton.vue'
import CopyButton from '@/components/ui/CopyButton.vue'
import FieldGroup from '@/components/ui/FieldGroup.vue'
import SegmentedControl from '@/components/ui/SegmentedControl.vue'
import TextField from '@/components/ui/TextField.vue'
import { t } from '@/i18n'
import * as api from '@/lib/api'
import { formatDateTime } from '@/lib/format'

/**
 * The panel's **accounts**: one credential signs in to the panel and authenticates the API. A
 * secret is shown exactly once, because only a hash is stored.
 * The panel refuses to revoke the account you are signed in as and the last one that can sign in;
 * each refusal is shown as the sentence it answers with.
 */
const props = withDefaults(defineProps<{
  /** The workspaces an account may be limited to. */
  workspaces?: ReadonlyArray<{ id: string, label: string }>
  /** Every declared server, with the workspace that declares it: an id is unique only inside one. */
  servers?: ReadonlyArray<{ workspaceId: string, id: string }>
}>(), { workspaces: () => [], servers: () => [] })

const accounts = ref<AccountRow[]>([])
const loading = ref(true)
const error = ref<string | null>(null)
const busy = ref(false)

/** One form for both: `creating` names a new account, `editing` the id of an existing one. */
const creating = ref(false)
const editing = ref<string | null>(null)
const id = ref('')
const label = ref('')
const scopes = ref<string[]>(['read'])
/** `every` sends no limit; `selected` sends `picked`. */
const workspaceMode = ref<'every' | 'selected'>('every')
const picked = ref<string[]>([])
/** The server grant, three ways and not two: absent is every server, `[]` is none, a list is those ids. */
const serverMode = ref<ServerMode>('every')
const serverPicked = ref<string[]>([])
/** Extra scopes for a while, on an existing account. */
const temporaryLength = ref<string>('0')
const temporaryScopes = ref<string[]>([])
/** The API's refusal for the open form (last account, own scopes, …), shown beside it. */
const formError = ref<string | null>(null)
/** The minted secret, held only while the dialog is open. */
const minted = ref<{ id: string, secret: string } | null>(null)

/**
 * The scopes a person may grant, with the copy for each. Which of them a **workspace limit cannot
 * narrow** comes from the panel's answer, not from a list here, so both UIs mark the same ones.
 */
const SCOPE_OPTIONS = [
  { value: 'read', label: t('settings.accounts.scopeRead'), hint: t('settings.accounts.scopeReadHint') },
  { value: 'logs', label: t('settings.accounts.scopeLogs'), hint: t('settings.accounts.scopeLogsHint') },
  { value: 'lifecycle', label: t('settings.accounts.scopeLifecycle'), hint: t('settings.accounts.scopeLifecycleHint') },
  { value: 'config', label: t('settings.accounts.scopeConfig'), hint: t('settings.accounts.scopeConfigHint') },
  { value: 'proxy', label: t('settings.accounts.scopeProxy'), hint: t('settings.accounts.scopeProxyHint') },
  { value: 'apps', label: t('settings.accounts.scopeApps'), hint: t('settings.accounts.scopeAppsHint') },
  { value: 'admin', label: t('settings.accounts.scopeAdmin'), hint: t('settings.accounts.scopeAdminHint') },
]

const panelWide = ref<Set<string>>(new Set())
/** An older panel has no `apps` scope and refuses it, so its catalogue decides. */
const hasAppsScope = ref(false)
const scopeOptions = computed(() => SCOPE_OPTIONS.filter(option => option.value !== 'apps' || hasAppsScope.value))

/** `admin*` — the asterisk the note below the list explains. */
function scopeMark(scope: string): string {
  return panelWide.value.has(scope) ? `${scope}*` : scope
}

async function refresh(): Promise<void> {
  try {
    const answer = await api.listAccounts()
    accounts.value = answer.accounts
    // A panel that predates the catalogue answers without it; the asterisk is then simply absent.
    panelWide.value = new Set((answer.scopes ?? []).filter(entry => !entry.workspaceLimited).map(entry => entry.scope))
    hasAppsScope.value = (answer.scopes ?? []).some(entry => entry.scope === 'apps')
    error.value = null
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    loading.value = false
  }
}

onMounted(refresh)

function toggleScope(value: string): void {
  scopes.value = scopes.value.includes(value)
    ? scopes.value.filter(scope => scope !== value)
    : [...scopes.value, value]
}

function toggleTemporary(value: string): void {
  temporaryScopes.value = temporaryScopes.value.includes(value)
    ? temporaryScopes.value.filter(scope => scope !== value)
    : [...temporaryScopes.value, value]
}

function togglePicked(value: string): void {
  picked.value = picked.value.includes(value) ? picked.value.filter(entry => entry !== value) : [...picked.value, value]
}

/** Every workspace the panel has, plus any id the account names that no longer exists. */
const workspaceChoices = computed(() => {
  const known = props.workspaces.map(workspace => ({ id: workspace.id, label: workspace.label }))
  const extra = picked.value.filter(entry => !known.some(workspace => workspace.id === entry)).map(entry => ({ id: entry, label: entry }))
  return [...known, ...extra]
})

function toggleServer(value: string): void {
  serverPicked.value = serverPicked.value.includes(value)
    ? serverPicked.value.filter(entry => entry !== value)
    : [...serverPicked.value, value]
}

function resetForm(): void {
  id.value = ''
  label.value = ''
  scopes.value = ['read']
  workspaceMode.value = 'every'
  picked.value = []
  serverMode.value = 'every'
  serverPicked.value = []
  temporaryLength.value = '0'
  temporaryScopes.value = []
  formError.value = null
}

function openCreate(): void {
  resetForm()
  editing.value = null
  creating.value = true
}

function openEdit(account: AccountRow): void {
  resetForm()
  creating.value = false
  editing.value = account.id
  label.value = account.label
  scopes.value = [...account.scopes]
  workspaceMode.value = account.workspaces === undefined ? 'every' : 'selected'
  picked.value = [...(account.workspaces ?? [])]
  serverMode.value = serverModeOf(account.servers)
  serverPicked.value = [...(account.servers ?? [])]
}

function closeForm(): void {
  creating.value = false
  editing.value = null
  formError.value = null
}

const workspaceLimit = computed<string[] | null>(() => (workspaceMode.value === 'every' ? null : picked.value))
/** The ids a grant may cover, one per id with all its workspaces. */
const serverOptions = computed(() => serverChoices(props.servers, workspaceLimit.value, serverPicked.value))
const limitValid = computed(() => workspaceMode.value === 'every' || picked.value.length > 0)
const serverLimit = computed<string[] | null>(() => serverGrant(serverMode.value, serverPicked.value))
const serverValid = computed(() => serverGrantValid(serverMode.value, serverPicked.value))
const temporaryOptions = computed(() => grantableScopes(scopeOptions.value.map(option => option.value), scopes.value))
const temporaryValid = computed(() => temporaryLength.value === '0' || temporaryOptions.value.some(scope => temporaryScopes.value.includes(scope)) || temporaryOptions.value.length === 0)
const canSave = computed(() => scopes.value.length > 0 && limitValid.value && temporaryValid.value)
const canCreate = computed(() => id.value.trim().length > 0 && canSave.value && serverValid.value)

async function saveEdit(): Promise<void> {
  const target = accounts.value.find(account => account.id === editing.value)
  if (target === undefined || !canSave.value || !serverValid.value)
    return
  busy.value = true
  formError.value = null
  try {
    const trimmed = label.value.trim()
    // Only what changed: a list is sent when a person touched it, never re-sent as a no-op write.
    const servers = serverLimit.value
    await api.updateAccount(target.id, {
      ...(trimmed.length > 0 && trimmed !== target.label ? { label: trimmed } : {}),
      scopes: scopes.value,
      workspaces: workspaceLimit.value,
      ...(sameGrant(target.servers, servers) ? {} : { servers }),
      ...temporaryPatch(temporaryLength.value, temporaryScopes.value, scopes.value),
    })
    closeForm()
    await refresh()
  }
  catch (caught) {
    formError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = false
  }
}

async function create(): Promise<void> {
  if (!canCreate.value)
    return
  busy.value = true
  formError.value = null
  try {
    const limit = workspaceLimit.value
    const granted = serverLimit.value
    const created = await api.createAccount({
      id: id.value.trim(),
      ...(label.value.trim().length === 0 ? {} : { label: label.value.trim() }),
      scopes: scopes.value,
      ...(limit === null ? {} : { workspaces: limit }),
      ...(granted === null ? {} : { servers: granted }),
    })
    // Held only while this dialog is open: the panel cannot show it again.
    minted.value = { id: created.account.id, secret: created.secret }
    closeForm()
    resetForm()
    await refresh()
  }
  catch (caught) {
    formError.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = false
  }
}

/** The grant as one cell: every server, none, or the names it may act on. */
function serverCell(account: AccountRow): string {
  return serverGrantLabel(account.servers, { every: t('settings.accounts.serverEvery'), none: t('settings.accounts.serverNone') })
}

async function endTemporary(account: AccountRow): Promise<void> {
  busy.value = true
  error.value = null
  try {
    await api.updateAccount(account.id, { temporary: null })
    await refresh()
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = false
  }
}

async function revoke(account: AccountRow): Promise<void> {
  busy.value = true
  error.value = null
  try {
    await api.revokeAccount(account.id)
    await refresh()
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = false
  }
}

async function toggleEnabled(account: AccountRow): Promise<void> {
  busy.value = true
  error.value = null
  try {
    await api.updateAccount(account.id, { enabled: !account.enabled })
    await refresh()
  }
  catch (caught) {
    error.value = caught instanceof Error ? caught.message : String(caught)
  }
  finally {
    busy.value = false
  }
}

/** ISO in the host's timezone, like every other date in the panel; never the browser's locale. */
function when(ms: number | undefined): string {
  if (ms === undefined)
    return t('settings.accounts.neverUsed')
  return formatDateTime(ms)
}
</script>

<template>
  <FieldGroup
    :title="t('settings.accounts.title')"
    :description="t('settings.accounts.description')"
    :columns="2"
  >
    <div class="sm:col-span-2">
      <Notice v-if="minted !== null" tone="warn" :title="t('settings.accounts.shownOnce')">
        <p class="mt-1 text-2xs text-muted">
          {{ t('settings.accounts.shownOnceDetail', { id: minted.id }) }}
        </p>
        <div class="mt-1 flex min-w-0 items-center gap-1.5 rounded-control border border-line bg-page/60 px-2.5 py-1.5">
          <code class="min-w-0 flex-1 truncate font-mono text-xs">{{ minted.secret }}</code>
          <CopyButton :value="minted.secret" />
        </div>
        <!-- The header a script sends. Split so the untranslated protocol prefix is not read as copy. -->
        <p class="mt-1 text-2xs text-faint">
          <code class="font-mono">Authorization: Bearer {{ minted.id }}:{{ minted.secret }}</code>
        </p>
        <div class="mt-2">
          <AppButton size="xs" variant="ghost" @click="minted = null">
            {{ t('common.close') }}
          </AppButton>
        </div>
      </Notice>

      <p v-if="loading" class="text-xs text-muted">
        {{ t('settings.accounts.loading') }}
      </p>
      <!-- The table scrolls in its own box, so its actions stay reachable on a phone. -->
      <div v-else-if="accounts.length > 0" class="overflow-x-auto scroll-hint-x">
        <table class="w-full text-left text-xs">
          <thead>
            <tr class="border-b border-line-soft text-2xs text-faint">
              <th class="py-1.5 pr-2 font-medium">
                {{ t('settings.accounts.id') }}
              </th>
              <th class="py-1.5 pr-2 font-medium">
                {{ t('settings.accounts.scopes') }}
              </th>
              <th class="py-1.5 pr-2 font-medium">
                {{ t('settings.accounts.workspaces') }}
              </th>
              <th class="py-1.5 pr-2 font-medium">
                {{ t('settings.accounts.servers') }}
              </th>
              <th class="py-1.5 pr-2 font-medium" :title="t('settings.accounts.lastUsedHint')">
                {{ t('settings.accounts.lastUsed') }}
              </th>
              <th class="py-1.5 font-medium">
                <span class="sr-only">{{ t('settings.accounts.actions') }}</span>
              </th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="account in accounts" :key="account.id" class="border-b border-line-soft/60">
              <td class="py-1.5 pr-2">
                <span class="font-mono">{{ account.id }}</span>
                <span v-if="account.label !== account.id" class="ml-1.5 text-faint">{{ account.label }}</span>
                <span v-if="account.isDefault" class="ml-1.5 rounded-full bg-warn-soft px-1.5 py-px text-2xs text-warn">
                  {{ t('settings.accounts.firstRun') }}
                </span>
                <span v-if="!account.enabled" class="ml-1.5 rounded-full bg-line px-1.5 py-px text-2xs text-muted">
                  {{ t('settings.accounts.disabled') }}
                </span>
                <span v-if="account.twoStep" class="ml-1.5 rounded-full bg-ok-soft px-1.5 py-px text-2xs text-ok">
                  {{ t('settings.twoStep.badge') }}
                </span>
              </td>
              <td class="py-1.5 pr-2 font-mono text-2xs">
                {{ account.scopes.map(scopeMark).join(', ') }}
                <span v-if="account.temporary !== undefined" class="mt-0.5 flex items-center gap-1.5 font-sans text-warn">
                  {{ t('settings.accounts.temporaryUntil', { scopes: account.temporary.scopes.map(scopeMark).join(', '), time: formatDateTime(account.temporary.until) }) }}
                  <AppButton size="xs" variant="ghost" :disabled="busy" @click="endTemporary(account)">
                    {{ t('settings.accounts.temporaryEnd') }}
                  </AppButton>
                </span>
              </td>
              <td class="py-1.5 pr-2 text-2xs">
                {{ account.workspaces === undefined ? t('settings.accounts.allWorkspaces') : account.workspaces.join(', ') }}
              </td>
              <td class="py-1.5 pr-2 text-2xs">
                {{ serverCell(account) }}
              </td>
              <td class="py-1.5 pr-2 text-2xs text-faint">
                {{ when(account.lastUsedAt) }}
              </td>
              <td class="py-1.5 text-right">
                <div class="flex justify-end gap-1">
                  <AppButton size="xs" variant="ghost" :disabled="busy" @click="openEdit(account)">
                    {{ t('common.edit') }}
                  </AppButton>
                  <!--
                    Disabling ends that account's sessions, so it confirms; **enabling** needs no
                    ceremony.
                  -->
                  <ConfirmButton
                    v-if="account.enabled"
                    :label="t('settings.accounts.disable')"
                    :confirm-label="t('settings.accounts.disable')"
                    :title="t('settings.accounts.disableTitle')"
                    :hint="t('settings.accounts.disableHint')"
                    variant="ghost"
                    size="xs"
                    :disabled="busy"
                    @confirm="toggleEnabled(account)"
                  />
                  <AppButton v-else size="xs" variant="ghost" :disabled="busy" @click="toggleEnabled(account)">
                    {{ t('settings.accounts.enable') }}
                  </AppButton>
                  <ConfirmButton
                    :label="t('settings.accounts.revoke')"
                    :confirm-label="t('settings.accounts.revoke')"
                    :title="t('settings.accounts.revokeTitle')"
                    :hint="t('settings.accounts.revokeHint')"
                    variant="ghost"
                    size="xs"
                    :disabled="busy"
                    @confirm="revoke(account)"
                  />
                </div>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
      <p v-else class="text-xs text-muted">
        {{ t('settings.accounts.empty') }}
      </p>
      <!-- The table marks those scopes too, so the note cannot live only in the form. -->
      <p v-if="panelWide.size > 0 && accounts.length > 0 && !creating && editing === null" class="mt-1.5 text-2xs leading-4 text-faint">
        {{ t('settings.accounts.panelWideNote') }}
      </p>

      <div v-if="creating || editing !== null" class="mt-3 space-y-2 rounded-control border border-line-soft p-2.5">
        <p v-if="editing !== null" class="text-xs font-semibold text-ink">
          {{ t('settings.accounts.editTitle', { id: editing }) }}
        </p>
        <TextField v-if="creating" v-model="id" :label="t('settings.accounts.id')" :placeholder="t('settings.accounts.idPlaceholder')" :hint="t('settings.accounts.idHint')" />
        <TextField v-model="label" :label="t('settings.accounts.label')" :placeholder="t('settings.accounts.labelPlaceholder')" />
        <div>
          <p class="mb-1 text-2xs font-medium text-muted">
            {{ t('settings.accounts.scopes') }}
          </p>
          <div class="flex flex-col gap-1.5">
            <label v-for="option in scopeOptions" :key="option.value" class="flex cursor-pointer items-start gap-2 text-2xs">
              <input
                type="checkbox"
                :checked="scopes.includes(option.value)"
                class="mt-0.5"
                @change="toggleScope(option.value)"
              >
              <span>
                <span class="font-mono text-ink">{{ scopeMark(option.value) }}</span>
                <span class="text-faint"> — {{ option.hint }}</span>
              </span>
            </label>
          </div>
          <p v-if="panelWide.size > 0" class="mt-1.5 text-2xs leading-4 text-faint">
            {{ t('settings.accounts.panelWideNote') }}
          </p>
        </div>
        <div class="flex flex-col gap-1.5">
          <p class="text-2xs font-medium text-muted">
            {{ t('settings.accounts.workspaceLimit') }}
          </p>
          <SegmentedControl
            v-model="workspaceMode"
            class="self-start"
            :label="t('settings.accounts.workspaceLimit')"
            :options="[
              { value: 'every', label: t('settings.accounts.workspaceEvery') },
              { value: 'selected', label: t('settings.accounts.workspaceSelected') },
            ]"
          />
          <div v-if="workspaceMode === 'selected'" class="flex flex-wrap gap-x-3 gap-y-1">
            <label v-for="workspace in workspaceChoices" :key="workspace.id" class="flex cursor-pointer items-center gap-1.5 text-2xs">
              <input type="checkbox" :checked="picked.includes(workspace.id)" @change="togglePicked(workspace.id)">
              <span class="text-ink">{{ workspace.label }}</span>
              <span v-if="workspace.label !== workspace.id" class="font-mono text-faint">{{ workspace.id }}</span>
            </label>
          </div>
          <p v-if="!limitValid" class="text-2xs text-warn">
            {{ t('settings.accounts.workspacePickOne') }}
          </p>
        </div>
        <div class="flex flex-col gap-1.5">
          <p class="text-2xs font-medium text-muted">
            {{ t('settings.accounts.servers') }}
          </p>
          <SegmentedControl
            v-model="serverMode"
            class="self-start"
            :label="t('settings.accounts.servers')"
            :options="[
              { value: 'every', label: t('settings.accounts.serverEvery') },
              { value: 'selected', label: t('settings.accounts.workspaceSelected') },
              { value: 'none', label: t('settings.accounts.serverNone') },
            ]"
          />
          <div v-if="serverMode === 'selected'" class="flex flex-wrap gap-x-3 gap-y-1">
            <label v-for="server in serverOptions" :key="server.id" class="flex cursor-pointer items-center gap-1.5 text-2xs">
              <input type="checkbox" :checked="serverPicked.includes(server.id)" @change="toggleServer(server.id)">
              <span class="text-ink">{{ server.id }}</span>
              <span v-if="server.workspaces.length > 0" class="font-mono text-faint">{{ server.workspaces.join(', ') }}</span>
            </label>
          </div>
          <p v-if="serverMode === 'selected' && !serverValid" class="text-2xs text-warn">
            {{ t('settings.accounts.serverPickOne') }}
          </p>
          <p class="text-2xs leading-4 text-faint">
            {{ t('settings.accounts.serverHint') }}
          </p>
        </div>
        <div v-if="editing !== null && temporaryOptions.length > 0" class="flex flex-col gap-1.5">
          <p class="text-2xs font-medium text-muted">
            {{ t('settings.accounts.temporary') }}
          </p>
          <SegmentedControl
            v-model="temporaryLength"
            class="self-start"
            :label="t('settings.accounts.temporary')"
            :options="TEMPORARY_LENGTHS.map(length => ({ value: length, label: length === '0' ? t('settings.accounts.temporaryNone') : t('settings.accounts.temporaryHours', { hours: Number(length) / 60 }) }))"
          />
          <div v-if="temporaryLength !== '0'" class="flex flex-wrap gap-x-3 gap-y-1">
            <label v-for="scope in temporaryOptions" :key="scope" class="flex cursor-pointer items-center gap-1.5 text-2xs">
              <input type="checkbox" :checked="temporaryScopes.includes(scope)" @change="toggleTemporary(scope)">
              <span class="font-mono text-ink">{{ scopeMark(scope) }}</span>
            </label>
          </div>
          <p v-if="!temporaryValid" class="text-2xs text-warn">
            {{ t('settings.accounts.temporaryPickOne') }}
          </p>
          <p class="text-2xs leading-4 text-faint">
            {{ t('settings.accounts.temporaryHint') }}
          </p>
        </div>
        <p v-if="formError" class="text-2xs text-danger" role="alert">
          {{ formError }}
        </p>
        <div class="flex gap-1.5">
          <AppButton v-if="creating" size="xs" variant="primary" :loading="busy" :disabled="!canCreate" @click="create">
            {{ t('settings.accounts.create') }}
          </AppButton>
          <AppButton v-else size="xs" variant="primary" :loading="busy" :disabled="!canSave" @click="saveEdit">
            {{ t('settings.accounts.save') }}
          </AppButton>
          <AppButton size="xs" variant="ghost" @click="closeForm">
            {{ t('common.cancel') }}
          </AppButton>
        </div>
      </div>
      <div v-else class="mt-3">
        <AppButton size="xs" variant="secondary" @click="openCreate">
          {{ t('settings.accounts.create') }}
        </AppButton>
      </div>

      <p v-if="error" class="mt-1 text-2xs text-danger">
        {{ error }}
      </p>
    </div>
  </FieldGroup>
</template>
