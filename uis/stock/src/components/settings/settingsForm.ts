import type { OffsiteForm } from '@shared/backup-offsite-form'
import type {
  AuthStatus,
  BackupScheduleConfig,
  BackupScope,
  BackupsView,
  ControlView,
  DestinationStatusView,
  HealthConfig,
  HostConfig,
  LogsConfig,
  NotificationDefaults,
  OnPortConflict,
  RestartConfig,
  ServerDefaults,
  StopConfig,
} from '@shared/contracts'
import type { Patch } from '@shared/patch-diff'
import type { QuietHoursForm } from '@shared/quiet-hours-form'
import type { ListenerMove } from '@ui-shared/followMove'
import type { WritableComputedRef } from 'vue'
import { offsiteForm, offsitePatch } from '@shared/backup-offsite-form'
import { sameScope } from '@shared/backup-scope'
import { healthSchema, restartSchema, stopSchema } from '@shared/contracts'
import { arrayToLines, linesToArray, listToArray } from '@shared/fields'
import { countLeaves, diffFields, isBlockEdited, mergeReplacedList, patchSinceFilled, replacedListConflicts } from '@shared/patch-diff'
import { quietHoursForm } from '@shared/quiet-hours-form'
import { msToSeconds, secondsToMs } from '@shared/ui-format'
import { followMove, moveTarget } from '@ui-shared/followMove'
import { computed } from 'vue'
import { useToasts } from '@/composables/useToasts'
import { t } from '@/i18n'

/**
 * Editable form shapes for the settings the panel writes, split the way the API is: the panel-wide
 * blocks and the per-workspace blocks. The form is a plain, independent copy: an SSE frame must
 * never edit it.
 */

export interface ListenerForm {
  /** The panel's own name, edited from the Interface section. */
  label: string
  port: number
  host: string
  openBrowser: boolean
  /** Edited from the Interface section, beside the running version. */
  updateCheck: boolean
  /** Public hostnames the panel answers to, one per line. */
  allowedHosts: string
  /** Part of the `control` patch, but edited from the TLS section. */
  tlsEnabled: boolean
}

export interface AuthForm {
  enabled: boolean
  sessionTtlMs: number
  cookieSecure: 'auto' | 'always' | 'never'
  /**
   * Held as a **string**, because `SelectField` is string-valued; the wire form is `boolean |
   * 'loopback'`.
   */
  trustProxy: 'off' | 'loopback' | 'any'
  maxLoginAttempts: number
  lockoutMs: number
}

/** Thresholds for this machine, with the disk paths as the text a person types. */
export interface HostForm {
  enabled: boolean
  intervalMs: number
  diskPaths: string
  diskUsedPercent: number
  memoryUsedPercent: number
  swapUsedPercent: number
  loadPerCpu: number
  tempCelsius: number
  /** A command to read the temperature where the kernel exposes no sensor; empty = built-in probe. */
  tempCommand: string
  tempCommandTimeoutMs: number
}

/** The panel-wide backups policy; `dir` stays a file-level decision. */
const HOUR_MS = 3_600_000

export interface BackupsForm {
  enabled: boolean
  keep: number
  includePaths: string
  scheduleEnabled: boolean
  /** The gap between automatic archives, in hours — the page asks in hours, the file stores ms. */
  scheduleHours: number
  scheduleKeep: number
  /** What an automatic backup captures, in the wire shape; `null` is the whole default scope. */
  scheduleScope: BackupScope | null
  scheduleEncrypt: boolean
  offsite: OffsiteForm
}

export interface GlobalSettingsForm {
  control: ListenerForm
  auth: AuthForm
  host: HostForm
  backups: BackupsForm
}

export interface LogsForm {
  persist: boolean
  maxBytes: number
  keep: number
}

export interface DefaultsForm {
  enabled: boolean
  autostart: boolean
  bind: string
  onPortConflict: OnPortConflict
  logBufferLines: number
  restart: RestartConfig
  health: HealthConfig
  stop: StopConfig
}

/** The general block: what a destination inherits unless it opts out. */
export interface PolicyForm {
  onCrash: boolean
  onUnhealthy: boolean
  onForcedRestart: boolean
  onRecovered: boolean
  onHost: boolean
  onDdns: boolean
  onBackup: boolean
  onCertificate: boolean
  onAccess: boolean
  cooldownMs: number
}

/**
 * One destination as the form edits it, whichever kind it is: one shape with two optional halves
 * rather than a union, because every row is the *same* component.
 */
export interface DestinationForm {
  id: string
  kind: 'telegram' | 'webhook'
  enabled: boolean
  useOwnSettings: boolean
  /** Telegram: the chat, and whether a token is already stored for it. */
  chatId: string
  tokenSet: boolean
  /** Webhook. `headers` is `Name: value` per line — see `providers/webhook.ts`. */
  url: string
  method: 'POST' | 'PUT'
  format: 'json' | 'text'
  headers: string
  /** The destination's own policy; only sent when `useOwnSettings` is true. */
  policy: PolicyForm
}

export interface WorkspaceSettingsForm {
  defaults: DefaultsForm
  logs: LogsForm
  policy: PolicyForm
  quiet: QuietHoursForm
  destinations: DestinationForm[]
}

/**
 * The schema's own defaults, for a form that has not been filled yet. Asked of the schemas, never
 * re-typed: a stale copy would be diffed against and then written into `servers.config.json`.
 */
export const SCHEMA_RESTART: RestartConfig = restartSchema.assert({})
export const SCHEMA_HEALTH: HealthConfig = healthSchema.assert({})
export const SCHEMA_STOP: StopConfig = stopSchema.assert({})

/** A copy of the health group, nested `http` included. */
export function cloneHealth(health: HealthConfig): HealthConfig {
  return { ...health, http: { ...health.http } }
}

/** Schema defaults, used only until the first frame fills each block in. */
export function createGlobalForm(): GlobalSettingsForm {
  return {
    control: { label: 'home-hosted', port: 3999, host: 'local', openBrowser: false, updateCheck: false, allowedHosts: '', tlsEnabled: false },
    auth: { enabled: false, sessionTtlMs: 604_800_000, cookieSecure: 'auto', trustProxy: 'off', maxLoginAttempts: 5, lockoutMs: 60_000 },
    host: {
      enabled: true,
      intervalMs: 15_000,
      diskPaths: '.',
      diskUsedPercent: 90,
      memoryUsedPercent: 90,
      swapUsedPercent: 50,
      loadPerCpu: 2,
      tempCelsius: 85,
      tempCommand: '',
      tempCommandTimeoutMs: 5000,
    },
    backups: { enabled: true, keep: 5, includePaths: '', scheduleEnabled: false, scheduleHours: 24, scheduleKeep: 7, scheduleScope: null, scheduleEncrypt: false, offsite: offsiteForm(undefined) },
  }
}

/** Schema defaults for the per-workspace blocks. */
export function createWorkspaceForm(): WorkspaceSettingsForm {
  return {
    defaults: {
      enabled: true,
      autostart: false,
      bind: 'local',
      onPortConflict: 'block',
      logBufferLines: 500,
      restart: { ...SCHEMA_RESTART },
      health: cloneHealth(SCHEMA_HEALTH),
      stop: { ...SCHEMA_STOP },
    },
    logs: { persist: true, maxBytes: 2_000_000, keep: 3 },
    // The schema defaults, so an untouched form writes nothing.
    policy: {
      onCrash: true,
      onUnhealthy: true,
      onForcedRestart: true,
      onRecovered: false,
      onHost: true,
      onDdns: true,
      onBackup: true,
      onCertificate: true,
      onAccess: true,
      cooldownMs: 120_000,
    },
    quiet: quietHoursForm(),
    // Filled from the live status on load; empty until then.
    destinations: [],
  }
}

/**
 * The wire value of the three-way choice, from either side, so a diff never compares a string
 * against a boolean.
 */
export function toWireTrustProxy(value: AuthForm['trustProxy'] | AuthStatus['trustProxy']): boolean | 'loopback' {
  if (value === 'loopback')
    return 'loopback'
  return value === 'any' || value === true
}

/** The wire shape of an `AuthStatus`: what a patch carries, and what a diff compares. */
export function formToAuth(status: AuthStatus): Record<string, unknown> {
  return {
    enabled: status.enabled,
    sessionTtlMs: status.sessionTtlMs,
    cookieSecure: status.cookieSecure,
    trustProxy: toWireTrustProxy(status.trustProxy),
    maxLoginAttempts: status.maxLoginAttempts,
    lockoutMs: status.lockoutMs,
  }
}

export function authBaseline(status: AuthStatus): AuthForm {
  return {
    enabled: status.enabled,
    sessionTtlMs: status.sessionTtlMs,
    cookieSecure: status.cookieSecure as AuthForm['cookieSecure'],
    trustProxy: status.trustProxy === 'loopback' ? 'loopback' : status.trustProxy ? 'any' : 'off',
    maxLoginAttempts: status.maxLoginAttempts,
    lockoutMs: status.lockoutMs,
  }
}

/**
 * The listener group's fields, **without** `tlsEnabled`: a part's baseline carries exactly what
 * that part's guard covers, or the listener fill reverts a TLS edit on the next frame.
 */
export function listenerBaseline(view: ControlView): Omit<ListenerForm, 'tlsEnabled'> {
  return { label: view.label, port: view.port, host: view.host, openBrowser: view.openBrowser, updateCheck: view.updateCheck ?? false, allowedHosts: (view.allowedHosts ?? []).join('\n') }
}

/** One entry per line, as every list field edits it; commas still separate. */
export const splitList = listToArray

export function hostBaseline(config: HostConfig): HostForm {
  return {
    enabled: config.enabled,
    intervalMs: config.intervalMs,
    diskPaths: arrayToLines(config.diskPaths),
    diskUsedPercent: config.diskUsedPercent,
    memoryUsedPercent: config.memoryUsedPercent,
    swapUsedPercent: config.swapUsedPercent,
    loadPerCpu: config.loadPerCpu,
    tempCelsius: config.tempCelsius,
    // Optional in the config: an older panel sends neither, and the form shows the defaults.
    tempCommand: config.tempCommand ?? '',
    tempCommandTimeoutMs: config.tempCommandTimeoutMs ?? 5000,
  }
}

/** The schema's own defaults, for a panel that predates the schedule and sends none. */
const SCHEMA_SCHEDULE: BackupScheduleConfig = { intervalMs: 0, keep: 7 }

export function backupsBaseline(policy: Pick<BackupsView, 'enabled' | 'keep' | 'includePaths' | 'offsite'> & { schedule?: BackupScheduleConfig }): BackupsForm {
  // Absent means an older panel, which has no schedule to honour: the schema default says "off".
  const schedule = policy.schedule ?? SCHEMA_SCHEDULE
  return {
    enabled: policy.enabled,
    keep: policy.keep,
    includePaths: arrayToLines(policy.includePaths),
    scheduleEnabled: schedule.intervalMs > 0,
    // Rounded for display only: the patch leaves `intervalMs` out unless the field was edited,
    // so a 90-minute interval set through the API is not rewritten to 2 hours by an unrelated save.
    scheduleHours: Math.max(1, Math.round(schedule.intervalMs / HOUR_MS) || 1),
    scheduleKeep: schedule.keep,
    // An older panel sends no `scope`, and that means the full default — not "nothing".
    scheduleScope: schedule.scope ?? null,
    scheduleEncrypt: schedule.encrypt === true,
    offsite: offsiteForm(policy.offsite),
  }
}

function hostWire(form: HostForm): Patch {
  return { ...form, diskPaths: splitList(form.diskPaths) } as unknown as Patch
}

/**
 * `filled` is the form this block was last filled with; see `patchSinceFilled` for why the diff is
 * against it.
 */
export function hostPatch(current: HostConfig, form: HostForm, filled?: unknown): Patch {
  // Diff against the *normalised* current, not the raw config: a field the file omits reads as
  // `undefined` there while the form holds its default.
  return patchSinceFilled(
    hostWire(hostBaseline(current)),
    filled === undefined ? undefined : hostWire(filled as HostForm),
    hostWire(form),
  )
}

export function backupsPatch(
  current: Pick<BackupsView, 'enabled' | 'keep' | 'includePaths' | 'offsite'> & { schedule?: BackupScheduleConfig },
  form: BackupsForm,
  filled?: unknown,
): Patch {
  // What this form was filled with decides what *it* changed; live state decides what is news.
  const baseline = filled === undefined ? backupsBaseline(current) : filled as BackupsForm
  const schedule: Record<string, unknown> = {}
  if (form.scheduleEnabled !== baseline.scheduleEnabled || form.scheduleHours !== baseline.scheduleHours)
    schedule.intervalMs = form.scheduleEnabled ? form.scheduleHours * HOUR_MS : 0
  if (form.scheduleKeep !== baseline.scheduleKeep)
    schedule.keep = form.scheduleKeep
  // `null` clears it back to the whole default scope; leaving the key out would mean "keep what is
  // stored".
  if (!sameScope(form.scheduleScope, baseline.scheduleScope))
    schedule.scope = form.scheduleScope
  if (form.scheduleEncrypt !== baseline.scheduleEncrypt)
    schedule.encrypt = form.scheduleEncrypt

  const live = {
    enabled: current.enabled,
    keep: current.keep,
    includePaths: current.includePaths,
    schedule: current.schedule ?? SCHEMA_SCHEDULE,
  } as unknown as Patch
  const top = patchSinceFilled(
    live,
    filled === undefined ? undefined : { enabled: baseline.enabled, keep: baseline.keep, includePaths: splitList(baseline.includePaths) },
    { enabled: form.enabled, keep: form.keep, includePaths: splitList(form.includePaths) },
  )
  const offsite = offsitePatch(baseline.offsite, form.offsite)
  return { ...top, ...diffFields(live, { schedule }, ['schedule']), ...(offsite === undefined ? {} : { offsite }) }
}

/** The control block as the wire carries it. */
function controlWire(form: Pick<GlobalSettingsForm, 'control' | 'auth'>): Patch {
  return {
    label: form.control.label,
    port: form.control.port,
    host: form.control.host,
    openBrowser: form.control.openBrowser,
    updateCheck: form.control.updateCheck,
    allowedHosts: linesToArray(form.control.allowedHosts),
    // Both sides of the diff are the *wire* form, or every save carries a spurious `trustProxy`.
    auth: { ...form.auth, trustProxy: toWireTrustProxy(form.auth.trustProxy) },
    tls: { enabled: form.control.tlsEnabled },
  }
}

/**
 * What the control block was filled with, from its per-part snapshot. A part never filled reads as
 * live state, which is what an unfilled part shows.
 */
function filledControl(view: ControlView, snapshot: unknown): Pick<GlobalSettingsForm, 'control' | 'auth'> | undefined {
  if (snapshot === undefined || snapshot === null || typeof snapshot !== 'object')
    return undefined
  const parts = snapshot as Partial<Record<ControlPart, unknown>>
  return {
    control: {
      ...listenerBaseline(view),
      ...(parts.listener as Partial<GlobalSettingsForm['control']> | undefined),
      tlsEnabled: typeof parts.tls === 'boolean' ? parts.tls : view.tls.enabled,
    },
    auth: (parts.auth as GlobalSettingsForm['auth'] | undefined) ?? authBaseline(view.auth),
  }
}

/**
 * The `control` block as **live state carries it**, in the shape a patch writes. `controlPatch`
 * diffs against it and the changes list looks each patched leaf up in it by path.
 */
export function controlBaseline(view: ControlView): Patch {
  return {
    label: view.label,
    port: view.port,
    host: view.host,
    openBrowser: view.openBrowser,
    updateCheck: view.updateCheck ?? false,
    allowedHosts: view.allowedHosts ?? [],
    // `authBaseline` returns the *form* shape (strings), and a patch is the *wire* shape.
    auth: formToAuth(view.auth),
    tls: { enabled: view.tls.enabled },
  }
}

/**
 * Listener, auth and TLS in one `control` block; only keys this form changed survive.
 *
 * `snapshot` is the block's per-part snapshot; see `patchSinceFilled` for why the diff is against it.
 */
export function controlPatch(view: ControlView, form: GlobalSettingsForm, snapshot?: unknown): Patch {
  const current = controlBaseline(view)
  const filled = filledControl(view, snapshot)
  return patchSinceFilled(current, filled === undefined ? undefined : controlWire(filled), controlWire(form), ['auth', 'tls'])
}

/** Only the changed sub-keys: the store merges a nested group rather than replacing it. */
export function defaultsPatch(current: ServerDefaults, form: DefaultsForm, filled?: unknown): Patch {
  return patchSinceFilled(current as unknown as Patch, filled as Patch | undefined, form as unknown as Patch, ['restart', 'health', 'stop'])
}

export function logsPatch(current: LogsConfig, form: LogsForm, filled?: unknown): Patch {
  return patchSinceFilled(current as unknown as Patch, filled as Patch | undefined, form as unknown as Patch)
}

/** The general block as the form holds it. */
export function policyBaseline(status: Pick<NotificationDefaults, 'onCrash' | 'onUnhealthy' | 'onForcedRestart' | 'onRecovered' | 'onHost' | 'cooldownMs'> & { onDdns?: boolean, onBackup?: boolean, onCertificate?: boolean, onAccess?: boolean }): PolicyForm {
  return {
    onCrash: status.onCrash,
    onUnhealthy: status.onUnhealthy,
    onForcedRestart: status.onForcedRestart,
    onRecovered: status.onRecovered,
    onHost: status.onHost,
    // A panel from before DDNS sends no flag; the form treats that as "on".
    onDdns: status.onDdns ?? true,
    onBackup: status.onBackup ?? true,
    onCertificate: status.onCertificate ?? true,
    onAccess: status.onAccess ?? true,
    cooldownMs: status.cooldownMs,
  }
}

/** One destination as the form holds it, from its status row. */
export function destinationBaseline(status: DestinationStatusView): DestinationForm {
  return {
    id: status.id,
    kind: status.kind,
    enabled: status.enabled,
    useOwnSettings: status.useOwnSettings,
    chatId: status.chatId ?? '',
    tokenSet: status.tokenSet,
    url: status.url ?? '',
    method: status.method ?? 'POST',
    format: status.format ?? 'json',
    headers: status.headers ?? '',
    // The row carries the *effective* policy; on an inheriting destination those are the
    // general block's values, which is what the read-only view should show.
    policy: policyBaseline(status),
  }
}

/** The general block's patch, or null when this form changed nothing since it was `filled`. */
export function policyPatch(current: NotificationDefaults, form: PolicyForm, filled?: PolicyForm): Patch | null {
  const diff = patchSinceFilled(policyBaseline(current) as unknown as Patch, filled as Patch | undefined, { ...form })
  return Object.keys(diff).length === 0 ? null : { defaults: diff }
}

/**
 * A destination's own policy on the wire. The newer toggles travel only when off: the list is replaced,
 * so absent means on, and an older panel refuses a key it does not know.
 */
function policyWire({ onBackup, onCertificate, onAccess, ...policy }: PolicyForm): Record<string, unknown> {
  return { ...policy, ...(onBackup ? {} : { onBackup }), ...(onCertificate ? {} : { onCertificate }), ...(onAccess ? {} : { onAccess }) }
}

/** One destination as the API takes it: an inheriting one sends no policy columns. */
function destinationWire(form: DestinationForm): Record<string, unknown> {
  return {
    kind: form.kind,
    id: form.id,
    enabled: form.enabled,
    useOwnSettings: form.useOwnSettings,
    ...(form.kind === 'telegram' ? { chatId: form.chatId } : { url: form.url, method: form.method, format: form.format, headers: form.headers }),
    ...(form.useOwnSettings ? policyWire(form.policy) : {}),
  }
}

/**
 * The whole destination list, because the API **replaces** it. A three-way merge: `filled` is what
 * this form was filled with, `forms` what it holds, `current` what the panel holds now. Diffing
 * against live state instead would drop an entry another client had just added.
 */
export function destinationsPatch(
  current: DestinationStatusView[],
  forms: DestinationForm[],
  filled?: DestinationForm[],
): Patch | null {
  const merged = mergeReplacedList({
    filled,
    draft: forms,
    live: current.map(destinationBaseline),
    key: destination => destination.id,
  })
  return merged === null ? null : { destinations: merged.map(destinationWire) }
}

/**
 * The destinations both this form and another client changed. One value would have to lose, so the
 * save refuses and names the entry.
 */
export function destinationConflicts(
  current: DestinationStatusView[],
  forms: DestinationForm[],
  filled?: DestinationForm[],
): string[] {
  return replacedListConflicts({
    filled,
    draft: forms,
    live: current.map(destinationBaseline),
    key: destination => destination.id,
  })
}

/**
 * The independently filled blocks of each form. The control view comes from the state stream and
 * the rest from `/api/settings`, which lands later, so each block is filled and guarded on its own.
 */
export type GlobalFormBlock = 'control' | 'host' | 'backups'
export type WorkspaceFormBlock = 'defaults' | 'logs' | 'notifications'

/** What a block held when it was last filled; absent means "never filled". */
export type FormSnapshots = Partial<Record<GlobalFormBlock | WorkspaceFormBlock, unknown>>

export function globalBlockSnapshot(form: GlobalSettingsForm, block: GlobalFormBlock): unknown {
  switch (block) {
    case 'control': return { ...form.control, auth: { ...form.auth } }
    case 'host': return { ...form.host }
    case 'backups': return { ...form.backups, offsite: { ...form.backups.offsite } }
  }
}

/** The three independent groups the `control` block covers on screen. */
export type ControlPart = 'listener' | 'auth' | 'tls'

/** One control group's own snapshot, so each can be tracked and reset separately. */
export function controlPartSnapshot(form: GlobalSettingsForm, part: ControlPart): unknown {
  if (part === 'auth')
    return { ...form.auth }
  if (part === 'tls')
    return form.control.tlsEnabled
  return { label: form.control.label, port: form.control.port, host: form.control.host, openBrowser: form.control.openBrowser, updateCheck: form.control.updateCheck, allowedHosts: form.control.allowedHosts }
}

/**
 * Has one control group been edited since its own snapshot? Listener, Authentication and TLS each
 * have their own Reset, and a Reset in one must not re-baseline the others.
 */
export function controlPartEdited(form: GlobalSettingsForm, snapshot: unknown, part: ControlPart): boolean {
  if (snapshot === undefined)
    return false
  const parts = snapshot as Partial<Record<ControlPart, unknown>>
  return isBlockEdited(parts[part], controlPartSnapshot(form, part))
}

/** Re-baseline one control group, leaving the other two pending. */
export function rememberControlPart(form: GlobalSettingsForm, snapshots: FormSnapshots, part: ControlPart): void {
  const current = (snapshots.control ?? {}) as Partial<Record<ControlPart, unknown>>
  snapshots.control = { ...current, [part]: controlPartSnapshot(form, part) }
}

/**
 * Fill one control group from live state, unless that group is being edited. The three groups share
 * one form object, so a fill must never write a field a **different** group's guard owns.
 */
export function syncControlPart(
  form: GlobalSettingsForm,
  snapshots: FormSnapshots,
  view: ControlView,
  part: ControlPart,
): void {
  if (controlPartEdited(form, snapshots.control, part))
    return
  if (part === 'auth')
    Object.assign(form.auth, authBaseline(view.auth))
  else if (part === 'tls')
    form.control.tlsEnabled = view.tls.enabled
  else Object.assign(form.control, listenerBaseline(view))
  rememberControlPart(form, snapshots, part)
}

/**
 * Every field a block owns, copied.
 * **A block's snapshot must cover every field its form holds**: `isBlockEdited` compares the two,
 * and an edit to an omitted field is silently overwritten by the next state frame.
 */
export function workspaceBlockSnapshot(form: WorkspaceSettingsForm, block: WorkspaceFormBlock): unknown {
  switch (block) {
    case 'defaults': return {
      ...form.defaults,
      restart: { ...form.defaults.restart },
      health: cloneHealth(form.defaults.health),
      stop: { ...form.defaults.stop },
    }
    case 'logs': return { ...form.logs }
    /** The whole block: the general policy, the quiet hours **and** the destination list. */
    case 'notifications': return {
      policy: { ...form.policy },
      quiet: { ...form.quiet },
      destinations: form.destinations.map(destination => ({ ...destination, policy: { ...destination.policy } })),
    }
  }
}

/**
 * The destination list this block was filled with, or `undefined` when it never was. The merge
 * needs it to tell this form's deletions from another client's additions.
 */
export function filledDestinations(snapshot: unknown): DestinationForm[] | undefined {
  if (snapshot === undefined || snapshot === null || typeof snapshot !== 'object')
    return undefined
  const destinations = (snapshot as { destinations?: unknown }).destinations
  return Array.isArray(destinations) ? (destinations as DestinationForm[]) : undefined
}

export function listenerChanged(view: ControlView, form: GlobalSettingsForm): boolean {
  return view.label !== form.control.label
    || view.port !== form.control.port
    || view.host !== form.control.host
    || view.openBrowser !== form.control.openBrowser
    || (view.updateCheck ?? false) !== form.control.updateCheck
    || (view.allowedHosts ?? []).join('\n') !== linesToArray(form.control.allowedHosts).join('\n')
}

export function tlsChanged(view: ControlView, form: GlobalSettingsForm): boolean {
  return view.tls.enabled !== form.control.tlsEnabled
}

export function authChanged(view: ControlView, form: GlobalSettingsForm): boolean {
  return countLeaves(diffFields({ ...authBaseline(view.auth) }, { ...form.auth })) > 0
}

/**
 * A millisecond setting edited in **seconds**. Only the box changes; use it for a field whose
 * schema floor is a second or more, because rounding eats a sub-second value.
 */
export function secondsModel(
  get: () => number,
  set: (value: number) => void,
  fallbackMs: number,
): WritableComputedRef<number | null> {
  return computed<number | null>({
    get: () => msToSeconds(get()),
    set: (value) => {
      set(value === null || Number.isNaN(value) ? fallbackMs : secondsToMs(value))
    },
  })
}

/** `NumberField` speaks `number | null`; stored config never carries null. */
export function numberModel(
  get: () => number,
  set: (value: number) => void,
  fallback: number,
): WritableComputedRef<number | null> {
  return computed<number | null>({
    get,
    set: (value) => {
      set(value === null || Number.isNaN(value) ? fallback : value)
    },
  })
}

export interface FollowedMove {
  /** The browser is on its way to the new address: leave the page as it is. */
  leaving: boolean
  failure: string | null
}

/** Follows a panel that restarts or moves its own listener, saying so while it is away. */
export async function followRebinding(result: ListenerMove): Promise<FollowedMove> {
  const target = moveTarget(result)
  if (target === null)
    return { leaving: false, failure: null }
  const toasts = useToasts()
  const waiting = toasts.push({
    tone: 'info',
    title: t('settings.rebind.reconnecting'),
    description: target === window.location.origin ? undefined : t('settings.rebind.moving', { target }),
  }, 15_000)
  const outcome = await followMove(target)
  if (outcome === 'leaving')
    return { leaving: true, failure: null }
  toasts.dismiss(waiting)
  if (outcome === 'failed')
    return { leaving: false, failure: t('settings.rebind.failed', { target }) }
  toasts.success(t('settings.rebind.reconnected'))
  return { leaving: false, failure: null }
}
