import type { RestoreContext, ServerRef } from '#src/services/backups/restore-plan'
import type { ServerConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { parseSecrets } from '#src/config/secret-parts'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'
import { liftArchived, readableServersFile } from '#src/services/backups/archived-config'
import { declaredData } from '#src/services/backups/paths'
import { planDataItems } from '#src/services/backups/restore-data'
import { itemWriters, restorableWorkspace, updateSecretsFile } from '#src/services/backups/restore-plan'
import { readText } from '#src/services/backups/sources'
import { isRecord } from '#src/shared/shape'

/** A restore of one server: its entry, its secret values and its data. Every other server stays as it is. */
export async function planServerItems(ctx: RestoreContext, ref: ServerRef): Promise<void> {
  const { plan, selects, sources, staging, archivedServers } = ctx
  const { addItem } = itemWriters(ctx)
  const { workspaceId, servers, parsed, archived } = findServer(staging, ref)
  const dir = path.join(staging, 'workspaces', workspaceId)
  archivedServers.set(workspaceId, parsed)
  const workspace = restorableWorkspace(ctx, workspaceId)
  if (workspace === null)
    throw new Error(`"${workspaceId}" is not a usable workspace id`)

  const entryId = `workspace:${workspaceId}:server:${ref.id}`
  const common = { workspaceId, restorable: true, note: null, labelKey: 'settings.backup.restoreItemLabel' }

  // The data first: the entry may autostart as soon as the panel reads it.
  const live = sources.workspaces.find(candidate => candidate.id === workspaceId)?.servers.find(server => server.id === ref.id)
  const targetsOf = (server: ServerConfig | undefined) => server === undefined
    ? []
    : declaredData([server], [], ctx.place).filter(declared => declared.included).map(({ path, origin }) => ({ workspace: workspaceId, path, origin }))
  const fromArchive = targetsOf(archived)
  const fromInstance = targetsOf(live)
  const known = [...fromArchive, ...fromInstance]
  await planDataItems(ctx, {
    archiveAll: fromArchive,
    archiveTargets: selects(entryId) ? fromArchive : [],
    instanceTargets: fromInstance,
  }, {
    dump: dump => dump.workspaceId === workspaceId && dump.serverId === ref.id,
    // By path too: a folder two servers share is archived once, under the other one's name.
    data: entry => (entry.workspace === undefined || entry.workspace === workspaceId)
      && known.some(target => target.origin === entry.origin || target.path === entry.path),
  })

  const values = parseSecrets(readText(path.join(dir, 'secrets.json')) ?? '').serverEnv
  const own = isRecord(values) && Object.hasOwn(values, ref.id) ? values[ref.id] : undefined
  if (isRecord(own)) {
    addItem({ ...common, id: `workspace:${workspaceId}:server-secrets:${ref.id}`, label: `${workspace.label}: ${ref.id} secrets`, labelParams: { workspace: workspace.label, item: ref.id }, kind: 'secrets' }, () => {
      ensureStateDir(path.dirname(workspace.secretsPath))
      updateSecretsFile(workspace.secretsPath, current => ({
        ...current,
        serverEnv: { ...(isRecord(current.serverEnv) ? current.serverEnv : {}), [ref.id]: own },
      }))
    })
  }

  const nextServers = (): string => withServer(readText(workspace.serversPath), servers, ref.id, workspace.serversPath)
  // Tried before the data is written: a live file that cannot take the entry must refuse the restore whole.
  if (selects(entryId))
    nextServers()
  addItem({ ...common, id: entryId, label: `${workspace.label}: ${ref.id}`, labelParams: { workspace: workspace.label, item: ref.id }, kind: 'servers' }, () => {
    ensureStateDir(path.dirname(workspace.serversPath))
    writeFileAtomic(workspace.serversPath, nextServers())
  })
  plan.server = { workspaceId, id: ref.id }
}

/** The archived entry, and the workspace it is in. */
function findServer(staging: string, { workspaceId, id }: ServerRef): { workspaceId: string, servers: string, parsed: ServerConfig[], archived: ServerConfig } {
  const root = path.join(staging, 'workspaces')
  const names = fs.existsSync(root) ? fs.readdirSync(root).filter(name => workspaceId === undefined || name === workspaceId) : []
  const held: string[] = []
  const found: Array<ReturnType<typeof findServer>> = []
  for (const name of names) {
    const servers = readText(path.join(root, name, 'servers.config.json'))
    const parsed = servers === null ? null : readableServersFile(servers)
    if (servers !== null && parsed === null && names.length === 1)
      throw new Error(`the archive's servers of workspace "${name}" are not valid`)
    held.push(...(parsed ?? []).map(server => `${name}/${server.id}`))
    const archived = parsed?.find(server => server.id === id)
    if (servers !== null && parsed !== null && archived !== undefined)
      found.push({ workspaceId: name, servers, parsed, archived })
  }
  if (found.length > 1)
    throw new Error(`the archive has a server "${id}" in ${found.map(each => `"${each.workspaceId}"`).join(' and ')} — name the workspace`)
  if (found.length === 0)
    throw new Error(`the archive has no server "${id}"${workspaceId === undefined ? '' : ` in workspace "${workspaceId}"`}${held.length === 0 ? '' : ` — it has ${held.join(', ')}`}`)
  return found[0]!
}

/** The live servers file with one entry taken from the archive, in the place it already had. */
function withServer(live: string | null, archived: string, id: string, file: string): string {
  const entries = (document: Record<string, unknown> | null): unknown[] | null => Array.isArray(document?.servers) ? document.servers : null
  const parse = (text: string): Record<string, unknown> | null => {
    try {
      return liftArchived(JSON.parse(text))
    }
    catch {
      return null
    }
  }
  const isIt = (entry: unknown): boolean => isRecord(entry) && entry.id === id
  const source = parse(archived)!
  const entry = entries(source)!.find(isIt)
  const document = live === null ? { ...source, servers: [] } : parse(live)
  const current = entries(document)
  if (document === null || current === null)
    throw new Error(`${file} cannot be read, so one server cannot be put into it — repair it first`)
  const servers = current.some(isIt) ? current.map(each => isIt(each) ? entry : each) : [...current, entry]
  return `${JSON.stringify({ ...document, servers }, null, 2)}\n`
}
