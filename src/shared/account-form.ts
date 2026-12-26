/**
 * The account form's two narrowings, as pure functions, so the stock UI and the NOC console cannot
 * disagree about them:
 *
 * - workspaces — which workspaces an account may use at all (absent = every one);
 * - servers — which server ids it may control and read the logs of (absent = every server, `[]` = none).
 *
 * The server grant is one flat list of ids, not a choice per workspace: the guard compares the id a
 * request names against that list, so `gateway` means `gateway` in every workspace the account may
 * use. The picker therefore offers one checkbox per id, labelled with every workspace that declares
 * it, because an id is unique only inside one.
 */

/** How long a person may give extra scopes for, in minutes; `'0'` is not at all. */
export const TEMPORARY_LENGTHS = ['0', '60', '480', '1440'] as const

/** The scopes worth giving for a while: those the account does not have. `admin` already is all of them. */
export function grantableScopes(all: readonly string[], held: readonly string[]): string[] {
  return held.includes('admin') ? [] : all.filter(scope => !held.includes(scope))
}

/** The `temporary` part of a save; nothing when no length or no scope the account lacks is chosen. */
export function temporaryPatch(length: string, picked: readonly string[], held: readonly string[]): { temporary?: { scopes: string[], minutes: number } } {
  const scopes = grantableScopes(picked, held)
  return length === '0' || scopes.length === 0 ? {} : { temporary: { scopes, minutes: Number(length) } }
}

export interface ServerChoice {
  id: string
  /** The workspaces that declare this id, which a grant covers at once. */
  workspaces: string[]
}

export interface DeclaredServer { workspaceId: string, id: string }

/**
 * The ids a person may grant: those of the workspaces this account may use, grouped by id. A server of
 * a workspace the account cannot reach would be a grant that never applies, so it is not offered; a
 * granted id that no longer exists is kept, so opening an account never silently drops a name.
 */
export function serverChoices(declared: ReadonlyArray<DeclaredServer>, workspaceLimit: readonly string[] | null, granted: readonly string[]): ServerChoice[] {
  const allowed = (workspaceId: string): boolean => workspaceLimit === null || workspaceLimit.includes(workspaceId)
  const byId = new Map<string, string[]>()
  for (const server of declared) {
    if (!allowed(server.workspaceId))
      continue
    byId.set(server.id, [...(byId.get(server.id) ?? []), server.workspaceId])
  }
  for (const id of granted) {
    if (!byId.has(id))
      byId.set(id, [])
  }
  return [...byId.entries()]
    .map(([id, workspaces]) => ({ id, workspaces }))
    .sort((left, right) => left.id.localeCompare(right.id))
}

/** The three states a form can be in, over the API's two: absent is every server, `[]` is none. */
export type ServerMode = 'every' | 'selected' | 'none'

export function serverModeOf(servers: readonly string[] | undefined): ServerMode {
  if (servers === undefined)
    return 'every'
  return servers.length === 0 ? 'none' : 'selected'
}

/** What the form sends for a mode: `null` is absent (every server), `[]` is none, else the ids. */
export function serverGrant(mode: ServerMode, picked: readonly string[]): string[] | null {
  if (mode === 'every')
    return null
  if (mode === 'none')
    return []
  return [...picked]
}

/**
 * Whether a grant is ready to send. `selected` needs one id — an empty selection would mean "none",
 * which is a different choice and has its own mode.
 */
export function serverGrantValid(mode: ServerMode, picked: readonly string[]): boolean {
  return mode !== 'selected' || picked.length > 0
}

/**
 * Whether a form's grant is the one an account already holds, so an untouched list is not re-sent:
 * `null` is absent (every server) and a list is compared as a set, because order is not meaning.
 */
export function sameGrant(current: readonly string[] | undefined, next: readonly string[] | null): boolean {
  if (next === null)
    return current === undefined
  if (current === undefined || current.length !== next.length)
    return false
  const ordered = [...next].sort()
  return [...current].sort().every((id, index) => id === ordered[index])
}

/** One line for the table: every server, none, or the ids it may act on. */
export function serverGrantLabel(servers: readonly string[] | undefined, copy: { every: string, none: string }): string {
  const mode = serverModeOf(servers)
  if (mode === 'every')
    return copy.every
  if (mode === 'none')
    return copy.none
  return (servers ?? []).join(', ')
}
