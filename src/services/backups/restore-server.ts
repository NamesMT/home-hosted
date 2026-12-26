import type { BackupPath } from '#src/services/backups/paths'
import type { RestoreContext, ServerRef } from '#src/services/backups/restore-plan'
import type { ServerConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { parseSecrets } from '#src/config/secret-parts'
import { writeFileAtomic } from '#src/helpers/atomic'
import { isInside } from '#src/helpers/path-inside'
import { ensureStateDir } from '#src/helpers/paths'
import { liftArchived, readableServersFile } from '#src/services/backups/archived-config'
import { declaredData } from '#src/services/backups/paths'
import { dataItemWriter, manifestData, planDumpItems, serversUsing, stagedData } from '#src/services/backups/restore-data'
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
  planDumpItems(ctx, dump => dump.workspaceId === workspaceId && dump.serverId === ref.id)
  await planServerData(ctx, { workspaceId, archived, live, takesEntry: selects(entryId) })

  const secrets = parseSecrets(readText(path.join(dir, 'secrets.json')) ?? '')
  const ownOf = (from: Record<string, unknown>, key: string): unknown => {
    const values = from[key]
    return isRecord(values) && Object.hasOwn(values, ref.id) ? values[ref.id] : undefined
  }
  const env = ownOf(secrets, 'serverEnv')
  // Only for a server that is gone: one replaced or ended since the backup must not work again.
  const hook = live === undefined ? ownOf(secrets, 'deployHooks') : undefined
  if (isRecord(env) || typeof hook === 'string') {
    addItem({ ...common, id: `workspace:${workspaceId}:server-secrets:${ref.id}`, label: `${workspace.label}: ${ref.id} secrets`, labelParams: { workspace: workspace.label, item: ref.id }, kind: 'secrets' }, () => {
      ensureStateDir(path.dirname(workspace.secretsPath))
      const withOwn = (current: Record<string, unknown>, key: string, value: unknown) => ({ [key]: { ...(isRecord(current[key]) ? current[key] : {}), [ref.id]: value } })
      updateSecretsFile(workspace.secretsPath, current => ({
        ...current,
        ...(isRecord(env) ? withOwn(current, 'serverEnv', env) : {}),
        ...(typeof hook === 'string' ? withOwn(current, 'deployHooks', hook) : {}),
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

/**
 * The data the archived entry declares, each path from where the archive holds it: as its own, under
 * another server's name, or inside a folder around it. What cannot be told for certain is reported, not guessed.
 */
async function planServerData(ctx: RestoreContext, { workspaceId, archived, live, takesEntry }: { workspaceId: string, archived: ServerConfig, live: ServerConfig | undefined, takesEntry: boolean }): Promise<void> {
  const addData = await dataItemWriter(ctx)
  const { addItem } = itemWriters(ctx)
  const declaredBy = (server: ServerConfig): BackupPath[] => declaredData([server], [], ctx.place).filter(declared => declared.included)
  const wanted = declaredBy(archived)

  const held = manifestData(ctx).flatMap(entry => typeof entry.path === 'string' && path.isAbsolute(entry.path)
    ? [{ path: entry.path, origin: entry.workspace === undefined || entry.workspace === workspaceId ? entry.origin : undefined, from: stagedData(ctx.staging, entry) }]
    : [])
  const sources = pairPaths(wanted, held, (want, entry) => isInside(entry.path, want.path))
  const places = takesEntry ? new Map(wanted.map(want => [want, want])) : pairPaths(wanted, live === undefined ? [] : declaredBy(live), (want, now) => now.path === want.path)

  for (const want of wanted) {
    const base = { id: `workspace:${workspaceId}:data:${want.path}`, label: want.path, kind: 'data' as const, workspaceId, restorable: false }
    const source = sources.get(want)
    const place = places.get(want)
    if (source === undefined) {
      addItem({ ...base, note: 'missing from the archive', noteKey: 'settings.backup.noteMissingFromArchive' }, null)
      continue
    }
    if (place === undefined) {
      addItem({ ...base, note: 'declared by the backup\'s config, which is not being restored', noteKey: 'settings.backup.noteDeclaredByBackup' }, null)
      continue
    }
    const inside = isInside(source.path, want.path) ? path.relative(source.path, want.path) : ''
    const others = serversUsing(ctx, place.path).filter(entry => entry.workspaceId !== workspaceId || entry.serverId !== archived.id).map(entry => entry.serverId).join(', ')
    addData({
      from: path.join(source.from, inside),
      archivedPath: path.join(source.path, inside),
      target: { workspace: workspaceId, path: place.path, origin: want.origin },
      ...(others === '' ? {} : { note: { note: `also replaces data of ${others}`, noteKey: 'settings.backup.noteSharedData', noteParams: { servers: others } } }),
    })
  }
}

/**
 * Pairs by path, then what is left by the declaration's name, as when the home folder has another path.
 * Several paths of one name pair in order, and only when none of them is missing on either side.
 */
function pairPaths<T extends { path: string, origin?: unknown }>(wanted: BackupPath[], held: T[], samePlace: (want: BackupPath, entry: T) => boolean): Map<BackupPath, T> {
  const pairs = new Map<BackupPath, T>()
  for (const want of wanted) {
    const entry = held.find(each => samePlace(want, each))
    if (entry !== undefined)
      pairs.set(want, entry)
  }
  const used = new Set(pairs.values())
  const rest = held.filter(entry => !used.has(entry))
  for (const origin of new Set(wanted.map(want => want.origin))) {
    const left = wanted.filter(want => want.origin === origin && !pairs.has(want))
    const entries = rest.filter(entry => entry.origin === origin)
    if (left.length === entries.length)
      left.forEach((want, index) => pairs.set(want, entries[index]!))
  }
  return pairs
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
      const raw: unknown = JSON.parse(text)
      // Written by hand, without a stamp: the panel reads it as this release's own.
      if (text === live && isRecord(raw) && !(isRecord(raw.meta) && typeof raw.meta.schema === 'number'))
        return raw
      return liftArchived(raw)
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
