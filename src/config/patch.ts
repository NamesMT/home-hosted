import { isRecord } from '#src/shared/shape'

/** Nested groups a patch merges into instead of replacing. */
export const SERVER_MERGE_KEYS = new Set(['restart', 'health', 'stop'])
export const CONTROL_MERGE_KEYS = new Set(['auth', 'tls'])
/** The general block merges key by key; `destinations` is a list a patch replaces. */
export const NOTIFICATION_MERGE_KEYS = new Set(['defaults'])
/** The DDNS lists are replaced; only its two IP-family groups merge. */
export const DDNS_MERGE_KEYS = new Set(['ipv4', 'ipv6'])
/** The proxy's one nested group; `routes` and `certificates` are lists a patch replaces. */
export const PROXY_MERGE_KEYS = new Set(['dns01'])
/** Backups' nested groups merge, so a patch sending only `intervalMs` keeps the retention. */
export const BACKUP_MERGE_KEYS = new Set(['schedule', 'offsite'])
export const EMPTY_MERGE_KEYS = new Set<string>()

export function applyPatch(target: Record<string, unknown>, patch: Record<string, unknown>, mergeKeys: Set<string>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined)
      continue
    // A group the target lacks is merged into an empty one, so a `null` in it clears nothing rather
    // than being stored.
    if (mergeKeys.has(key) && isRecord(value)) {
      target[key] = mergeGroup(isRecord(target[key]) ? target[key] : {}, value)
      continue
    }
    // An explicit `null` removes the key, as it does inside a group.
    if (value === null) {
      delete target[key]
      continue
    }
    target[key] = value
  }
}

/**
 * `deploy` is replaced whole, but a client older than `deploy.secretEnv`, `deploy.undo` or `deploy.hookBranch` sends it without
 * them on any save: then the stored ones stay, except secrets the entry no longer declares. An empty one clears it.
 */
export function keepDeployExtras(before: Record<string, unknown>, after: Record<string, unknown>): void {
  if (!isRecord(before.deploy) || !isRecord(after.deploy))
    return
  const { secretEnv, undo, hookBranch } = before.deploy
  const declared: unknown[] = Array.isArray(after.secretEnv) ? after.secretEnv : []
  after.deploy = {
    ...(Array.isArray(undo) ? { undo } : {}),
    ...(typeof hookBranch === 'string' ? { hookBranch } : {}),
    ...(Array.isArray(secretEnv) ? { secretEnv: secretEnv.filter(name => declared.includes(name)) } : {}),
    ...after.deploy,
  }
}

/** Merges one nested group recursively (`health.http` is its own group); `null` removes a key. */
export function mergeGroup(target: Record<string, unknown>, patch: Record<string, unknown>): Record<string, unknown> {
  const merged = { ...target }
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined)
      continue
    if (value === null) {
      delete merged[key]
      continue
    }
    // Into an empty group when there is none yet, so a nested `null` is dropped rather than stored.
    if (isRecord(value)) {
      merged[key] = mergeGroup(isRecord(merged[key]) ? merged[key] as Record<string, unknown> : {}, value)
      continue
    }
    merged[key] = value
  }
  return merged
}
