import type { DestinationStatusView, LogsConfig, NotificationView, ServerDefaults, WorkspaceSettingsPatch } from '@shared/contracts'
import type { Patch } from '@shared/patch-diff'
import type { QuietHoursForm } from '@shared/quiet-hours-form'
import { repairNumbers } from '@shared/form-repair'
import { mergeReplacedList, patchSinceFilled } from '@shared/patch-diff'
import { quietHoursPatch } from '@shared/quiet-hours-form'

/**
 * The workspace-scoped settings patch. Everything here is pure, so what a save writes is testable
 * without mounting the page: the view hands in its form and its snapshots.
 */

/** The general notification block as the page edits it. */
export interface PolicyDraft {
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

/** One destination as the config carries it: the status row minus its derived fields. */
export type DestinationDraft = Omit<DestinationStatusView, 'lastResult' | 'lastResultAt'>

/** Server defaults as the page edits them: the three lifecycle groups live as typed objects. */
export interface DefaultsForm {
  enabled: boolean
  autostart: boolean
  bind: ServerDefaults['bind']
  onPortConflict: ServerDefaults['onPortConflict']
  logBufferLines: number
  restart: ServerDefaults['restart']
  health: ServerDefaults['health']
  stop: ServerDefaults['stop']
}

export interface LogsForm {
  persist: boolean
  maxBytes: number
  keep: number
}

export interface NotificationsForm {
  policy: PolicyDraft
  quiet: QuietHoursForm
  destinations: DestinationDraft[]
}

export interface WorkspaceSettingsForm {
  defaults: DefaultsForm
  logs: LogsForm
  notifications: NotificationsForm
}

/** What each block held when the page last filled it; absent means "never filled". */
export type WorkspaceFormSnapshots = Partial<Record<'defaults' | 'logs' | 'notifications', unknown>>

/** A copy of the health group, nested `http` included. */
export function cloneHealth(health: ServerDefaults['health']): ServerDefaults['health'] {
  return { ...health, http: { ...health.http } }
}

/** The general block as the form holds it. */
export function policyConfig(status: Omit<PolicyDraft, 'onDdns' | 'onBackup' | 'onCertificate' | 'onAccess'> & { onDdns?: boolean, onBackup?: boolean, onCertificate?: boolean, onAccess?: boolean }): PolicyDraft {
  return {
    onCrash: status.onCrash,
    onUnhealthy: status.onUnhealthy,
    onForcedRestart: status.onForcedRestart,
    onRecovered: status.onRecovered,
    onHost: status.onHost,
    // A panel from before DDNS sends no flag; absent means "on".
    onDdns: status.onDdns !== false,
    onBackup: status.onBackup !== false,
    onCertificate: status.onCertificate !== false,
    onAccess: status.onAccess !== false,
    cooldownMs: status.cooldownMs,
  }
}

/**
 * One destination in the shape the API *stores*, the only shape a diff may compare: `tokenSet` is
 * derived and never written, and the policy columns are written only for a destination that carries
 * its own. Otherwise every untouched row looks edited.
 */
export function destinationWire(entry: DestinationDraft): Record<string, unknown> {
  return {
    kind: entry.kind,
    id: entry.id,
    enabled: entry.enabled,
    useOwnSettings: entry.useOwnSettings,
    ...(entry.kind === 'telegram' ? { chatId: entry.chatId } : { url: entry.url, method: entry.method, format: entry.format, headers: entry.headers }),
    ...(entry.useOwnSettings
      ? { onCrash: entry.onCrash, onUnhealthy: entry.onUnhealthy, onForcedRestart: entry.onForcedRestart, onRecovered: entry.onRecovered, onHost: entry.onHost, onDdns: entry.onDdns, cooldownMs: entry.cooldownMs }
      : {}),
    // Sent only when off: the list is replaced, so absent means on, and an older panel refuses the keys.
    ...(entry.useOwnSettings && entry.onBackup === false ? { onBackup: false } : {}),
    ...(entry.useOwnSettings && entry.onCertificate === false ? { onCertificate: false } : {}),
    ...(entry.useOwnSettings && entry.onAccess === false ? { onAccess: false } : {}),
  }
}

/** One destination as the form holds it, with the view's nullable columns resolved. */
export function destinationConfig(row: DestinationStatusView): DestinationDraft {
  return {
    id: row.id,
    kind: row.kind,
    enabled: row.enabled,
    useOwnSettings: row.useOwnSettings,
    chatId: row.chatId ?? '',
    tokenSet: row.tokenSet,
    url: row.url ?? '',
    method: row.method ?? 'POST',
    format: row.format ?? 'json',
    headers: row.headers ?? '',
    ...policyConfig(row),
  }
}

/**
 * The destination list this block was filled with, or `undefined` when it never was. The merge
 * needs it to tell this form's deletions from another client's additions.
 */
export function filledDestinations(snapshot: unknown): DestinationDraft[] | undefined {
  if (snapshot === null || typeof snapshot !== 'object')
    return undefined
  const destinations = (snapshot as { destinations?: unknown }).destinations
  return Array.isArray(destinations) ? (destinations as DestinationDraft[]) : undefined
}

/**
 * An emptied number box reports `''`, which the patch schema rejects for the whole body. Put the
 * live value back first, so the field drops out of the diff instead of failing the save.
 */
export function repairWorkspaceForm(form: WorkspaceSettingsForm, defaults: ServerDefaults, live: { logs: LogsConfig, notifications: NotificationView } | null): void {
  repairNumbers(form.defaults as unknown as Record<string, unknown>, defaults as unknown as Record<string, unknown>)
  if (live === null)
    return
  repairNumbers(form.logs as unknown as Record<string, unknown>, live.logs as unknown as Record<string, unknown>)
  repairNumbers(
    form.notifications.policy as unknown as Record<string, unknown>,
    (live.notifications.defaults ?? form.notifications.policy) as unknown as Record<string, unknown>,
  )
}

export interface WorkspacePatchInput {
  form: WorkspaceSettingsForm
  defaults: ServerDefaults
  /** The live workspace view, or null before the first frame. */
  live: { logs: LogsConfig, notifications: NotificationView } | null
  snapshots: WorkspaceFormSnapshots
}

/**
 * What a workspace save writes: the form minus everything equal to what it was **filled** with.
 * Diffing against live state instead would write the old value back over another client's change.
 */
export function buildWorkspacePatch(input: WorkspacePatchInput): WorkspaceSettingsPatch {
  const { form, defaults, live, snapshots } = input
  const patch: WorkspaceSettingsPatch = {}

  const defaultsPatch = patchSinceFilled(
    defaults as unknown as Patch,
    snapshots.defaults as Patch | undefined,
    { ...form.defaults } as unknown as Patch,
    ['restart', 'health', 'stop'],
  )
  if (Object.keys(defaultsPatch).length > 0)
    patch.defaults = defaultsPatch as WorkspaceSettingsPatch['defaults']

  if (live !== null) {
    const logsPatch = patchSinceFilled(live.logs as unknown as Patch, snapshots.logs as Patch | undefined, { ...form.logs } as unknown as Patch)
    if (Object.keys(logsPatch).length > 0)
      patch.logs = logsPatch as WorkspaceSettingsPatch['logs']

    // The general block merges; the list is **replaced**, because a merge cannot express removing
    // one. An inheriting destination sends no policy columns: they would be ignored.
    const filledBlock = snapshots.notifications as Partial<NotificationsForm> | undefined
    const policy = patchSinceFilled(
      policyConfig(live.notifications.defaults ?? form.notifications.policy) as unknown as Patch,
      filledBlock?.policy as Patch | undefined,
      { ...form.notifications.policy } as unknown as Patch,
    )
    const notificationsPatch: Patch = {
      ...(Object.keys(policy).length === 0 ? {} : { defaults: policy }),
      ...quietHoursPatch(live.notifications.quietHours, form.notifications.quiet, filledBlock?.quiet),
    }
    // The list travels only when *this form* changed it, merged against what it was filled with, or
    // a save would delete a destination another client added while the page was open.
    const filled = filledDestinations(snapshots.notifications)
    const destinations = mergeReplacedList({
      filled,
      draft: form.notifications.destinations,
      live: (live.notifications.destinations ?? []).map(destinationConfig),
      key: entry => entry.id,
    })
    if (destinations !== null)
      notificationsPatch.destinations = destinations.map(destinationWire)
    if (Object.keys(notificationsPatch).length > 0)
      patch.notifications = notificationsPatch as WorkspaceSettingsPatch['notifications']
  }

  return patch
}
