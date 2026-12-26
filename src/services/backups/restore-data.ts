import type { ArchivedGlobal, RestoreContext } from '#src/services/backups/restore-plan'
import type { RestoreItem } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { isInside } from '#src/helpers/path-inside'
import { isInsideResolved, isSecretDocument, resolveExisting } from '#src/services/backups/archive-safety'
import { pairByTail } from '#src/services/backups/pair-paths'
import { declaredData, legacySlug, resolveBackupPaths } from '#src/services/backups/paths'
import { itemWriters } from '#src/services/backups/restore-plan'
import { selectedBy } from '#src/shared/backup-scope'
import { isRecord } from '#src/shared/shape'

/** The data half of a restore plan: which archived path lands where, decided by what a config declares. */

/** One place a restore may write a data path to, and what declared it. */
export interface DataTarget {
  workspace: string
  path: string
  origin: string
}

/** Every data path a restore could write: declared by the archive, by the part of it being applied, and by this host. */
export interface DataTargets {
  archiveAll: DataTarget[]
  archiveTargets: DataTarget[]
  instanceTargets: DataTarget[]
}

/** One archived data path, and the place it goes to. */
interface PlacedData {
  from: string
  archivedPath: string
  target: DataTarget
  /** Another path a selection may name it by. */
  alias?: string
  /** Other servers that keep data there, for a restore that is about one server. */
  others?: string
}

type ArchivedData = Partial<Pick<DataTarget, 'origin' | 'workspace'>> & { path: string, entry: Record<string, unknown> }

/** Whether several paths can carry this origin, so it does not say which one. */
export const isSharedOrigin = (origin: unknown): boolean => origin === 'global' || (typeof origin === 'string' && origin.endsWith(':backupPaths'))

/**
 * Pairs each archived data path with the declaration that will receive it: what is being restored
 * first, then this host. One target is claimed by one entry. Never crosses a workspace boundary.
 */
function matchTargets(archived: ArchivedData[], archiveTargets: DataTarget[], instanceTargets: DataTarget[]): Map<ArchivedData, DataTarget> {
  const matched = new Map<ArchivedData, DataTarget>()
  // By place: the archive and this host may each declare the same folder.
  const used = new Set<string>()
  const placeOf = (target: DataTarget): string => `${target.workspace}\n${target.path}`
  const free = (target: DataTarget): boolean => !used.has(placeOf(target))
  const claim = (data: ArchivedData, target: DataTarget | undefined): void => {
    if (target === undefined || matched.has(data) || !free(target))
      return
    matched.set(data, target)
    used.add(placeOf(target))
  }
  const inScope = (data: ArchivedData, target: DataTarget): boolean => data.workspace === undefined || target.workspace === data.workspace

  for (const targets of [archiveTargets, instanceTargets]) {
    for (const data of archived) {
      if (data.origin !== undefined && !isSharedOrigin(data.origin))
        claim(data, targets.find(target => free(target) && inScope(data, target) && target.origin === data.origin))
    }
    for (const data of archived.filter(({ origin }) => isSharedOrigin(origin)))
      claim(data, targets.find(target => free(target) && inScope(data, target) && target.path === data.path))
    const groups = new Set(archived.filter(data => isSharedOrigin(data.origin)).map(data => `${data.workspace ?? ''}\n${data.origin}`))
    for (const group of groups) {
      const members = archived.filter(data => !matched.has(data) && `${data.workspace ?? ''}\n${data.origin}` === group)
      const open = targets.filter(target => members.length > 0 && free(target) && target.origin === members[0]!.origin && inScope(members[0]!, target))
      for (const [data, target] of pairByTail(members, open)) claim(data, target)
    }
  }
  for (const targets of [archiveTargets, instanceTargets]) {
    for (const data of archived)
      claim(data, targets.find(target => free(target) && inScope(data, target) && target.path === data.path))
  }
  return matched
}

/**
 * The manifest is written by us, but an uploaded archive's copy is attacker
 * controlled: never join an unvalidated slug into a path.
 */
function safeSlug(slug: unknown): string | null {
  if (typeof slug !== 'string' || slug.length === 0 || slug.length > 80)
    return null
  if (!/^[\w.-]+$/.test(slug) || slug === '.' || slug === '..')
    return null
  return slug
}

/**
 * The panel's accounts, secrets and settings come back only as their own items, which check who asks.
 * An archive's data is whatever its maker put there, and an entry may declare any path.
 */
function panelFiles(ctx: RestoreContext): (destination: string) => boolean {
  const resolved = (target: string): string => resolveExisting(path.resolve(target))
  // Case-blind, as the filesystem may be.
  const settings = resolved(ctx.sources.globalSettingsPath).toLowerCase()
  return (destination) => {
    const file = resolved(destination)
    return isSecretDocument(path.basename(file)) || file.toLowerCase() === settings
  }
}

/** Where the staged archive keeps a manifest entry's files. */
export function stagedData(staging: string, entry: Record<string, unknown>): string {
  return path.join(staging, 'data', safeSlug(entry.slug) ?? legacySlug(typeof entry.path === 'string' ? entry.path : ''))
}

export function manifestData({ manifest }: RestoreContext): Record<string, unknown>[] {
  return Array.isArray(manifest.data) ? manifest.data.filter(isRecord) : []
}

/** Where the data came from, when that is another path, and whose else it is. */
function placementNote(movedFrom: string, servers: string): Pick<RestoreItem, 'note' | 'noteKey' | 'noteParams'> {
  if (movedFrom === '')
    return servers === '' ? { note: null } : { note: `also replaces data of ${servers}`, noteKey: 'settings.backup.noteSharedData', noteParams: { servers } }
  return servers === ''
    ? { note: `restored from ${movedFrom}`, noteKey: 'settings.backup.noteRestoredFrom', noteParams: { path: movedFrom } }
    : { note: `restored from ${movedFrom}; also replaces data of ${servers}`, noteKey: 'settings.backup.noteRestoredFromShared', noteParams: { path: movedFrom, servers } }
}

/** The servers of now that keep data in `target` or in a folder around it, links followed. */
export function serversUsing(ctx: RestoreContext, target: string): Array<{ workspaceId: string, serverId: string }> {
  const place = resolveExisting(target)
  return ctx.sources.workspaces.flatMap(({ id: workspaceId, servers }) => servers
    .filter(server => resolveBackupPaths([server]).map(own => resolveExisting(own.path)).some(own => isInside(place, own) || isInside(own, place)))
    .map(server => ({ workspaceId, serverId: server.id })))
}

/** Adds the item that writes one archived data path to its place, and names the running servers it does that under. */
export async function dataItemWriter(ctx: RestoreContext): Promise<(data: PlacedData) => void> {
  const { plan, sources, selects } = ctx
  const { addItem } = itemWriters(ctx)
  const isPanelFile = panelFiles(ctx)
  // Read at plan time, so a dry run names the same paths the apply replaces.
  const running = await sources.runningServers?.() ?? []

  return ({ from, archivedPath, target, alias = archivedPath, others = '' }) => {
    const base: Omit<RestoreItem, 'selected'> = {
      id: `workspace:${target.workspace}:data:${target.path}`,
      label: target.path,
      kind: 'data',
      restorable: false,
      note: null,
      workspaceId: target.workspace,
    }
    const aliases = [...new Set([archivedPath, alias])].flatMap(named => [`data:${named}`, `workspace:${target.workspace}:data:${named}`])
    if (!fs.existsSync(from)) {
      addItem({ ...base, note: 'missing from the archive', noteKey: 'settings.backup.noteMissingFromArchive' }, null, aliases)
      return
    }
    if (isPanelFile(target.path)) {
      addItem({ ...base, note: 'the panel\'s own file, never restored as data' }, null, aliases)
      return
    }

    // The same rule as `addItem`, so an alias counts as covering the path.
    if (selectedBy(selects, { ...base, aliases })) {
      const using = serversUsing(ctx, target.path)
      const owner = target.origin.split(':')[0]
      plan.replacedUnderRunning.push(...running
        .filter(({ workspaceId, serverId }) => (workspaceId === target.workspace && serverId === owner) || using.some(entry => entry.workspaceId === workspaceId && entry.serverId === serverId))
        .map(({ workspaceId, serverId }) => ({ workspaceId, serverId, path: target.path })))
    }

    addItem(
      { ...base, restorable: true, ...placementNote(target.path === archivedPath ? '' : archivedPath, others) },
      // `cpSync` follows symlinks already in the destination, so each destination is checked where the
      // link resolves; links themselves are never recreated.
      () => ctx.copyData(from, target.path, (_source, destination) => isInsideResolved(target.path, destination) && !isPanelFile(destination)),
      aliases,
    )
  }
}

/**
 * Data-path items and dumps. A data path is written only to a path a config declares. Runs after
 * the workspace phase: it reads `archivedServers` and the workspace items in `actions`.
 */
export async function planDataItems(ctx: RestoreContext, { archiveAll, archiveTargets, instanceTargets }: DataTargets): Promise<void> {
  const addData = await dataItemWriter(ctx)
  const archived = manifestData(ctx).map((entry): ArchivedData => ({
    entry,
    path: typeof entry.path === 'string' ? entry.path : '',
    ...(typeof entry.origin === 'string' ? { origin: entry.origin } : {}),
    ...(typeof entry.workspace === 'string' ? { workspace: entry.workspace } : {}),
  }))
  const matched = matchTargets(archived, archiveTargets, instanceTargets)

  planDumpItems(ctx)

  for (const data of archived) {
    const { entry, path: archivedPath, origin, workspace } = data
    const target = matched.get(data)
    if (target !== undefined) {
      addData({ from: stagedData(ctx.staging, entry), archivedPath, target })
      continue
    }
    planUnplacedDataItem(ctx, archiveAll, {
      base: {
        id: `data:${archivedPath}`,
        label: archivedPath,
        kind: 'data',
        restorable: false,
        note: null,
        ...(workspace === undefined ? {} : { workspaceId: workspace }),
      },
      aliases: [`data:${archivedPath}`],
      origin,
      workspace,
    })
  }
}

/**
 * A dump is a restorable item so the selection can name it. Applying it writes nothing: the `load`
 * hook replays it after everything has landed.
 */
export function planDumpItems(ctx: RestoreContext, wanted: (dump: { workspaceId: string, serverId: string }) => boolean = () => true): void {
  const { staging, manifest } = ctx
  const { addItem } = itemWriters(ctx)

  for (const dump of (manifest.dumps ?? []).filter(wanted)) {
    const from = path.join(staging, 'dumps', dump.workspaceId, dump.serverId)
    if (!fs.existsSync(from))
      continue
    const id = `workspace:${dump.workspaceId}:dump:${dump.serverId}`
    addItem({
      id,
      label: `dump:${dump.serverId}`,
      kind: 'data',
      restorable: true,
      workspaceId: dump.workspaceId,
      note: null,
    }, () => {
      // Nothing to write here: the entry's `load` hook replays the dump.
    })
  }
}

/**
 * An archived data path nothing on this host will receive, reported with why: the backup's config
 * declares it but is not being restored, or neither config does.
 */
function planUnplacedDataItem(
  ctx: RestoreContext,
  archiveAll: DataTarget[],
  placed: {
    base: Omit<RestoreItem, 'selected'>
    aliases: string[]
    origin: string | undefined
    workspace: string | undefined
  },
): void {
  const { addItem } = itemWriters(ctx)
  const { base, aliases, origin, workspace } = placed
  const declaredByBackup = archiveAll.some(candidate =>
    candidate.origin === origin && (workspace === undefined || candidate.workspace === workspace))
  addItem({
    ...base,
    note: declaredByBackup
      ? 'declared by the backup\'s config, which is not being restored'
      : 'not declared by this config, nor by the backup',
    noteKey: declaredByBackup
      ? 'settings.backup.noteDeclaredByBackup'
      : 'settings.backup.noteNotDeclared',
  }, null, aliases)
}

/**
 * Every data path a restore could write. `archiveAll` answers "did the backup's config declare it?"
 * for the report; `archiveTargets` holds only those from a servers file this restore applies.
 * An applied `global:settings` brings its own `includePaths`.
 */
export function collectDataTargets(ctx: RestoreContext, global: ArchivedGlobal): DataTargets {
  const { sources, actions, archivedServers } = ctx
  const { parsedGlobal } = global

  const instanceTargets: DataTarget[] = []
  for (const workspace of sources.workspaces) {
    for (const declared of declaredData(workspace.servers, sources.includePaths, ctx.place)) {
      if (!declared.included)
        continue
      instanceTargets.push({ workspace: workspace.id, path: declared.path, origin: declared.origin })
    }
  }

  const archivedIncludePaths = actions.has('global:settings') && parsedGlobal !== null
    ? parsedGlobal.backups.includePaths
    : sources.includePaths
  const archiveAll: DataTarget[] = []
  const archiveTargets: DataTarget[] = []
  for (const [id, servers] of archivedServers) {
    for (const declared of declaredData(servers, archivedIncludePaths, ctx.place)) {
      if (!declared.included)
        continue
      const target = { workspace: id, path: declared.path, origin: declared.origin }
      archiveAll.push(target)
      if (actions.has(`workspace:${id}:servers`))
        archiveTargets.push(target)
    }
  }

  return { archiveAll, archiveTargets, instanceTargets }
}
