import type { listZip } from '#src/providers/archive'
import type { BackupManifest } from '#src/services/backups/archive-safety'
import type { ArchivePlace } from '#src/services/backups/paths'
import type { AppRestorePlan, ArchivedGlobal, RestoreCommandOptions, RestoreContext } from '#src/services/backups/restore-plan'
import type { BackupSources, BackupWorkspaceSource } from '#src/services/backups/sources'
import type { RestorePlan, ServerConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { parseGlobalSettings } from '#src/config/parse'
import { copyTree } from '#src/helpers/copy-tree'
import { ensureStateDir } from '#src/helpers/paths'
import { extractZip, isInvalidPassword } from '#src/providers/archive'
import { admitArchive, MANIFEST } from '#src/services/backups/archive-safety'
import { readableGlobalSettings, readArchivedServers } from '#src/services/backups/archived-config'
import { collectDataTargets, planDataItems } from '#src/services/backups/restore-data'
import { planGlobalItems, planWorkspaceItems } from '#src/services/backups/restore-plan'
import { planServerItems } from '#src/services/backups/restore-server'
import { makeStaging, removeStaging, sweepStaging } from '#src/services/backups/retention'
import { readText } from '#src/services/backups/sources'
import { selectionOf } from '#src/shared/backup-scope'
import { serverSchema, workspaceIdSchema } from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'
import { isRecord } from '#src/shared/shape'

/** A restore from start to end: open the archive, plan every item, apply the selected ones, hand over what follows. */

const serverIdSchema = serverSchema.get('id')
/** Where a restore parks a dump until the entry's next start can load it. */
const PENDING_LOAD = 'pending-load'
/** A workspace leaf that carries state the panel re-reads after a restore. */
const RELOADABLE = /^global:settings$|^workspace:[^:]+:(?:settings|servers|server:[^:]+)$/

/** What the caller does with what a restore brought; the offline CLI has nothing to reload. */
export interface RestoreHooks {
  /** Creates a workspace the archive brought and this host lacks (registry entry and runtime). */
  ensureWorkspace?: (input: { id: string, label: string }) => void
  /** Called after a restore wrote settings/server files; the panel re-reads everything. */
  onRestored?: () => void
  /** Records a dump this entry still has to load, so its next start runs the hook. */
  onLoadPending?: (workspaceId: string, serverId: string, dumpDir: string) => void
}

/** What a restore needs from the service it runs in. */
export interface RestoreHost extends RestoreHooks {
  place: ArchivePlace
  getSources: () => BackupSources
  /** Whether automatic backups are encrypted now, so the plan can say a restored setting turns it off. */
  encryptsSchedule: () => boolean
  /** Writes declared data to its path; a test only measures it. */
  copyData: typeof copyTree
}

/** What `openArchive` returns once the archive is admitted, unpacked and validated. */
interface OpenedArchive {
  ok: true
  manifest: BackupManifest
}

/** The plan a restore starts from: every field filled, so a refusal is a plan and not a throw. */
export function newRestorePlan(options: RestoreCommandOptions): AppRestorePlan {
  return {
    dryRun: !options.confirm,
    encrypted: false,
    needsPassword: false,
    items: [],
    applied: [],
    appliedIds: [],
    skipped: [],
    skippedItems: [],
    restartRequired: false,
    reloaded: false,
    createdWorkspaces: [],
    replacedUnderRunning: [],
  }
}

export async function restoreArchive(archivePath: string, options: RestoreCommandOptions, host: RestoreHost): Promise<RestorePlan> {
  const password = options.password !== undefined && options.password.length > 0 ? options.password : null
  const plan = newRestorePlan(options)

  const admitted = await admitArchive(archivePath)
  if (!admitted.ok)
    return { ...plan, error: admitted.error }

  let staging: string | null = null
  try {
    staging = makeStaging(host.place.directory, 'restore')
    const opened = await openArchive(plan, admitted.entries, archivePath, staging, password)
    // A refusal before anything is written is answered, not thrown: the plan is the answer.
    if (!('ok' in opened))
      return opened

    const ctx = restoreContext(plan, options, opened.manifest, staging, host)

    if (options.server !== undefined) {
      await planServerItems(ctx, options.server)
    }
    else {
      const global = planGlobalItems(ctx, host.encryptsSchedule())
      planWorkspaceItems(ctx)
      await planDataItems(ctx, collectDataTargets(ctx, global))
      noteRestartRequired(ctx, global)
      plan.archivedServers = [...ctx.archivedServers].flatMap(([workspaceId, servers]) => servers.map(({ id }) => ({ workspaceId, id })))
    }

    if (!options.confirm) {
      // A dry run reports what would happen, before anything is written.
      plan.applied = [...ctx.actions.keys()].map(id => labelOf(plan, id))
      plan.appliedIds = [...ctx.actions.keys()]
      return plan
    }

    const failure = await runApply(ctx)
    registerCreatedWorkspaces(ctx, host)

    // A restore that failed partway still reloads what it wrote, so memory matches the disk.
    if (failure !== null) {
      reloadRestored(plan, host)
      throw failure
    }

    await stagePendingLoads(ctx, host)

    reloadRestored(plan, host)
    return plan
  }
  catch (error) {
    // The caller's refusal keeps its status; it comes before every write.
    if (error instanceof DetailedError && (error.code === 'SESSION_REQUIRED' || error.code === 'TOKEN_SCOPE'))
      throw error
    // Extraction precedes every write, so a rejected password changed nothing.
    if (isInvalidPassword(error))
      return { ...plan, encrypted: true, needsPassword: true, error: 'the password is wrong' }
    // Not transactional: say what already landed.
    const done = plan.applied.length > 0 ? ` — already applied: ${plan.applied.join(', ')}` : ''
    return { ...plan, error: `${errorMessage(error)}${done}` }
  }
  finally {
    if (staging !== null)
      await removeStaging(staging)
    // A killed restore leaves an unpacked tree; now the directory is known not to be in use.
    await sweepStaging(host.place.directory)
  }
}

/** The state every phase reads and writes, built once from the plan and the live sources. */
export function restoreContext(plan: AppRestorePlan, options: RestoreCommandOptions, manifest: BackupManifest, staging: string, host: RestoreHost): RestoreContext {
  return {
    plan,
    options,
    sources: host.getSources(),
    place: host.place,
    staging,
    copyData: host.copyData,
    manifest,
    selects: selectionOf(options),
    actions: new Map<string, () => void | Promise<void>>(),
    archivedServers: new Map<string, ServerConfig[]>(),
    createdWorkspaces: new Map<string, BackupWorkspaceSource>(),
  }
}

/**
 * Unpacks the archive and refuses it before anything is written. A refusal is answered as a plan;
 * the one throw is a wrong password, which `restoreArchive` maps to `needsPassword`.
 */
export async function openArchive(
  plan: AppRestorePlan,
  entries: Awaited<ReturnType<typeof listZip>>,
  archivePath: string,
  staging: string,
  password: string | null,
): Promise<OpenedArchive | RestorePlan> {
  plan.encrypted = entries.some(entry => entry.encrypted)
  if (plan.encrypted && password === null)
    return { ...plan, needsPassword: true, error: 'this backup is password-protected' }

  ensureStateDir(staging)
  const extracted = await extractZip(archivePath, staging, {
    names: entries.map(entry => entry.name),
    ...(password === null ? {} : { password }),
  })
  for (const name of extracted.skipped) {
    plan.skipped.push(`${name} (symbolic link, skipped)`)
    plan.skippedItems.push({ label: name, reasonKey: 'settings.restore.reasonSymbolicLink' })
  }

  const manifestPath = path.join(staging, MANIFEST)
  if (!fs.existsSync(manifestPath))
    return { ...plan, error: 'the archive has no manifest' }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as BackupManifest

  // A newer schema is refused outright rather than reported as a half-restored setup.
  plan.archive = manifestInfo(manifest)
  if (manifest.schema !== undefined && manifest.schema > CONFIG_SCHEMA) {
    return {
      ...plan,
      error: `written by home-hosted ${manifest.writtenBy ?? 'a newer release'} (config schema ${manifest.schema}); this release understands schema ${CONFIG_SCHEMA}`,
    }
  }

  // The dump ids are joined into paths below, and an uploaded manifest is attacker controlled.
  const dumpsValid = manifest.dumps === undefined || (Array.isArray(manifest.dumps) && manifest.dumps.every(dump =>
    isRecord(dump) && !(workspaceIdSchema(dump.workspaceId) instanceof type.errors) && !(serverIdSchema(dump.serverId) instanceof type.errors)))
  if (!dumpsValid)
    return { ...plan, error: 'the archive\'s manifest names a dump with an invalid workspace or server id' }
  return { ok: true, manifest }
}

/** Whether the panel's own listener must restart — computed even for a dry run. */
function noteRestartRequired(ctx: RestoreContext, global: ArchivedGlobal): void {
  const { plan, sources, actions } = ctx
  const { settingsText, parsedGlobal } = global

  if (parsedGlobal !== null && actions.has('global:settings') && settingsText !== null) {
    const currentText = readText(sources.globalSettingsPath)
    const current = readableGlobalSettings(currentText)
    plan.restartRequired = JSON.stringify(parsedGlobal.control) !== JSON.stringify(current === null ? null : (parseGlobalSettings(current).config?.control ?? null))
  }
}

/**
 * Runs every planned write in order, stopping at the first failure, which is returned for the
 * caller to reload what landed and rethrow.
 */
export async function runApply(ctx: RestoreContext): Promise<unknown> {
  const { plan, actions } = ctx

  let failure: unknown = null
  for (const [id, apply] of actions) {
    try {
      await apply()
    }
    catch (error) {
      failure = error
      break
    }
    plan.applied.push(labelOf(plan, id))
    plan.appliedIds.push(id)
  }
  return failure
}

/**
 * Registers the workspaces this restore created — last, and only those something was applied to:
 * a known but empty workspace is worse than an absent one.
 */
function registerCreatedWorkspaces(ctx: RestoreContext, hooks: RestoreHooks): void {
  const { plan, createdWorkspaces } = ctx

  for (const workspace of createdWorkspaces.values()) {
    if (!plan.appliedIds.some(id => id.startsWith(`workspace:${workspace.id}:`)))
      continue
    hooks.ensureWorkspace?.({ id: workspace.id, label: workspace.label })
    plan.createdWorkspaces.push(workspace.id)
  }
}

/**
 * Stages each restored dump for its entry's own `load` hook, which runs on the entry's next start
 * (the hook needs a server that answers). Staged before the caller reloads, which reads `pendingLoad`.
 */
async function stagePendingLoads(ctx: RestoreContext, hooks: RestoreHooks): Promise<void> {
  const { plan, staging, manifest, actions } = ctx
  const archivedDumps = manifest.dumps ?? []

  const pendingLoads: Array<{ workspaceId: string, serverId: string, staged: string }> = []
  for (const entry of archivedDumps) {
    if (!plan.appliedIds.some(id => id.startsWith(`workspace:${entry.workspaceId}:`)))
      continue
    // Deselecting `workspace:<id>:dump:<server>` must not load it.
    if (!actions.has(`workspace:${entry.workspaceId}:dump:${entry.serverId}`))
      continue
    // The archive's config, not the live one: `sources` still describes the host as it was.
    const archivedServers = readArchivedServers(staging, entry.workspaceId)
    const server = archivedServers.find(candidate => candidate.id === entry.serverId)
    // The dump is still restored as a file when the entry has no `load` hook; say so.
    if (server?.load === undefined || server.load === null) {
      plan.skipped.push(`the dump for "${entry.serverId}" was restored but this entry has no load hook`)
      continue
    }
    const dumpDir = path.join(staging, 'dumps', entry.workspaceId, entry.serverId)
    if (!fs.existsSync(dumpDir)) {
      plan.skipped.push(`the dump for "${entry.serverId}" is missing from the archive`)
      continue
    }
    const staged = path.join(ctx.place.dataRoot, PENDING_LOAD, entry.workspaceId, entry.serverId)
    await copyTree(dumpDir, staged, () => true)
    pendingLoads.push({ workspaceId: entry.workspaceId, serverId: entry.serverId, staged })
    plan.hooks = [...(plan.hooks ?? []), {
      serverId: entry.serverId,
      workspaceId: entry.workspaceId,
      action: 'load',
      ok: true,
      output: 'staged — runs when this entry next starts',
    }]
  }

  for (const load of pendingLoads)
    hooks.onLoadPending?.(load.workspaceId, load.serverId, load.staged)
}

/** The panel re-reads the restored settings and servers, so what the archive brought exists immediately. */
function reloadRestored(plan: RestorePlan & { appliedIds: string[] }, hooks: RestoreHooks): void {
  if (hooks.onRestored === undefined || !plan.appliedIds.some(id => RELOADABLE.test(id)))
    return
  plan.reloaded = true
  hooks.onRestored()
}

/** The label of one item, for `applied`; items are built before actions run. */
function labelOf(plan: RestorePlan, id: string): string {
  return plan.items.find(item => item.id === id)?.label ?? id
}

/** What an archive says about where it came from; both fields absent on older archives. */
function manifestInfo(manifest: BackupManifest): NonNullable<RestorePlan['archive']> {
  return {
    ...(manifest.writtenBy === undefined ? {} : { writtenBy: manifest.writtenBy }),
    ...(manifest.schema === undefined ? {} : { schema: manifest.schema }),
  }
}
