import { readStateFile } from '#src/helpers/config-text'
import { DEFAULT_WORKSPACE_ID } from '#src/helpers/paths'
import { isRecord } from '#src/shared/shape'

/**
 * The workspace ids a registry file declares, for a command that needs nothing else of it: checked by
 * hand, because the schemas cost a short command more than all its other work. `parseWorkspacesFile` is
 * the rule, and `test/config/workspace-ids.test.ts` holds the two to one answer.
 */

const ID = /^[a-z0-9][a-z0-9_-]*$/

function isEntry(value: unknown): value is { id: string } {
  return isRecord(value) && typeof value.id === 'string' && ID.test(value.id)
    && typeof value.label === 'string' && value.label.length >= 1 && value.label.length <= 60
}

function isMeta(value: unknown): boolean {
  // The schema takes an empty list for an object, and nothing in one.
  if (typeof value !== 'object' || value === null || (Array.isArray(value) && value.length > 0))
    return false
  const { writtenBy = '', schema = 1 } = value as { writtenBy?: unknown, schema?: unknown }
  return typeof writtenBy === 'string' && typeof schema === 'number' && Number.isInteger(schema) && schema >= 1
}

/** `null` when the panel would refuse the document. Unknown keys are fine: a newer release wrote them. */
export function declaredWorkspaceIds(raw: unknown): string[] | null {
  if (!isRecord(raw) || !Array.isArray(raw.workspaces) || !raw.workspaces.every(isEntry))
    return null
  if ((raw.$schema !== undefined && typeof raw.$schema !== 'string') || (raw.meta !== undefined && !isMeta(raw.meta)))
    return null
  return raw.workspaces.map(entry => entry.id)
}

/**
 * The workspace a command acts in when none was named: `default` if declared, else the first one.
 * The one rule for the panel and the CLI alike.
 */
export function defaultWorkspaceId(workspaces: ReadonlyArray<Readonly<{ id: string }>>): string {
  return workspaces.find(entry => entry.id === DEFAULT_WORKSPACE_ID)?.id ?? workspaces[0]?.id ?? DEFAULT_WORKSPACE_ID
}

/**
 * The ids a registry declares, or `null` when it cannot answer (unreadable or empty, which the panel
 * treats as `default`), so a caller can tell "no such workspace" from "cannot tell".
 */
export function readWorkspaceIds(file: string): string[] | null {
  try {
    const ids = declaredWorkspaceIds(JSON.parse(readStateFile(file)))
    return ids === null || ids.length === 0 ? null : ids
  }
  catch {
    return null
  }
}

/** `defaultWorkspaceId` from a registry file with no panel; missing, unparseable or empty means `default`. */
export function readDefaultWorkspaceId(file: string): string {
  return defaultWorkspaceId((readWorkspaceIds(file) ?? []).map(id => ({ id })))
}
