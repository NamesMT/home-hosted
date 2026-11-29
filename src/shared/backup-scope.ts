import type { BackupScope } from './contracts'

/** `only` is `--include` and `except` is `--all --exclude`; an absent scope is the full default. */
export function scopeSelection(scope: BackupScope | undefined): { include?: string[], exclude?: string[] } {
  if (scope === undefined)
    return {}
  return scope.mode === 'only' ? { include: [...scope.ids] } : { exclude: [...scope.ids] }
}

/**
 * The one "is this id selected" rule for create, restore, the control plan and both UIs. `include`
 * omitted means everything; `exclude` applies after it, and covers every id beneath an excluded one.
 */
export function selectionOf(options: { include?: readonly string[], exclude?: readonly string[] }): ((id: string) => boolean) & { isExcluded: (id: string) => boolean } {
  const wanted = options.include === undefined ? null : new Set(options.include)
  const unwanted = new Set(options.exclude ?? [])
  const isExcluded = (id: string): boolean =>
    unwanted.has(id) || [...unwanted].some(entry => id.startsWith(`${entry}:`))
  const selects = ((id: string): boolean => {
    if (isExcluded(id))
      return false
    // Downwards only: naming `a` selects `a:b`, never the reverse, or a whole-entry item would
    // replace a file the person asked to touch one field of.
    return wanted === null || wanted.has(id) || [...wanted].some(entry => id.startsWith(`${entry}:`))
  }) as ((id: string) => boolean) & { isExcluded: (id: string) => boolean }
  selects.isExcluded = isExcluded
  return selects
}

/** A capture-tree entry as a selection sees it; an alias (`config`) names the same item as its id. */
export interface SelectableItem {
  id: string
  /** Coarse ids that select this item too (`config` for `global:settings`). */
  aliases?: readonly string[]
}

/** The panel-wide entries, declared once so the credential guard and the restore agree on aliases. */
export const GLOBAL_RESTORE_ITEMS = {
  settings: { id: 'global:settings', aliases: ['config'] },
  credentials: { id: 'global:secrets', aliases: ['secrets'] },
  tls: { id: 'global:tls', aliases: ['tls'] },
} as const satisfies Record<string, SelectableItem>

/** Whether a selection chooses this item: an exclusion beats an alias, then any of its ids selects it. */
export function selectedBy(
  selects: ((id: string) => boolean) & { isExcluded: (id: string) => boolean },
  item: SelectableItem,
): boolean {
  const aliases = item.aliases ?? []
  const excluded = selects.isExcluded(item.id) || aliases.some(alias => selects.isExcluded(alias))
  return !excluded && (selects(item.id) || aliases.some(alias => selects(alias)))
}

/** Whether a selection reaches anything inside one item: the item, an alias, or a leaf of it. */
export function selectionTouches(
  options: { include?: readonly string[], exclude?: readonly string[] },
  item: SelectableItem,
): boolean {
  const selects = selectionOf(options)
  const prefixes = [item.id, ...(item.aliases ?? [])]
  const namesLeaf = (options.include ?? []).some(id => prefixes.some(prefix => id.startsWith(`${prefix}:`)) && selects(id))
  if (namesLeaf)
    return true
  return selectedBy(selects, item)
}

/**
 * Whether a restore would write the credential store (password and token hashes). Who may do that is
 * the route's decision.
 */
export function selectionWritesCredentials(options: { include?: readonly string[], exclude?: readonly string[] }): boolean {
  return selectionTouches(options, GLOBAL_RESTORE_ITEMS.credentials)
}

export interface ScopeChoice {
  id: string
  selected: boolean
  /** A workspace's leaves, a secrets entry's per-key leaves, or none for a whole-entry item. */
  leaves: ReadonlyArray<{ id: string, selected: boolean }>
}

/** One leaf is enough, and a leaf-less entry stands alone. */
function captures(choice: ScopeChoice): boolean {
  return choice.selected && (choice.leaves.length === 0 || choice.leaves.some(leaf => leaf.selected))
}

function capturesWhole(choice: ScopeChoice): boolean {
  return choice.selected && (choice.leaves.length === 0 || choice.leaves.every(leaf => leaf.selected))
}

/** A wholly-ticked entry travels as its own id, a partial one by leaf. */
export function capturedIds(choices: readonly ScopeChoice[]): string[] {
  return choices.flatMap((choice) => {
    if (capturesWhole(choice))
      return [choice.id]
    if (!captures(choice))
      return []
    return choice.leaves.filter(leaf => leaf.selected).map(leaf => leaf.id)
  })
}

/** The complement, for an exclusion scope: an untouched entry whole, a partial one leaf by leaf. */
export function excludedIds(choices: readonly ScopeChoice[]): string[] {
  return choices.flatMap((choice) => {
    if (!captures(choice))
      return [choice.id]
    if (capturesWhole(choice))
      return []
    return choice.leaves.filter(leaf => !leaf.selected).map(leaf => leaf.id)
  })
}

export type ScopeOutcome
  = | { kind: 'everything' }
    | { kind: 'nothing' }
    | { kind: 'scope', scope: BackupScope }

/**
 * A tree with nothing left out is stored as **no scope**, so a workspace declared later is covered too.
 * `nothing` is refused by the caller: an empty `include` means "everything" to the API.
 */
export function scopeOf(choices: readonly ScopeChoice[], mode: BackupScope['mode']): ScopeOutcome {
  if (choices.length === 0 || capturedIds(choices).length === 0)
    return { kind: 'nothing' }
  if (excludedIds(choices).length === 0)
    return { kind: 'everything' }
  return { kind: 'scope', scope: { mode, ids: mode === 'only' ? capturedIds(choices) : excludedIds(choices) } }
}

export interface ScopeEntry {
  id: string
  items?: ReadonlyArray<{ id: string }>
}

/**
 * Which of `ids` name nothing capturable (an id may be a prefix of one). On a schedule a typo silently
 * narrows (`only`) or widens (`except`) the archive.
 */
export function unknownBackupIds(ids: readonly string[], entries: readonly ScopeEntry[]): string[] {
  const available = entries.flatMap(entry => [entry.id, ...(entry.items ?? []).map(item => item.id)])
  const known = (id: string): boolean => available.some(candidate => candidate === id || candidate.startsWith(`${id}:`))
  return ids.filter(id => !known(id))
}

/** Same ids, same mode, order ignored. */
export function sameScope(a: BackupScope | null | undefined, b: BackupScope | null | undefined): boolean {
  if (a === null || a === undefined || b === null || b === undefined)
    return (a ?? null) === (b ?? null)
  return a.mode === b.mode && [...a.ids].sort().join('\n') === [...b.ids].sort().join('\n')
}
