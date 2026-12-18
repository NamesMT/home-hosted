<script setup lang="ts">
import type { ServerMode } from '@shared/account-form'
import type { AccountRow } from '@shared/api-client'
import { sameGrant, serverChoices, serverGrant, serverGrantLabel, serverGrantValid, serverModeOf } from '@shared/account-form'
import { computed, onMounted, ref } from 'vue'
import ConfirmButton from '@/components/ConfirmButton.vue'
import SegmentedControl from '@/components/SegmentedControl.vue'
import * as api from '@/lib/api'
import { formatDateTime } from '@/lib/format'

/**
 * The panel's accounts: one credential signs in to the panel and authenticates the API.
 *
 * This replaced the password block and the token table. A row is one account — id, scopes, whether
 * it is disabled, where it may act — and creating one shows its secret exactly once, because only a
 * hash is stored.
 *
 * Two refusals make the page safe, and both come back as a sentence: you cannot revoke the account
 * you are signed in as, and you cannot revoke the last one that can sign in.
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
const workspaceMode = ref<string>('every')
const picked = ref<string[]>([])
/** absent is every server, `[]` is none, a list is those ids. */
const serverMode = ref<ServerMode>('every')
const serverPicked = ref<string[]>([])
/** The API's refusal for the open form (last account, own scopes, …), shown beside it. */
const formError = ref<string | null>(null)
const minted = ref<{ id: string, secret: string } | null>(null)

const SCOPE_HINTS: Record<string, string> = {
  read: 'every GET — state, metrics, config',
  logs: 'what the servers and jobs print',
  lifecycle: 'start, stop, restart, free a port, clear logs',
  config: 'server, workspace and settings writes, and backups',
  proxy: 'add routes, run the engine and manage certificates',
  admin: 'everything, including managing accounts',
}

/**
 * The scopes a workspace limit cannot narrow, from the panel's own answer.
 *
 * `proxy` and `admin` act on the whole panel, so granting either grants everything — a person who
 * typed a workspace limit and ticked `admin` has been told something untrue until now. The panel
 * publishes which scopes those are (`scopes` on the accounts answer) so both UIs mark them the same
 * way rather than each keeping its own list.
 */
const panelWide = ref<Set<string>>(new Set())

/** `admin*` — the mark the note under the list explains. */
function scopeMark(scope: string): string {
  return panelWide.value.has(scope) ? `${scope}*` : scope
}

async function refresh(): Promise<void> {
  try {
    const answer = await api.listAccounts()
    accounts.value = answer.accounts
    panelWide.value = new Set((answer.scopes ?? []).filter(entry => !entry.workspaceLimited).map(entry => entry.scope))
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

function togglePicked(value: string): void {
  picked.value = picked.value.includes(value) ? picked.value.filter(entry => entry !== value) : [...picked.value, value]
}

/** Every workspace the panel has, plus any id the account names that no longer exists. */
const workspaceChoices = computed(() => {
  const known = props.workspaces.map(workspace => ({ id: workspace.id, label: workspace.label }))
  const extra = picked.value.filter(entry => !known.some(workspace => workspace.id === entry)).map(entry => ({ id: entry, label: entry }))
  return [...known, ...extra]
})

function resetForm(): void {
  id.value = ''
  label.value = ''
  scopes.value = ['read']
  workspaceMode.value = 'every'
  picked.value = []
  serverMode.value = 'every'
  serverPicked.value = []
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
const limitValid = computed(() => workspaceMode.value === 'every' || picked.value.length > 0)
const serverValid = computed(() => serverGrantValid(serverMode.value, serverPicked.value))
/** The ids a grant may cover, grouped the way the guard compares them: one per id, all its workspaces. */
const serverOptions = computed(() => serverChoices(props.servers, workspaceLimit.value, serverPicked.value))
const canSave = computed(() => scopes.value.length > 0 && limitValid.value && serverValid.value)
const canCreate = computed(() => id.value.trim().length > 0 && canSave.value)

function toggleServer(id: string): void {
  serverPicked.value = serverPicked.value.includes(id) ? serverPicked.value.filter(entry => entry !== id) : [...serverPicked.value, id]
}

async function saveEdit(): Promise<void> {
  const target = accounts.value.find(account => account.id === editing.value)
  if (target === undefined || !canSave.value)
    return
  busy.value = true
  formError.value = null
  try {
    const trimmed = label.value.trim()
    const grant = serverGrant(serverMode.value, serverPicked.value)
    await api.updateAccount(target.id, {
      ...(trimmed.length > 0 && trimmed !== target.label ? { label: trimmed } : {}),
      scopes: scopes.value,
      workspaces: workspaceLimit.value,
      ...(sameGrant(target.servers, grant) ? {} : { servers: grant }),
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
    const granted = serverGrant(serverMode.value, serverPicked.value)
    const created = await api.createAccount({
      id: id.value.trim(),
      ...(label.value.trim().length === 0 ? {} : { label: label.value.trim() }),
      scopes: scopes.value,
      ...(limit === null ? {} : { workspaces: limit }),
      ...(granted === null ? {} : { servers: granted }),
    })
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

/** The shared spelling: `YYYY-MM-DD HH:MM:SS`, like every other timestamp in the panel. */
function when(ms: number | undefined): string {
  if (ms === undefined)
    return 'never used'
  return formatDateTime(ms)
}

const scopeKeys = computed(() => Object.keys(SCOPE_HINTS))
</script>

<template>
  <div class="group">
    <h4 class="group__title">
      accounts
    </h4>
    <p class="faint" style="font-size: 11px">
      one account signs in to the panel and authenticates the API. A secret is shown once — only a
      hash is stored.
    </p>

    <div v-if="minted" class="note">
      <p class="field__label">
        new secret — copy it now, it is shown once
      </p>
      <input :value="minted.secret" readonly spellcheck="false" aria-label="the new secret — copy it now, it is shown once" @focus="($event.target as HTMLInputElement).select()">
      <p class="faint mono" style="font-size: 11px">
        Authorization: Bearer {{ minted.id }}:{{ minted.secret }}
      </p>
      <div class="actions">
        <button type="button" class="btn btn--sm" @click="minted = null">
          done
        </button>
      </div>
    </div>

    <p v-if="loading" class="faint" style="font-size: 11px">
      loading…
    </p>
    <!--
      Wrapped in `.tblwrap` like every other table in this UI. Without it the table is 605 px wide in a
      296 px box at a phone viewport and the page scrolls sideways, with the action buttons off-screen —
      measured at 390 px and 320 px. `.tblwrap` is what gives the scroller its edge hint.
    -->
    <div v-else-if="accounts.length" class="tblwrap">
      <table class="tbl">
        <thead>
          <tr>
            <th class="tbl__keep">
              id
            </th>
            <th>scopes</th>
            <th>workspaces</th>
            <th title="which servers it may start, stop or restart">
              servers
            </th>
            <th title="the latest sign-in or API request made with this account">
              last used
            </th>
            <th class="tbl__actions">
              <span class="sr-only">actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="account in accounts" :key="account.id">
            <td class="tbl__keep">
              <span class="mono">{{ account.id }}</span>
              <span v-if="account.label !== account.id" class="faint label">{{ account.label }}</span>
              <span v-if="account.isDefault" class="chip chip--warn">first-run</span>
              <span v-if="!account.enabled" class="chip">disabled</span>
            </td>
            <td class="mono">
              {{ account.scopes.map(scopeMark).join(', ') }}
            </td>
            <td>{{ account.workspaces === undefined ? 'every workspace' : account.workspaces.join(', ') }}</td>
            <td>{{ serverGrantLabel(account.servers, { every: 'every server', none: 'no server' }) }}</td>
            <td class="faint">
              {{ when(account.lastUsedAt) }}
            </td>
            <td class="tbl__actions">
              <span class="actions">
                <button type="button" class="btn btn--sm btn--ghost" :disabled="busy" @click="openEdit(account)">
                  edit
                </button>
                <!-- Disabling ends that account's sessions, so it confirms; enabling does not. -->
                <ConfirmButton
                  v-if="account.enabled"
                  label="disable"
                  confirm-label="confirm disable"
                  tone="danger"
                  title="Disable this account?"
                  hint="Its sessions end immediately and its secret stops working until you enable it again."
                  :disabled="busy"
                  @confirm="toggleEnabled(account)"
                />
                <button v-else type="button" class="btn btn--sm btn--ghost" :disabled="busy" @click="toggleEnabled(account)">
                  enable
                </button>
                <ConfirmButton
                  label="revoke"
                  confirm-label="confirm revoke"
                  tone="danger"
                  title="Revoke this account?"
                  hint="Its sessions end immediately and the secret stops working. This cannot be undone."
                  :disabled="busy"
                  @confirm="revoke(account)"
                />
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
    <p v-else class="faint" style="font-size: 11px">
      no accounts yet
    </p>

    <div v-if="creating || editing !== null" class="group">
      <p v-if="editing !== null" class="group__title">
        edit {{ editing }}
      </p>
      <label v-if="creating" class="field">
        <span class="field__label">account id</span>
        <input v-model="id" placeholder="admin" autocapitalize="none" spellcheck="false" aria-label="account id">
        <span class="field__hint">lowercase letters, digits, - and _, at most 40 characters — this is what you type to sign in</span>
      </label>
      <label class="field">
        <span class="field__label">label</span>
        <input v-model="label" placeholder="the deploy bot">
      </label>
      <div class="field">
        <span class="field__label">scopes</span>
        <label v-for="scope in scopeKeys" :key="scope" class="field field--check">
          <input type="checkbox" :checked="scopes.includes(scope)" @change="toggleScope(scope)">
          <span class="field__label">
            <span class="mono">{{ scopeMark(scope) }}</span>
            <em class="dim label">— {{ SCOPE_HINTS[scope] }}</em>
          </span>
        </label>
        <p v-if="panelWide.size > 0" class="faint" style="font-size: 11px">
          *: this scope is always panel-wide — a workspace limit cannot narrow it
        </p>
      </div>
      <div class="field">
        <span class="field__label">workspaces</span>
        <SegmentedControl
          v-model="workspaceMode"
          label="workspaces"
          :options="[{ value: 'every', label: 'every workspace' }, { value: 'selected', label: 'only these' }]"
        />
        <template v-if="workspaceMode === 'selected'">
          <label v-for="workspace in workspaceChoices" :key="workspace.id" class="field field--check">
            <input type="checkbox" :checked="picked.includes(workspace.id)" @change="togglePicked(workspace.id)">
            <span class="field__label">{{ workspace.label }} <span v-if="workspace.label !== workspace.id" class="mono faint">{{ workspace.id }}</span></span>
          </label>
        </template>
        <span v-if="!limitValid" class="field__hint warn">pick at least one workspace, or choose every workspace</span>
      </div>
      <div class="field">
        <span class="field__label">servers</span>
        <SegmentedControl
          v-model="serverMode"
          label="servers"
          :options="[{ value: 'every', label: 'every server' }, { value: 'selected', label: 'only these' }, { value: 'none', label: 'no server' }]"
        />
        <template v-if="serverMode === 'selected'">
          <label v-for="server in serverOptions" :key="server.id" class="field field--check">
            <input type="checkbox" :checked="serverPicked.includes(server.id)" @change="toggleServer(server.id)">
            <span class="field__label">{{ server.id }} <span v-if="server.workspaces.length > 0" class="mono faint">{{ server.workspaces.join(', ') }}</span></span>
          </label>
        </template>
        <span v-if="serverMode === 'selected' && !serverValid" class="field__hint warn">pick at least one server, or choose every server</span>
        <span class="field__hint">limits start, stop and restart only — reads stay open on every server, and an id applies in every workspace this account may use</span>
      </div>
      <p v-if="formError" class="note note--error" role="alert">
        {{ formError }}
      </p>
      <div class="actions">
        <button type="button" class="btn btn--sm" @click="closeForm">
          cancel
        </button>
        <button v-if="creating" type="button" class="btn btn--sm btn--primary" :disabled="busy || !canCreate" @click="create">
          create account
        </button>
        <button v-else type="button" class="btn btn--sm btn--primary" :disabled="busy || !canSave" @click="saveEdit">
          save account
        </button>
      </div>
    </div>
    <div v-else class="actions">
      <button type="button" class="btn btn--sm" @click="openCreate">
        create account
      </button>
    </div>

    <p v-if="error" class="note note--error">
      {{ error }}
    </p>
  </div>
</template>
