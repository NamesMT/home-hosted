import { shellQuote } from '#src/helpers/shell'

/** The id rule of servers, jobs and workspaces, restated so a light command need not load a schema. */
const ID = /^[a-z0-9][a-z0-9_-]*$/

export interface EntryRef {
  id: string
  /** Absent when neither the reference nor `-w` names one: the panel's default workspace. */
  workspace?: string
}

/**
 * `<id>` or `<workspace>/<id>`, for a command that only reads. Both parts are checked, because an
 * unchecked one becomes a file path (`../../x`). A `-w` that names another workspace is refused.
 */
export function parseEntryRef(raw: string, workspace?: string): EntryRef | { error: string } {
  const ref = raw.trim()
  const flag = workspace?.trim() || undefined
  const slash = ref.indexOf('/')
  const id = slash === -1 ? ref : ref.slice(slash + 1)
  const named = slash === -1 ? undefined : ref.slice(0, slash)
  if (id.length === 0)
    return { error: 'the id is empty' }
  for (const [what, value] of [['workspace', named], ['workspace', flag], ['id', id]] as const) {
    if (value !== undefined && !ID.test(value))
      return { error: `invalid ${what} ${JSON.stringify(value)} — lowercase letters, digits, - and _, starting with a letter or digit` }
  }
  if (named !== undefined && flag !== undefined && named !== flag)
    return { error: `"${ref}" names workspace "${named}", but --workspace says "${flag}" — give one of them` }
  const chosen = named ?? flag
  return { id, ...(chosen === undefined ? {} : { workspace: chosen }) }
}

/** ` -w <workspace>` for a hint a person pastes, or nothing in the default workspace. */
export function workspaceFlag(workspace: string | undefined): string {
  if (workspace === undefined || workspace.length === 0)
    return ''
  return ` -w ${ID.test(workspace) ? workspace : shellQuote(workspace)}`
}
