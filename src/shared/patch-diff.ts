import type { ServerConfig } from './contracts'

const NESTED_GROUPS = ['restart', 'health', 'stop'] as const

export type Patch = Record<string, unknown>

/**
 * A `null` counts as "nothing here" wherever it sits, and key order never matters: a form carries
 * `null` where the config has no key, and that is not a change.
 */
function same(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b))
}

function normalize(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(normalize)
  if (value !== null && typeof value === 'object') {
    const members: Record<string, unknown> = {}
    for (const key of Object.keys(value).sort()) {
      const member = (value as Record<string, unknown>)[key]
      if (member === undefined || member === null)
        continue
      members[key] = normalize(member)
    }
    return members
  }
  return value ?? null
}

/** Keeps only the fields that differ from `current`; nested groups list only their changed sub-keys. */
export function diffFields(current: Patch, next: Patch, nested: readonly string[] = []): Patch {
  const patch: Patch = {}

  for (const [key, value] of Object.entries(next)) {
    if (nested.includes(key)) {
      const before = (current[key] ?? {}) as Patch
      const changed: Patch = {}
      for (const [innerKey, innerValue] of Object.entries((value ?? {}) as Patch)) {
        if (!same(before[innerKey], innerValue))
          changed[innerKey] = innerValue
      }
      if (Object.keys(changed).length > 0)
        patch[key] = changed
      continue
    }

    if (!same(current[key], value))
      patch[key] = value
  }

  return patch
}

/**
 * A replaced list (`destinations`, `routes`) is all-or-nothing on the wire, so whether to send it is
 * judged against the list the form was **filled with**, never live state. `filled` absent means never
 * filled: its `[]` must not travel, as that deletes every entry.
 */
export interface ReplacedListMerge<T> {
  /** Absent means the list was never filled. */
  filled: readonly T[] | undefined
  draft: readonly T[]
  live: readonly T[]
  /** One entry's identity; entries sharing a key are the same entry. */
  key: (entry: T) => string
}

/**
 * Entries this form **and** the panel both changed since `filled`. The merge keeps a concurrent
 * addition but not a concurrent edit, so the caller refuses the save instead of choosing.
 */
export function replacedListConflicts<T>({ filled, draft, live, key }: ReplacedListMerge<T>): string[] {
  if (filled === undefined)
    return []

  const liveByKey = new Map(live.map(entry => [key(entry), entry]))
  const draftByKey = new Map(draft.map(entry => [key(entry), entry]))

  const clashes: string[] = []
  for (const base of filled) {
    const id = key(base)
    const held = draftByKey.get(id)
    const now = liveByKey.get(id)
    if (held !== undefined && now !== undefined && !same(base, held) && !same(base, now))
      clashes.push(id)
  }
  return clashes
}

/**
 * The list to send, or `null` when this form changed nothing: the draft plus any entry that appeared
 * meanwhile, so a concurrent addition is not deleted.
 */
export function mergeReplacedList<T>({ filled, draft, live, key }: ReplacedListMerge<T>): T[] | null {
  if (filled === undefined || same(filled, draft))
    return null

  const filledKeys = new Set(filled.map(key))
  // Appended, so the form's own order and edits are untouched.
  const arrived = live.filter(entry => !filledKeys.has(key(entry)) && !draft.some(held => key(held) === key(entry)))
  return [...draft, ...arrived]
}

/**
 * A settings block's patch, against what the form was **filled** with, so another client's change is
 * not sent back as this form's. `filled` absent: the diff is against `live`.
 */
export function patchSinceFilled(live: Patch, filled: Patch | undefined, next: Patch, nested: readonly string[] = []): Patch {
  if (filled === undefined)
    return diffFields(live, next, nested)
  const own = diffFields(filled, next, nested)
  for (const [key, value] of Object.entries(own)) {
    if (!Array.isArray(value))
      continue
    const merged = mergeReplacedList<unknown>({
      filled: Array.isArray(filled[key]) ? filled[key] as unknown[] : [],
      draft: value,
      live: Array.isArray(live[key]) ? live[key] as unknown[] : [],
      key: entry => JSON.stringify(entry),
    })
    if (merged === null)
      delete own[key]
    else
      own[key] = merged
  }
  return diffFields(live, own, nested)
}

/** Against the effective config, so an inherited default stays inherited. */
export function diffServerConfig(current: ServerConfig, next: Patch): Patch {
  const before = current as unknown as Patch
  // An absent, `null` and empty label all mean "no name".
  const patch = diffFields({ ...before, label: before.label ?? '' }, next, NESTED_GROUPS)
  if (patch.label === null && (before.label ?? '') === '')
    delete patch.label
  return patch
}

export interface FieldChange {
  path: string
  from: unknown
  to: unknown
}

export function flattenLeaves(value: unknown, prefix = ''): Array<{ path: string, value: unknown }> {
  if (value === null || typeof value !== 'object' || Array.isArray(value))
    return [{ path: prefix, value }]
  return Object.entries(value as Record<string, unknown>)
    .flatMap(([key, inner]) => flattenLeaves(inner, prefix.length === 0 ? key : `${prefix}.${key}`))
}

/** Each changed leaf, before and after; a leaf the snapshot lacks shows as unset. */
export function describeChanges(patch: Patch, current: Patch): FieldChange[] {
  const before = new Map(flattenLeaves(current).map(entry => [entry.path, entry.value]))
  return flattenLeaves(patch).map(entry => ({
    path: entry.path,
    from: before.get(entry.path),
    to: entry.value,
  }))
}

export function countLeaves(patch: Patch): number {
  let total = 0
  for (const value of Object.values(patch)) {
    if (value !== null && typeof value === 'object' && !Array.isArray(value))
      total += countLeaves(value as Patch)
    else total += 1
  }
  return total
}

/** One value in a change review; `unset` is the UI's word for a leaf the snapshot lacks. */
export function changeText(value: unknown, unset: string): string {
  if (value === undefined)
    return unset
  return typeof value === 'string' ? value : JSON.stringify(value)
}

/**
 * True when a form block was filled from live state and edited since, so the next frame must leave it
 * alone. A block that was never filled is always free: its schema defaults differ from the live config
 * and would otherwise read as a pending edit.
 */
export function isBlockEdited(snapshot: unknown, current: unknown): boolean {
  return snapshot !== undefined && JSON.stringify(snapshot) !== JSON.stringify(current)
}
