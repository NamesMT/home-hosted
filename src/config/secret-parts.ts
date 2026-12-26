import { isRecord } from '#src/shared/shape'

export type SecretScope = 'global' | 'workspace'

export interface SecretPart {
  /** The leaf id: `password`, `apiToken`, `telegram` (bot tokens by destination), `ddns`, or a future top-level key. */
  key: string
  /** The top-level file keys this part carries. `ddns` carries `['ddns', 'ddnsKdf']`. */
  fields: string[]
  scope: SecretScope
}

/** Every secret this release knows about, set or not — the view lists the slots so a person sees one. */
export const KNOWN_SECRET_KEYS: Record<SecretScope, string[]> = {
  global: ['password', 'apiToken'],
  workspace: ['telegram', 'ddns'],
}

/** Never offered as an unknown key, even when found in the other scope's file. */
const ALL_KNOWN_KEYS = new Set(Object.values(KNOWN_SECRET_KEYS).flat())

/** A part carrying more than its own key: `ddnsKdf` is how the sealed DDNS entries are opened. */
const EXTRA_FIELDS: Record<string, string[]> = { ddns: ['ddns', 'ddnsKdf'] }

/**
 * Never captured and never restored. The key to the encrypted archives must not sit in a plain one, and
 * inside an encrypted one it is useless: opening it already took the password.
 */
const NEVER_ARCHIVED = new Set(['backupPassword'])

/**
 * The parts of one scope: known parts first in a fixed order, then any other key present, sorted.
 * An unknown key belongs to the scope asked about, since its file is the only evidence of where it lives.
 */
export function secretParts(scope: SecretScope, present: string[]): SecretPart[] {
  const keys = new Set(present.filter(key => !NEVER_ARCHIVED.has(key)))
  const known = KNOWN_SECRET_KEYS[scope]
  const parts = known
    .filter(key => keys.has(key))
    .map(key => ({ key, fields: EXTRA_FIELDS[key] ?? [key], scope }))
  // A key another part carries (`ddnsKdf`) is offered alone only when its owner is missing.
  const consumed = new Set(parts.flatMap(part => part.fields))
  const rest = [...keys]
    .filter(key => !ALL_KNOWN_KEYS.has(key) && !consumed.has(key))
    .sort()
  return [...parts, ...rest.map(key => ({ key, fields: [key], scope }))]
}

/** Collections a fresh secrets file carries empty; empty, they hold nothing to back up or restore. */
const COLLECTION_KEYS = new Set(['accounts', 'apiTokens', 'serverEnv', 'jobEnv', 'deployHooks'])

export function presentSecretKeys(source: Record<string, unknown>): string[] {
  return Object.entries(source)
    .filter(([key, value]) => {
      if (value === null || value === undefined || NEVER_ARCHIVED.has(key))
        return false
      if (!COLLECTION_KEYS.has(key))
        return true
      return Array.isArray(value) ? value.length > 0 : !isRecord(value) || Object.keys(value).length > 0
    })
    .map(([key]) => key)
}

/** A JSON string carrying only the non-null `fields` of `source`, or null when it carries none. */
export function pickSecrets(source: Record<string, unknown>, fields: string[]): string | null {
  const picked: Record<string, unknown> = {}
  for (const field of fields) {
    const value = source[field]
    if (value !== null && value !== undefined)
      picked[field] = withoutFirstRunPassword(value)
  }
  return Object.keys(picked).length === 0 ? null : JSON.stringify(picked)
}

/**
 * Drops the plaintext first-run secret, from the `password` record or from each of `accounts`: an
 * archive leaves the box, and the hash alone restores the credential.
 */
function withoutFirstRunPassword(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(withoutFirstRunPassword)
  if (!isRecord(value) || !('initial' in value))
    return value
  const { initial: _initial, ...rest } = value
  return rest
}

/** A whole secrets document as an archive may carry it: neither the first-run password nor a never-archived key. `null` when it is not a JSON object. */
export function archivableSecrets(text: string): string | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch {
    return null
  }
  if (!isRecord(parsed))
    return null
  // Returned normalised even when clean, so a caller never falls back to copying the original bytes.
  const kept = Object.fromEntries(Object.entries(parsed).filter(([key]) => !NEVER_ARCHIVED.has(key)))
  for (const key of ['password', 'accounts']) {
    if (key in kept)
      kept[key] = withoutFirstRunPassword(kept[key])
  }
  return `${JSON.stringify(kept)}\n`
}

/** Parses a secrets document, tolerating anything: not-an-object, or broken JSON returns {}. */
export function parseSecrets(text: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(text)
    return isRecord(parsed) ? parsed : {}
  }
  catch {
    return {}
  }
}

/**
 * Merges `piece` into `current`, changing only `fields`; a field absent from `piece` is deleted, so an
 * older archive clears a secret it predates. Does not mutate its arguments.
 */
export function mergeSecrets(current: Record<string, unknown>, piece: Record<string, unknown>, fields: string[]): Record<string, unknown> {
  const merged = { ...current }
  for (const field of fields) {
    const value = piece[field]
    if (value === null || value === undefined)
      delete merged[field]
    else
      merged[field] = value
  }
  return merged
}
