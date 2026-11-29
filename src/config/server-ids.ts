import { readStateFile } from '#src/helpers/config-text'
import { isRecord } from '#src/shared/shape'

/**
 * The server ids `servers.config.json` declares, or `null` when the file cannot answer. Read-only
 * (never seeds) and tolerant; entries are not validated, since a bad entry still logs under its id.
 */
export function readDeclaredServerIds(file: string): string[] | null {
  let parsed: unknown
  try {
    parsed = JSON.parse(readStateFile(file))
  }
  catch {
    return null
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.servers))
    return null

  const ids: string[] = []
  for (const entry of parsed.servers) {
    if (isRecord(entry) && typeof entry.id === 'string' && entry.id.length > 0)
      ids.push(entry.id)
  }
  return ids
}
