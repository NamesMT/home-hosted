import type { WorkspaceStore } from '#src/config/store'
import type { ServerConfig } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { ConfigError } from '#src/config/store'
import { configFailure } from '#src/helpers/error'

/**
 * Adds one entry to a workspace, for every caller (`POST /api/servers`, `POST /_hh/servers`, offline
 * `add`). A duplicate id is `409 SERVER_EXISTS`; anything the store refuses is `INVALID_SERVER`.
 */
export function addServerEntry(store: WorkspaceStore, input: Record<string, unknown>): ServerConfig {
  const id = String(input.id)
  if (store.getServer(id) !== undefined)
    throw new DetailedError(`server "${id}" already exists`, { statusCode: 409, code: 'SERVER_EXISTS' })
  try {
    return store.addServer(input)
  }
  catch (error) {
    if (error instanceof ConfigError)
      throw configFailure(error, 'INVALID_SERVER')
    throw error
  }
}

/**
 * Problems that only show when the entry fails to start, reported beside the success.
 *
 * `command` is a program spawned with no shell, so `"node server.js"` names a program with a space.
 * Deliberately conservative: the split is only claimed when the part before the first space is a bare
 * word with no path separator (`C:\Program Files\app.exe` is one program).
 */
export function serverWarnings(entry: Pick<ServerConfig, 'command' | 'args'>): string[] {
  const command = entry.command.trim()
  const first = command.split(/\s+/)[0] ?? ''
  // One word, or a path that legitimately holds a space: nothing to warn about.
  if (first === command || first.includes('/') || first.includes('\\'))
    return []
  return [`\`command\` holds a whole command line ("${command}") — an entry is spawned without a shell, so this asks for a program with exactly that name. Put the program in \`command\` and each argument in \`args\`.`]
}
