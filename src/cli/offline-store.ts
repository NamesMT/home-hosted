/**
 * A workspace's servers config, opened for a write while no panel is running — what `add`, `edit`
 * and `rm` fall back to. The same checks every offline write needs: the workspace exists, the file
 * reads, and it needs no migration first.
 */
import type { WorkspaceStore } from '#src/config/store'
import { fail, invocation } from '#src/cli/io'

export async function openOfflineStore(workspace?: string, options: { write?: boolean } = {}): Promise<{ id: string, store: WorkspaceStore }> {
  const fs = await import('node:fs')
  const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  const { WorkspaceRegistry } = await import('#src/config/workspaces')
  const { WorkspaceStore: Store } = await import('#src/config/store')
  const { workspaceServersPath, workspaceSettingsPath, workspacesPath } = await import('#src/helpers/paths')

  const id = workspace === undefined || workspace.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspace
  if (fs.existsSync(workspacesPath)) {
    const registry = new WorkspaceRegistry(workspacesPath)
    registry.load({ write: false })
    if (registry.configError !== null)
      fail(`cannot read ${workspacesPath}: ${registry.configError}`)
    if (!registry.all().some(known => known.id === id))
      fail(`unknown workspace "${id}" (known: ${registry.all().map(known => known.id).join(', ')})`)
  }
  else if (id !== 'default') {
    fail(`unknown workspace "${id}" — this home has only the default workspace`)
  }

  const store = new Store(id, workspaceSettingsPath(id), workspaceServersPath(id))
  store.load(options.write === false ? { write: false } : undefined)
  if (options.write !== false && store.pendingMigrations.length > 0)
    fail(`${store.path} needs ${store.pendingMigrations.length} migration(s) first — \`${invocation()} migrate\``)
  if (store.configError !== null)
    fail(`cannot use ${store.path}: ${store.configError}`)
  return { id, store }
}
