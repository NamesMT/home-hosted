/**
 * A workspace's servers config, opened while no panel is running: the one way every offline command
 * does it. The workspace exists, the file reads, and a write needs no migration first.
 */
import type { WorkspaceStore } from '#src/config/store'
import { fail, invocation } from '#src/cli/io'
import { errorMessage } from '#src/shared/error-message'

export interface OfflineStore {
  id: string
  store: WorkspaceStore
}

/** `{ write: false }` for a command that only reads: a missing file is then read as its seed, never created. */
interface OpenOptions {
  write?: boolean
}

/** Throws the refusal, for a caller that goes on after one (`import` fails that entry only). */
export async function openWorkspaceStore(workspace?: string, options: OpenOptions = {}): Promise<OfflineStore> {
  const fs = await import('node:fs')
  const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  const { WorkspaceRegistry } = await import('#src/config/workspaces')
  const { WorkspaceStore: Store } = await import('#src/config/store')
  const { workspaceServersPath, workspaceSettingsPath, workspacesPath } = await import('#src/helpers/paths')

  const id = workspace === undefined || workspace.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspace
  // Before the store: it would seed files for a workspace nobody declared, or read a removed one's.
  if (fs.existsSync(workspacesPath)) {
    const registry = new WorkspaceRegistry(workspacesPath)
    registry.load({ write: false })
    if (registry.configError !== null)
      throw new Error(`cannot read ${workspacesPath}: ${registry.configError}`)
    if (!registry.all().some(known => known.id === id))
      throw new Error(`unknown workspace "${id}" (known: ${registry.all().map(known => known.id).join(', ')})`)
  }
  else if (id !== 'default') {
    throw new Error(`unknown workspace "${id}" — this home has only the default workspace`)
  }

  const store = new Store(id, workspaceSettingsPath(id), workspaceServersPath(id))
  store.load(options.write === false ? { write: false } : undefined)
  if (options.write !== false && store.pendingMigrations.length > 0)
    throw new Error(`${store.path} needs ${store.pendingMigrations.length} migration(s) first — \`${invocation()} migrate\``)
  if (store.configError !== null)
    throw new Error(`cannot use ${store.path}: ${store.configError}`)
  return { id, store }
}

/** The same, ending the command on a refusal. */
export async function openOfflineStore(workspace?: string, options: OpenOptions = {}): Promise<OfflineStore> {
  try {
    return await openWorkspaceStore(workspace, options)
  }
  catch (error) {
    fail(errorMessage(error))
  }
}
