/** The panel API calls both UIs make, with the helpers they build on. Imports nothing upward (no Vue). */
import type { AppState, AuditEntry, BackupSelection, ConfigChange, ConfigUndone, DdnsConfig, DdnsView, DeployHook, DeployResponse, FreePortResult, JobCreate, JobEntryView, JobLogView, JobPatch, JobRun, JobRunDetail, JobRunStarted, JobsList, LogHistoryView, LogServerView, ProxyPatch, ProxyView, RestorePlan, ServerCreate, ServerPatch, ServerUsage, ServerView, SessionView, SettingsPatch, SettingsSaved, SettingsView, TwoStepSetup, UiStatus, WorkspaceCreate, WorkspaceSettingsPatch, WorkspaceSettingsView, WorkspaceView, WslTemperatureStatus } from './contracts'
import { type } from 'arktype'
import { accountCreateSchema, accountPatchSchema, accountSecretSchema, backupSelectionSchema, ddnsViewSchema, freePortResultSchema, logHistoryViewSchema, loginSchema, logServersViewSchema, proxyCertificateUploadSchema, proxyPatchSchema, proxyViewSchema, serverUsageSchema, settingsPatchSchema, settingsSavedSchema, tlsReviewResponseSchema, tlsUploadSchema, workspaceCreateSchema, workspaceRenameSchema, workspaceSettingsPatchSchema, workspaceSettingsViewSchema, workspaceViewSchema } from './contracts'
import { parseState } from './live-frames'
import { isRecord } from './shape'

/** Thrown on a 401 with `code: "AUTH_REQUIRED"`, so the SPA can route to the login view. */
export class AuthRequiredError extends Error {
  override name = 'AuthRequiredError'

  constructor() {
    super('authentication required')
  }
}

/** A 401 that signing in cannot fix: no password is in force, so only this machine may use `/api`. */
export class LocalOnlyError extends Error {
  override name = 'LocalOnlyError'

  constructor(message: string, readonly code: string) {
    super(message)
  }
}

export const LOCAL_ONLY_CODES: ReadonlySet<string> = new Set(['AUTH_UNARMED', 'AUTH_DISABLED_REMOTE'])

export interface RestoreOptions {
  password?: string
  /** Leaf/entry item ids to restore; omitted means every restorable item. */
  include?: string[]
  /** Leaf/entry item ids to leave out, applied after `include` — the CLI's `--exclude`. */
  exclude?: string[]
  /** Only this server: its entry, secret values and data. */
  server?: { workspaceId?: string, id: string }
}

/** Any other refusal: its `message` is the panel's own sentence, its `detail` the structure behind it. */
export class RequestError extends Error {
  override name = 'RequestError'

  constructor(message: string, readonly detail: unknown, readonly code?: string, readonly status?: number) {
    super(message)
  }
}

/** One JSON request, with the panel's error envelope turned into an `Error`. */
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(path, {
    ...init,
    headers: { 'Content-Type': 'application/json', ...init?.headers },
  })

  const text = await response.text()
  const payload = parsePayload(text, response.ok)

  if (!response.ok) {
    if (response.status === 401 && isRecord(payload) && payload.code === 'AUTH_REQUIRED')
      throw new AuthRequiredError()
    if (response.status === 401 && isRecord(payload) && typeof payload.code === 'string' && LOCAL_ONLY_CODES.has(payload.code))
      throw new LocalOnlyError(failureMessage(payload, response.status), payload.code)
    throw new RequestError(failureMessage(payload, response.status), isRecord(payload) ? payload.detail : undefined, isRecord(payload) && typeof payload.code === 'string' ? payload.code : undefined, response.status)
  }

  return payload as T
}

/** A failure body may not be JSON (a proxy, an older panel's 404); a success that is not JSON is a fault. */
function parsePayload(text: string, ok: boolean): unknown {
  if (text.length === 0)
    return null
  try {
    return JSON.parse(text)
  }
  catch (error) {
    if (ok)
      throw error
    return null
  }
}

/** Named, so the precompiler can tell a payload from a schema. */
interface RefusalBody { message?: unknown, error?: unknown, code?: unknown }

/** Reads both envelopes: a `DetailedError`'s `message`, then a lifecycle refusal's `{ ok: false, error }`. */
export function failureMessage(answer: unknown, status: number): string {
  if (isRecord(answer)) {
    const payload: RefusalBody = answer
    if (typeof payload.message === 'string' && payload.message.length > 0)
      return payload.message
    if (typeof payload.error === 'string' && payload.error.length > 0)
      return payload.error
    // A non-string `error` (an array of validation issues, say) is still better than a bare status.
    if (payload.error !== undefined && payload.error !== null && String(payload.error).length > 0)
      return String(payload.error)
  }
  return `request failed with ${status}`
}

/** The remedy for each lifecycle refusal code, shown beside the panel's own sentence. `''` for a success. */
const REFUSAL_ADVICE: Record<string, string> = {
  SERVER_DISABLED: 'switch this server on first',
  SERVER_BUSY: 'a change is already in progress — try again in a moment',
  PORT_IN_USE: 'free the port, or choose another',
  DEPENDENCY_FAILED: 'start the entry it depends on first',
}

export function refusalMessage(answer: unknown): string {
  if (!isRecord(answer) || answer.ok !== false)
    return ''
  const payload: RefusalBody = answer
  const code = typeof payload.code === 'string' ? payload.code : ''
  const said = typeof payload.error === 'string' && payload.error.length > 0
    ? payload.error
    : typeof payload.message === 'string' ? payload.message : ''
  const advice = REFUSAL_ADVICE[code]
  // Without advice, the panel's words alone: a generic instruction would be worse than none.
  if (advice === undefined)
    return said
  return said.length === 0 ? advice : `${said} — ${advice}`
}

export async function proxyView(payload: unknown): Promise<ProxyView> {
  return boundary(proxyViewSchema, payload, 'proxy') as ProxyView
}

export async function ddnsView(payload: unknown): Promise<DdnsView> {
  return boundary(ddnsViewSchema, payload, 'ddns') as DdnsView
}

export function proxyAction(action: 'start' | 'stop' | 'apply' | 'revert'): Promise<ProxyView> {
  return request<unknown>(`/api/proxy/${action}`, { method: 'POST' }).then(proxyView)
}

export function applyProxy(): Promise<ProxyView> {
  return proxyAction('apply')
}

/** A server's recorded CPU and memory, or `null` from a panel that predates the route. */
export async function fetchServerUsage(id: string, hours: number, workspace?: string | null): Promise<ServerUsage | null> {
  let payload: unknown
  try {
    payload = await request<unknown>(scoped(`/api/servers/${encodeURIComponent(id)}/usage`, workspace, new URLSearchParams({ hours: String(hours) })))
  }
  catch (error) {
    // An unknown server or workspace is a 404 too, and is worth saying.
    if (error instanceof RequestError && error.status === 404 && error.code?.startsWith('UNKNOWN_') !== true)
      return null
    throw error
  }
  return boundary(serverUsageSchema, payload, 'usage') as ServerUsage
}

export function backupDownloadUrl(name: string): string {
  return `/api/backups/${encodeURIComponent(name)}/download`
}

export interface CreateBackupOptions {
  password?: string
  /** Leaf ids to capture; omitted means everything. */
  include?: string[]
  /** Leaf ids to leave out, applied after `include`. */
  exclude?: string[]
}

/** An explicitly empty `include`/`exclude` is refused: an omitted one means "everything" to the server. */
function selectionBody(options: { include?: string[], exclude?: string[] }): Record<string, unknown> {
  const body: Record<string, unknown> = {}
  for (const key of ['include', 'exclude'] as const) {
    const ids = options[key]
    if (ids === undefined)
      continue
    if (ids.length === 0)
      throw new Error(`nothing is ${key === 'include' ? 'selected' : 'excluded'}: omit \`${key}\` or name at least one item`)
    body[key] = ids
  }
  return body
}

export function createBackupBody(options: CreateBackupOptions = {}): Record<string, unknown> {
  const body = selectionBody(options)
  if (options.password !== undefined && options.password.length > 0)
    body.password = options.password
  return body
}

/** The caller re-reads `/api/state` afterwards, which carries the fresh list. */
export function createBackup(options: CreateBackupOptions = {}): Promise<unknown> {
  return request('/api/backups', { method: 'POST', body: JSON.stringify(createBackupBody(options)) })
}

/** Non-fatal notes on a created backup (a declared path held no files). Absent on an older panel. */
export function backupWarnings(result: unknown): string[] {
  if (!isRecord(result) || !Array.isArray(result.warnings))
    return []
  return result.warnings.filter((warning): warning is string => typeof warning === 'string' && warning.length > 0)
}

/** One account: it signs in to the panel and authenticates the API. `list` never shows a secret. */
export interface AccountRow {
  id: string
  label: string
  scopes: string[]
  workspaces?: string[]
  /** Absent: every server. Present: the only ids it may start, stop, restart or deploy, or read the logs and usage of. */
  servers?: string[]
  /** Extra scopes held until `until` (ms). */
  temporary?: { scopes: string[], until: number }
  twoStep?: boolean
  enabled: boolean
  isDefault: boolean
  short: boolean
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
}

/** One scope as the panel publishes it: the id, and whether a workspace limit can narrow it. */
export interface ScopeRow {
  scope: string
  workspaceLimited: boolean
}

/** `null` is the panel-wide settings and the proxy. */
function historyPath(workspace: string | null, tail = ''): string {
  return workspace === null ? `/api/settings/history${tail}` : scoped(`/api/config-history${tail}`, workspace)
}

export function fetchConfigHistory(workspace: string | null): Promise<{ changes: ConfigChange[] }> {
  return request(historyPath(workspace))
}

export function undoConfigChange(workspace: string | null, id: string): Promise<ConfigUndone> {
  return request(historyPath(workspace, `/${encodeURIComponent(id)}/undo`), { method: 'POST' })
}

/** Who changed what, newest first. Needs `admin`. */
export function fetchAudit(): Promise<{ entries: AuditEntry[] }> {
  return request('/api/audit')
}

export function listAccounts(): Promise<{ accounts: AccountRow[], scopes?: ScopeRow[] }> {
  return request('/api/auth/accounts')
}

export function createAccount(body: { id: string, label?: string, scopes: string[], workspaces?: string[], servers?: string[], secret?: string }): Promise<{ account: AccountRow, secret: string }> {
  const parsed = outgoing(accountCreateSchema, body)
  return request('/api/auth/accounts', { method: 'POST', body: JSON.stringify(parsed) })
}

export function updateAccount(id: string, body: { label?: string, scopes?: string[], workspaces?: string[] | null, servers?: string[] | null, enabled?: boolean, temporary?: { scopes: string[], minutes: number } | null }): Promise<{ account: AccountRow }> {
  const parsed = outgoing(accountPatchSchema, body)
  return request(`/api/auth/accounts/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(parsed) })
}

export function revokeAccount(id: string): Promise<{ ok: boolean }> {
  return request(`/api/auth/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export function startTwoStep(currentSecret: string): Promise<TwoStepSetup> {
  return request('/api/auth/accounts/me/two-step', { method: 'POST', body: JSON.stringify({ currentSecret }) })
}

export function confirmTwoStep(code: string): Promise<{ recoveryCodes: string[] }> {
  return request('/api/auth/accounts/me/two-step/confirm', { method: 'POST', body: JSON.stringify({ code }) })
}

export function endTwoStep(currentSecret: string, code: string): Promise<{ ok: boolean }> {
  return request('/api/auth/accounts/me/two-step', { method: 'DELETE', body: JSON.stringify({ currentSecret, code }) })
}

/** Changes **your own** secret, proving the current one. */
export function setMySecret(currentSecret: string | undefined, newSecret: string): Promise<{ ok: boolean }> {
  const body = currentSecret === undefined ? { newSecret } : { currentSecret, newSecret }
  const parsed = outgoing(accountSecretSchema, body)
  return request('/api/auth/accounts/me/secret', { method: 'POST', body: JSON.stringify(parsed) })
}

/** Turns the auth guard off. The accounts stay on disk. */
export function disableAuth(): Promise<unknown> {
  return request('/api/auth/password', { method: 'DELETE' })
}

export async function clearProxyCertificate(id: string): Promise<ProxyView> {
  return proxyView(await request<unknown>(`/api/proxy/certificates/${encodeURIComponent(id)}`, { method: 'DELETE' }))
}

export function deleteBackup(name: string): Promise<unknown> {
  return request(`/api/backups/${encodeURIComponent(name)}`, { method: 'DELETE' })
}

/** Off the machine again, in the background: the archive's `copy` says how it goes. */
export function copyBackup(name: string): Promise<unknown> {
  return request(`/api/backups/${encodeURIComponent(name)}/copy`, { method: 'POST' })
}

/** The WSL2 temperature bridge: a guest has no readable sensor. */
export function fetchWslTemperature(): Promise<WslTemperatureStatus> {
  return request<WslTemperatureStatus>('/api/host/temperature')
}

/** `download` is consent to fetch LibreHardwareMonitor; without it only the helper is written. */
export function installWslTemperature(options: { download?: boolean } = {}): Promise<WslTemperatureStatus> {
  const query = options.download === true ? '?download=true' : ''
  return request<WslTemperatureStatus>(`/api/host/temperature${query}`, { method: 'POST' })
}

export function removeWslTemperature(): Promise<WslTemperatureStatus> {
  return request<WslTemperatureStatus>('/api/host/temperature', { method: 'DELETE' })
}

export async function fetchProxy(): Promise<ProxyView> {
  return proxyView(await request<unknown>('/api/proxy'))
}

export function fetchSession(): Promise<SessionView> {
  return request<SessionView>('/api/auth/session')
}

export function fetchSettings(): Promise<SettingsView> {
  return request<SettingsView>('/api/settings')
}

export async function installProxyEngine(version = ''): Promise<ProxyView> {
  return proxyView(await request<unknown>('/api/proxy/engine', { method: 'POST', body: JSON.stringify({ version }) }))
}

export function login(id: string, secret: string, code?: string): Promise<SessionView> {
  const parsed = outgoing(loginSchema, { id, secret, ...(code === undefined ? {} : { code }) })
  return request<SessionView>('/api/auth/login', { method: 'POST', body: JSON.stringify(parsed) })
}

export function logout(): Promise<unknown> {
  return request('/api/auth/logout', { method: 'POST' })
}

export async function patchProxy(patch: ProxyPatch): Promise<ProxyView> {
  const parsed = outgoing(proxyPatchSchema, patch)
  return proxyView(await request<unknown>('/api/proxy', { method: 'PATCH', body: JSON.stringify(parsed) }))
}

/** The restore body: the same pair as the CLI's `backup restore … --exclude`. */
export function restoreBody(options: RestoreOptions): Record<string, unknown> {
  const body = selectionBody(options)
  if (options.password !== undefined && options.password.length > 0)
    body.password = options.password
  if (options.server !== undefined)
    body.server = options.server
  return body
}

export function restoreStoredBackup(name: string, confirm: boolean, options: RestoreOptions = {}): Promise<RestorePlan> {
  return request<RestorePlan>(`/api/backups/restore?confirm=${confirm}`, {
    method: 'POST',
    body: JSON.stringify({ name, ...restoreBody(options) }),
  })
}

/** A restore from an uploaded file: multipart carries strings, so each selection travels as JSON. */
export async function restoreUploadedBackup(file: File, confirm: boolean, options: RestoreOptions = {}): Promise<RestorePlan> {
  const form = new FormData()
  form.append('file', file)
  for (const [key, value] of Object.entries(restoreBody(options))) {
    form.append(key, key === 'password' ? String(value) : JSON.stringify(value))
  }

  const response = await fetch(`/api/backups/restore?confirm=${confirm}`, { method: 'POST', body: form })
  const payload = await response.json().catch(() => null) as (RestorePlan & { message?: string }) | null
  if (!response.ok)
    // `error` is a fallback: a `RestorePlan` carries its own refusal reason there.
    throw new Error(payload?.message ?? payload?.error ?? `restore failed with ${response.status}`)
  return payload as RestorePlan
}

export async function retryProxyCertificate(id: string): Promise<ProxyView> {
  return proxyView(await request<unknown>(`/api/proxy/routes/${encodeURIComponent(id)}/retry-certificate`, { method: 'POST' }))
}

export function revertProxy(): Promise<ProxyView> {
  return proxyAction('revert')
}

export function revertUi(): Promise<{ ok: boolean, removed: boolean, ui: UiStatus }> {
  return request('/api/settings/ui', { method: 'DELETE' })
}

export function startProxy(): Promise<ProxyView> {
  return proxyAction('start')
}

export function stopProxy(): Promise<ProxyView> {
  return proxyAction('stop')
}

export async function uploadProxyCertificate(id: string, label: string, certificate: string, privateKey: string): Promise<ProxyView> {
  const body = outgoing(proxyCertificateUploadSchema, { label, certificate, privateKey })
  return proxyView(await request<unknown>(`/api/proxy/certificates/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }))
}

export async function uploadUi(file: File): Promise<{ ok: boolean, meta: UiStatus['meta'], ui: UiStatus }> {
  const form = new FormData()
  form.append('file', file)
  const response = await fetch('/api/settings/ui', { method: 'POST', body: form })
  const payload = await response.json().catch(() => null) as { message?: string, error?: string } | null
  if (!response.ok)
    throw new Error(payload?.message ?? payload?.error ?? `the upload failed with ${response.status}`)
  return payload as { ok: boolean, meta: UiStatus['meta'], ui: UiStatus }
}

// Workspace-scoped calls: `?workspace=<id>`, omitted means the panel's default.

/** Where a call's workspace comes from when the caller names none; `null` lets the panel pick. */
let resolveWorkspace: () => string | null = () => null

/** Install the workspace resolver; called once per UI at module load. */
export function useWorkspaceResolver(resolve: () => string | null): void {
  resolveWorkspace = resolve
}

/**
 * `path` plus a `workspace` query merged with `extra`. A named workspace wins over the resolver and a
 * blank id counts as omitted. Appends with `&` when the path already carries a query.
 */
export function scoped(path: string, workspace?: string | null, extra?: URLSearchParams): string {
  const params = extra === undefined ? new URLSearchParams() : new URLSearchParams(extra)
  // `??` alone would keep `''` and skip the resolver.
  const named = workspace !== null && workspace !== undefined && workspace.length > 0 ? workspace : resolveWorkspace()
  if (named !== null && named !== undefined && named.length > 0)
    params.set('workspace', named)
  const query = params.toString()
  if (query.length === 0)
    return path
  return `${path}${path.includes('?') ? '&' : '?'}${query}`
}

/** Validated here, so contract drift names what drifted instead of surfacing as a render error. */
function boundary<T>(schema: (value: unknown) => T | type.errors, payload: unknown, what: string): T {
  const parsed = schema(payload)
  if (parsed instanceof type.errors)
    throw new Error(`${what} contract mismatch: ${parsed.summary}`)
  return parsed as T
}

/** `boundary` for an outgoing value: a failure is the person's input, not a contract mismatch. */
function outgoing<T>(schema: (value: unknown) => T | type.errors, payload: unknown): T {
  const parsed = schema(payload)
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  return parsed as T
}

/** The schema accepts a request-shaped `port`; the panel always emits `number | null`. */
export type WorkspaceState = Omit<WorkspaceView, 'servers'> & { servers: ServerView[] }
export type AppStateView = Omit<AppState, 'workspaces'> & { workspaces: WorkspaceState[] }

export interface ActionResult {
  ok: boolean
  error?: string
}

export interface LogServerInfo extends LogServerView {}

export interface LogQuery {
  tail?: number
  search?: string
  stream?: string
}

export interface WorkspaceRemoved {
  ok: boolean
  removed: { id: string, label: string }
}

const workspaceAnswerSchema = type({ workspace: workspaceViewSchema })
const workspaceRemovedSchema = type({ ok: 'boolean', removed: 'unknown' })

export async function fetchState(): Promise<AppStateView> {
  const payload = await request<unknown>('/api/state')
  // Tolerant of an enum value a newer panel added: one unknown status must not blank the UI.
  const parsed = parseState(payload)
  if (parsed === null)
    throw new Error('state contract mismatch')
  return parsed as AppStateView
}

async function workspaceAnswer(payload: unknown): Promise<WorkspaceState> {
  const parsed = boundary(workspaceAnswerSchema, payload, 'workspace')
  return parsed.workspace as WorkspaceState
}

export async function createWorkspace(input: WorkspaceCreate = {}): Promise<WorkspaceState> {
  const parsed = boundary(workspaceCreateSchema, input, 'workspace')
  return workspaceAnswer(await request<unknown>('/api/workspaces', { method: 'POST', body: JSON.stringify(parsed) }))
}

export async function renameWorkspace(id: string, label: string): Promise<WorkspaceState> {
  const parsed = boundary(workspaceRenameSchema, { label }, 'workspace rename')
  return workspaceAnswer(await request<unknown>(`/api/workspaces/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(parsed),
  }))
}

export async function deleteWorkspace(id: string): Promise<WorkspaceRemoved> {
  return boundary(workspaceRemovedSchema, await request<unknown>(`/api/workspaces/${encodeURIComponent(id)}`, { method: 'DELETE' }), 'workspace removal') as WorkspaceRemoved
}

/** Validated: `rebinding`/`targetUrl` decides a redirect, and a missing pair would strand the page. */
export async function patchSettings(patch: SettingsPatch): Promise<SettingsSaved> {
  const parsed = outgoing(settingsPatchSchema, patch)
  return boundary(settingsSavedSchema, await request<unknown>('/api/settings', { method: 'PATCH', body: JSON.stringify(parsed) }), 'settings') as SettingsSaved
}

/** `GET /api/settings/workspace?workspace=<id>`: defaults, logs and notifications. */
export async function fetchWorkspaceSettings(workspace?: string | null): Promise<WorkspaceSettingsView> {
  return boundary(workspaceSettingsViewSchema, await request<unknown>(scoped('/api/settings/workspace', workspace)), 'workspace settings') as WorkspaceSettingsView
}

export async function patchWorkspaceSettings(patch: WorkspaceSettingsPatch, workspace?: string | null): Promise<WorkspaceSettingsView> {
  const parsed = outgoing(workspaceSettingsPatchSchema, patch)
  const payload = await request<unknown>(scoped('/api/settings/workspace', workspace), {
    method: 'PATCH',
    body: JSON.stringify(parsed),
  })
  return boundary(workspaceSettingsViewSchema, payload, 'workspace settings') as WorkspaceSettingsView
}

export async function fetchLogServers(workspace?: string | null): Promise<LogServerInfo[]> {
  const parsed = boundary(logServersViewSchema, await request<unknown>(scoped('/api/logs', workspace)), 'logs')
  return parsed.servers as LogServerInfo[]
}

/** A blank filter is left out. */
function logParams({ tail, search, stream }: LogQuery): URLSearchParams {
  const params = new URLSearchParams()
  if (tail !== undefined)
    params.set('tail', String(tail))
  if (search)
    params.set('search', search)
  if (stream)
    params.set('stream', stream)
  return params
}

export async function fetchLogHistory(id: string, query: LogQuery, workspace?: string | null): Promise<LogHistoryView> {
  const payload = await request<unknown>(scoped(`/api/logs/${encodeURIComponent(id)}`, workspace, logParams(query)))
  return boundary(logHistoryViewSchema, payload, 'log history') as LogHistoryView
}

export function clearLogHistory(id: string, workspace?: string | null): Promise<unknown> {
  return request(scoped(`/api/logs/${encodeURIComponent(id)}`, workspace), { method: 'DELETE' })
}

/** Direct link; the session cookie is sent by the browser. */
export function logDownloadUrl(id: string, file: string, workspace?: string | null): string {
  return scoped(`/api/logs/${encodeURIComponent(id)}/download`, workspace, new URLSearchParams({ file }))
}

/** Backups are panel-wide: every workspace is a selectable entry in the archive. */
export async function fetchBackups(): Promise<BackupSelection> {
  return boundary(backupSelectionSchema, await request<unknown>('/api/backups'), 'backups') as BackupSelection
}

/** Keyed by destination id; the token never travels in the settings patch. */
export function saveTelegramToken(id: string, botToken: string, workspace?: string | null): Promise<{ ok: boolean, username: string | null }> {
  return request(scoped(`/api/notifications/destinations/${encodeURIComponent(id)}/token`, workspace), { method: 'PUT', body: JSON.stringify({ botToken }) })
}

export function clearTelegramToken(id: string, workspace?: string | null): Promise<unknown> {
  return request(scoped(`/api/notifications/destinations/${encodeURIComponent(id)}/token`, workspace), { method: 'DELETE' })
}

/** The password for automatic archives: write-only, so a page only ever learns whether one is set. */
export function saveBackupPassword(password: string): Promise<unknown> {
  return request('/api/settings/backup-password', { method: 'PUT', body: JSON.stringify({ password }) })
}

export function clearBackupPassword(): Promise<unknown> {
  return request('/api/settings/backup-password', { method: 'DELETE' })
}

export function sendTelegramTest(id: string, payload: { chatId?: string }, workspace?: string | null): Promise<{ ok: boolean, error?: string }> {
  return request(scoped(`/api/notifications/destinations/${encodeURIComponent(id)}/test`, workspace), { method: 'POST', body: JSON.stringify(payload) })
}

export function detectTelegramChats(id: string, payload: { botToken?: string }, workspace?: string | null): Promise<{ chats: Array<{ id: number | string, title: string }> }> {
  return request(scoped(`/api/notifications/destinations/${encodeURIComponent(id)}/detect-chats`, workspace), { method: 'POST', body: JSON.stringify(payload) })
}

/** The whole draft travels, so an unsaved destination is what gets tried. */
export interface WebhookTestTarget {
  url: string
  method: 'POST' | 'PUT'
  format: 'json' | 'text'
  headers: string
  enabled: boolean
  cooldownMs: number
  onCrash: boolean
  onUnhealthy: boolean
  onForcedRestart: boolean
  onRecovered: boolean
  onHost: boolean
  onDdns: boolean
}

export function testWebhook(workspace: string | null | undefined, payload: { target: WebhookTestTarget, id?: string }): Promise<{ ok: boolean, error?: string }> {
  return request(scoped('/api/notifications/test-webhook', workspace), { method: 'POST', body: JSON.stringify(payload) })
}

export async function fetchDdns(workspace?: string | null): Promise<DdnsView> {
  return ddnsView(await request<unknown>(scoped('/api/ddns', workspace)))
}

export async function saveDdns(config: DdnsConfig, workspace?: string | null): Promise<DdnsView> {
  return ddnsView(await request<unknown>(scoped('/api/ddns', workspace), { method: 'PUT', body: JSON.stringify(config) }))
}

/** The provider travels with the request: the account may still be an unsaved draft. */
export async function saveDdnsCredentials(id: string, provider: string, credentials: Record<string, string>, workspace?: string | null): Promise<DdnsView> {
  return ddnsView(await request<unknown>(scoped(`/api/ddns/credentials/${encodeURIComponent(id)}`, workspace), {
    method: 'PUT',
    body: JSON.stringify({ provider, credentials }),
  }))
}

export async function clearDdnsCredentials(id: string, workspace?: string | null): Promise<DdnsView> {
  return ddnsView(await request<unknown>(scoped(`/api/ddns/credentials/${encodeURIComponent(id)}`, workspace), { method: 'DELETE' }))
}

/** Runs a pass now; the answer carries the fresh status. */
export async function checkDdns(workspace?: string | null): Promise<DdnsView> {
  return ddnsView(await request<unknown>(scoped('/api/ddns/check', workspace), { method: 'POST' }))
}

export function deployServer(id: string, workspace?: string | null): Promise<DeployResponse> {
  return request<DeployResponse>(scoped(`/api/servers/${encodeURIComponent(id)}/deploy`, workspace), { method: 'POST' })
}

/*
 * Jobs. Every call names its workspace (required, `null` for the panel's default): a job id is unique
 * only inside its workspace, so a call that leaves it out reaches the default workspace's job of the
 * same id.
 */

/** A Jobs page row, as `GET /api/jobs` and the state frame's `jobs` slice carry it. */
export type JobRow = JobEntryView

export function listJobs(workspace: string | null): Promise<JobsList> {
  return request<JobsList>(scoped('/api/jobs', workspace))
}

export function createJob(input: JobCreate, workspace: string | null): Promise<{ job: JobRow }> {
  return request<{ job: JobRow }>(scoped('/api/jobs', workspace), { method: 'POST', body: JSON.stringify(input) })
}

/** Only the keys sent change; a list is replaced whole, so send one only when the form changed it. */
export function updateJob(id: string, patch: JobPatch, workspace: string | null): Promise<{ job: JobRow }> {
  return request<{ job: JobRow }>(scoped(`/api/jobs/${encodeURIComponent(id)}`, workspace), { method: 'PATCH', body: JSON.stringify(patch) })
}

/** Removes the job with its run history, log and stored secrets; a run in flight is stopped first. */
export function deleteJob(id: string, workspace: string | null): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(scoped(`/api/jobs/${encodeURIComponent(id)}`, workspace), { method: 'DELETE' })
}

/** Starts a run and answers at once with its id; follow it in the state frame. `409 JOB_RUNNING` when one is in flight. */
export function runJob(id: string, workspace: string | null): Promise<JobRunStarted> {
  return request<JobRunStarted>(scoped(`/api/jobs/${encodeURIComponent(id)}/run`, workspace), { method: 'POST' })
}

/** Ends the run in flight and waits for it; `stopped: false` when nothing was running. */
export function stopJob(id: string, workspace: string | null): Promise<{ ok: boolean, stopped: boolean }> {
  return request<{ ok: boolean, stopped: boolean }>(scoped(`/api/jobs/${encodeURIComponent(id)}/stop`, workspace), { method: 'POST' })
}

/** A job's recent runs, newest first. */
export function listJobRuns(id: string, workspace: string | null): Promise<{ runs: JobRun[] }> {
  return request<{ runs: JobRun[] }>(scoped(`/api/jobs/${encodeURIComponent(id)}/runs`, workspace))
}

/** One run and the lines it wrote. */
export function fetchJobRun(id: string, runId: string, workspace: string | null): Promise<JobRunDetail> {
  return request<JobRunDetail>(scoped(`/api/jobs/${encodeURIComponent(id)}/runs/${encodeURIComponent(runId)}`, workspace))
}

/** A job's whole log, across runs. */
export function fetchJobLog(id: string, query: LogQuery, workspace: string | null): Promise<JobLogView> {
  return request<JobLogView>(scoped(`/api/jobs/${encodeURIComponent(id)}/log`, workspace, logParams(query)))
}

/** Write-only: the panel never echoes a value; `unset` clears one, and an undeclared name is refused. */
export function setJobSecrets(
  id: string,
  body: { set?: Record<string, string>, unset?: string[] },
  workspace: string | null,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(scoped(`/api/jobs/${encodeURIComponent(id)}/secrets`, workspace), {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

/** Start, stop or restart an entry. Plain `fetch`: `src/shared` may not import the server's `AppType`. */
export async function serverAction(id: string, action: 'start' | 'stop' | 'restart', workspace?: string | null): Promise<ActionResult> {
  const response = await fetch(scoped(`/api/servers/${encodeURIComponent(id)}/${action}`, workspace), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  const payload = await response.json().catch(() => null) as (ActionResult & { message?: string }) | null
  if (!response.ok) {
    // `refusalMessage` names the remedy; an unclassified refusal is just the panel's sentence.
    const refusal = refusalMessage(payload)
    throw new Error(refusal.length > 0 ? refusal : failureMessage(payload, response.status))
  }
  return payload ?? { ok: true }
}

/** Stops a process the panel started that no entry claims any more; see the workspace view. */
export function stopOrphan(workspace: string | null | undefined, serverId: string): Promise<ActionResult> {
  return request<ActionResult>(scoped(`/api/servers/orphans/${encodeURIComponent(serverId)}/stop`, workspace), { method: 'POST' })
}

export function startAll(workspace?: string | null): Promise<unknown> {
  return request(scoped('/api/servers/start-all', workspace), { method: 'POST' })
}

/** The server re-lists the port's holders itself, so a pid quoted in an old banner is never signalled. */
export async function freePort(id: string, workspace?: string | null): Promise<FreePortResult> {
  const response = await fetch(scoped(`/api/servers/${encodeURIComponent(id)}/free-port`, workspace), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  })
  const payload = await response.json().catch(() => null) as (FreePortResult & { message?: string }) | null
  if (!response.ok)
    throw new Error(failureMessage(payload, response.status))
  const fallback: FreePortResult = { ok: true, port: null, terminated: [], forced: [], skipped: [], free: false }
  return boundary(freePortResultSchema, payload ?? fallback, 'free port') as FreePortResult
}

/** `withPersistent` also stops persistent entries, which otherwise outlive the panel. */
export function stopAll(workspace?: string | null, options: { withPersistent?: boolean } = {}): Promise<unknown> {
  const extra = options.withPersistent === true ? new URLSearchParams({ withPersistent: 'true' }) : undefined
  return request(scoped('/api/servers/stop-all', workspace, extra), { method: 'POST' })
}

export function clearLogs(id: string, workspace?: string | null): Promise<unknown> {
  return request(scoped(`/api/servers/${encodeURIComponent(id)}/clear-logs`, workspace), { method: 'POST' })
}

export type ServerPatchPayload = Partial<ServerPatch> & Record<string, unknown>

/** `null` lets the alerts through again. */
export function snoozeServer(id: string, minutes: number | null, workspace?: string | null): Promise<{ ok: boolean, until?: number }> {
  return request(scoped(`/api/servers/${encodeURIComponent(id)}/snooze`, workspace), minutes === null ? { method: 'DELETE' } : { method: 'POST', body: JSON.stringify({ minutes }) })
}

export function createDeployHook(id: string, workspace?: string | null): Promise<DeployHook> {
  return request<DeployHook>(scoped(`/api/servers/${encodeURIComponent(id)}/deploy-hook`, workspace), { method: 'PUT' })
}

export function endDeployHook(id: string, workspace?: string | null): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(scoped(`/api/servers/${encodeURIComponent(id)}/deploy-hook`, workspace), { method: 'DELETE' })
}

/** Write-only: a route that echoed a value would publish what the 0600 secrets file protects. */
export function setServerSecrets(
  id: string,
  body: { set?: Record<string, string>, unset?: string[] },
  workspace?: string | null,
): Promise<{ ok: boolean }> {
  return request<{ ok: boolean }>(scoped(`/api/servers/${encodeURIComponent(id)}/secrets`, workspace), {
    method: 'PUT',
    body: JSON.stringify(body),
  })
}

export function patchServer(id: string, patch: ServerPatchPayload, workspace?: string | null): Promise<unknown> {
  return request(scoped(`/api/servers/${encodeURIComponent(id)}`, workspace), {
    method: 'PATCH',
    body: JSON.stringify(patch),
  })
}

export function removeServer(id: string, workspace?: string | null): Promise<unknown> {
  return request(scoped(`/api/servers/${encodeURIComponent(id)}`, workspace), { method: 'DELETE' })
}

/** The create body is exactly the strict, defaulted schema the route validates. */
export type CreateServerPayload = ServerCreate

/** `warnings` reports what only shows once the entry runs (a whole command line in `command`). */
export interface ServerWriteResult {
  server?: unknown
  warnings?: string[]
}

export function createServer(payload: CreateServerPayload, workspace?: string | null): Promise<ServerWriteResult> {
  return request<ServerWriteResult>(scoped('/api/servers', workspace), { method: 'POST', body: JSON.stringify(payload) })
}

/** The per-server event stream, addressed by the workspace that owns it. */
export function serverStreamUrl(id: string, workspace?: string | null): string {
  return scoped(`/api/servers/${encodeURIComponent(id)}/stream`, workspace)
}

/** What the TLS routes answer: `{ control, rebinding, targetUrl }` only, not `SettingsSaved`. */
export type TlsReview = typeof tlsReviewResponseSchema.infer

export async function uploadTls(certificate: string, privateKey: string): Promise<TlsReview> {
  const body = boundary(tlsUploadSchema, { certificate, privateKey }, 'tls upload')
  return boundary(tlsReviewResponseSchema, await request<unknown>('/api/settings/tls', { method: 'POST', body: JSON.stringify(body) }), 'tls') as TlsReview
}

export async function clearTls(): Promise<TlsReview> {
  return boundary(tlsReviewResponseSchema, await request<unknown>('/api/settings/tls', { method: 'DELETE' }), 'tls') as TlsReview
}
