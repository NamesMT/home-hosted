import type { ArchivedGlobal, RestoreContext } from '#src/services/backups/restore-plan'
import type { RestoreItem } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { isInsideResolved, isSecretDocument, resolveExisting } from '#src/services/backups/archive-safety'
import { declaredData, legacySlug } from '#src/services/backups/paths'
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

/** Which archived dumps and data paths to plan at all; omitted means every one. */
interface DataFilter {
  dump?: (dump: { workspaceId: string, serverId: string }) => boolean
  data?: (entry: Record<string, unknown>) => boolean
}

/**
 * Pairs each archived data path with the declaration that will receive it. Stateful: one target is
 * claimed by one entry, so same-origin declarations pair in resolve order. Never crosses a
 * workspace boundary.
 */
function dataTargetMatcher(archiveTargets: DataTarget[], instanceTargets: DataTarget[]): (
  origin: string | undefined,
  workspace: string | undefined,
  archivedPath: string,
) => DataTarget | undefined {
  const usedArchive = new Set<DataTarget>()
  const usedInstance = new Set<DataTarget>()

  const take = (list: DataTarget[], used: Set<DataTarget>, test: (target: DataTarget) => boolean): DataTarget | undefined => {
    const found = list.find(target => !used.has(target) && test(target))
    if (found === undefined)
      return undefined
    used.add(found)
    return found
  }

  return (origin, workspace, archivedPath) => {
    const inScope = (target: DataTarget): boolean => workspace === undefined || target.workspace === workspace
    const archive = archiveTargets.filter(inScope)
    const instance = instanceTargets.filter(inScope)
    if (origin !== undefined) {
      return take(archive, usedArchive, target => target.origin === origin)
        ?? take(instance, usedInstance, target => target.origin === origin)
        ?? take(archive, usedArchive, target => target.path === archivedPath)
        ?? take(instance, usedInstance, target => target.path === archivedPath)
    }
    return take(archive, usedArchive, target => target.path === archivedPath)
      ?? take(instance, usedInstance, target => target.path === archivedPath)
  }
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

/**
 * Data-path items and dumps. A data path is written only to a path a config declares. Runs after
 * the workspace phase: it reads `archivedServers` and the workspace items in `actions`.
 */
export async function planDataItems(ctx: RestoreContext, { archiveAll, archiveTargets, instanceTargets }: DataTargets, only: DataFilter = {}): Promise<void> {
  const { plan, sources, staging, manifest, selects } = ctx
  const { addItem } = itemWriters(ctx)

  const isPanelFile = panelFiles(ctx)
  const matchTarget = dataTargetMatcher(archiveTargets, instanceTargets)

  // Running entries, read at plan time so a dry run names the same paths the apply replaces.
  const runningOwners = new Set(
    (await sources.runningServers?.() ?? []).map(entry => `${entry.workspaceId}:${entry.serverId}`),
  )

  planDumpItems(ctx, only.dump)

  const archivedEntries = Array.isArray(manifest.data) ? manifest.data.filter(isRecord).filter(only.data ?? (() => true)) : []
  for (const entry of archivedEntries) {
    const archivedPath = typeof entry.path === 'string' ? entry.path : ''
    const origin = typeof entry.origin === 'string' ? entry.origin : undefined
    const workspace = typeof entry.workspace === 'string' ? entry.workspace : undefined
    const from = path.join(staging, 'data', safeSlug(entry.slug) ?? legacySlug(archivedPath))
    const target = matchTarget(origin, workspace, archivedPath)
    const targetWorkspace = target?.workspace ?? workspace
    const base: Omit<RestoreItem, 'selected'> = {
      id: target === undefined ? `data:${archivedPath}` : `workspace:${target.workspace}:data:${target.path}`,
      label: target?.path ?? archivedPath,
      kind: 'data',
      restorable: false,
      note: null,
      ...(targetWorkspace === undefined ? {} : { workspaceId: targetWorkspace }),
    }
    const aliases = [`data:${archivedPath}`]

    if (target === undefined) {
      planUnplacedDataItem(ctx, archiveAll, { base, aliases, origin, workspace })
      continue
    }
    if (!fs.existsSync(from)) {
      addItem({ ...base, note: 'missing from the archive', noteKey: 'settings.backup.noteMissingFromArchive' }, null, aliases)
      continue
    }

    if (isPanelFile(target.path)) {
      addItem({ ...base, note: 'the panel\'s own file, never restored as data' }, null, aliases)
      continue
    }

    // Recorded at plan time, so a dry run shows what to stop before applying.
    const ownerId = target.origin.split(':')[0] ?? ''
    // The same rule as `addItem`, so an alias counts as covering the path.
    const covered = selectedBy(selects, { ...base, aliases })
    if (covered && runningOwners.has(`${target.workspace}:${ownerId}`))
      plan.replacedUnderRunning.push({ workspaceId: target.workspace, serverId: ownerId, path: target.path })

    addItem(
      { ...base, restorable: true, ...(target.path === archivedPath ? { note: null } : { note: `restored from ${archivedPath}`, noteKey: 'settings.backup.noteRestoredFrom', noteParams: { path: archivedPath } }) },
      // `cpSync` follows symlinks already in the destination, so each destination is checked where the
      // link resolves; links themselves are never recreated.
      () => ctx.copyData(from, target.path, (_source, destination) => isInsideResolved(target.path, destination) && !isPanelFile(destination)),
      aliases,
    )
  }
}

/**
 * A dump is a restorable item so the selection can name it. Applying it writes nothing: the `load`
 * hook replays it after everything has landed.
 */
function planDumpItems(ctx: RestoreContext, wanted: DataFilter['dump'] = () => true): void {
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
