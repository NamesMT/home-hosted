/**
 * The config schema this release understands, shared by every `meta`-stamped file. Bump it only for a
 * change an older release cannot ignore, and add the lifting step to `configMigrations`.
 *
 * 1 — up to 0.6.x plus the `meta` block; unstamped files are schema 1.
 * 2 — notifications became one typed `destinations` list with shared `notifications.defaults`.
 */
import { LEGACY_TELEGRAM_ID } from '#src/config/secrets'

export const CONFIG_SCHEMA = 2

/** A literal, not `CONFIG_SCHEMA`: an unstamped file predates the stamp and must run every migration. */
export const UNSTAMPED_SCHEMA = 1

export type RawConfig = Record<string, unknown>

export type ConfigKind = 'global-settings' | 'workspace-settings' | 'servers'

export interface ConfigMigration {
  /** The schema this step produces; steps run in ascending order. */
  to: number
  /** The files it changes; a file of another kind is lifted by a restamp alone. Omitted: every kind. */
  kinds?: readonly ConfigKind[]
  /** One line, printed by `migrate` before anything is written. */
  describe: string
  apply: (config: RawConfig) => RawConfig
}

/**
 * Schema 1 → 2. Ids are kept so cooldowns, last results and tokens still match, and `useOwnSettings`
 * is true on every migrated destination because each one carried its own toggles before.
 */
function notificationsToDestinations(config: RawConfig): RawConfig {
  const notifications = config.notifications
  if (notifications === null || typeof notifications !== 'object' || Array.isArray(notifications))
    return config

  const group = notifications as Record<string, unknown>
  // Already migrated, or a shape this step does not know: leave it to the reader.
  if (group.destinations !== undefined || (group.telegram === undefined && group.webhooks === undefined))
    return config

  const destinations: Array<Record<string, unknown>> = []
  const telegram = group.telegram
  if (telegram !== null && typeof telegram === 'object') {
    const { enabled, chatId, ...policy } = telegram as Record<string, unknown>
    destinations.push({ kind: 'telegram', id: LEGACY_TELEGRAM_ID, enabled: enabled ?? false, chatId: chatId ?? '', useOwnSettings: true, ...policy })
  }
  if (Array.isArray(group.webhooks)) {
    for (const entry of group.webhooks) {
      if (entry === null || typeof entry !== 'object')
        continue
      destinations.push({ kind: 'webhook', useOwnSettings: true, ...(entry as Record<string, unknown>) })
    }
  }

  const next: Record<string, unknown> = { ...group, destinations }
  delete next.telegram
  delete next.webhooks
  return { ...config, notifications: next }
}

/** Every published migration, oldest first. A step is never removed. */
export const configMigrations: ConfigMigration[] = [
  {
    to: 2,
    kinds: ['workspace-settings'],
    describe: 'notifications: fold the Telegram singleton and the webhook list into one `destinations` list, with a shared `defaults` block',
    apply: notificationsToDestinations,
  },
]

export interface MigrationPlan {
  from: number
  to: number
  steps: ConfigMigration[]
  /** The file was written by a release newer than this one. */
  tooNew: boolean
  /** The schema the steps actually reach; differs from `to` when the chain has a gap. */
  reached: number
}

export interface MigrationOptions {
  migrations?: ConfigMigration[]
  to?: number
  /** The file being planned for; only steps that change that kind are pending. Omitted: every step. */
  kind?: ConfigKind
}

export function planConfigMigrations(from: number, options: MigrationOptions = {}): MigrationPlan {
  const to = options.to ?? CONFIG_SCHEMA
  const migrations = options.migrations ?? configMigrations
  const chain = migrations
    .filter(migration => migration.to > from && migration.to <= to)
    .sort((a, b) => a.to - b.to)
  const kind = options.kind
  const steps = kind === undefined ? chain : chain.filter(migration => migration.kinds?.includes(kind) ?? true)
  // Measured over the whole chain: a step that skips this kind still carries the schema forward.
  return { from, to, steps, tooNew: from > to, reached: chain.at(-1)?.to ?? from }
}

/** Applies the plan in order and stamps `meta.schema` with what it reached; the caller writes the result. */
export function applyConfigMigrations(config: RawConfig, from: number, options: MigrationOptions = {}): { config: RawConfig, applied: ConfigMigration[] } {
  const plan = planConfigMigrations(from, options)
  let current = config
  for (const step of plan.steps)
    current = step.apply(current)
  if (plan.steps.length === 0)
    return { config: current, applied: plan.steps }

  const meta = current.meta !== null && typeof current.meta === 'object' && !Array.isArray(current.meta)
    ? current.meta as Record<string, unknown>
    : {}
  return { config: { ...current, meta: { ...meta, schema: plan.reached } }, applied: plan.steps }
}
