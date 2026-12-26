import type { copyTree } from '#src/helpers/copy-tree'
import type { ArchivePlace } from '#src/services/backups/paths'
import type { BackupSources } from '#src/services/backups/sources'
import type { BackupTest } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { SecretsStore } from '#src/config/secrets'
import { GlobalSettingsStore } from '#src/config/settings'
import { WorkspaceStore } from '#src/config/store'
import { eventLoopSlicer } from '#src/helpers/copy-tree'
import { ensureStateDir } from '#src/helpers/paths'
import { isInvalidPassword } from '#src/providers/archive'
import { admitArchive } from '#src/services/backups/archive-safety'
import { backupEntries } from '#src/services/backups/entries'
import { newRestorePlan, openArchive, restoreContext, runApply } from '#src/services/backups/restore'
import { collectDataTargets, planDataItems } from '#src/services/backups/restore-data'
import { planGlobalItems, planWorkspaceItems } from '#src/services/backups/restore-plan'
import { makeStaging, removeStaging, sweepStaging } from '#src/services/backups/retention'
import { errorMessage } from '#src/shared/error-message'

/** Kept free beside what the archive unpacks to: a test must not be what fills the disk. */
const SPARE_BYTES = 256 * 1024 * 1024

async function measure(root: string): Promise<{ files: number, bytes: number }> {
  const slice = eventLoopSlicer()
  const total = { files: 0, bytes: 0 }
  const visit = async (target: string): Promise<void> => {
    await slice()
    const stats = fs.lstatSync(target)
    if (stats.isDirectory()) {
      for (const name of fs.readdirSync(target)) await visit(path.join(target, name))
    }
    else {
      total.files += 1
      total.bytes += stats.size
    }
  }
  await visit(root)
  return total
}

/**
 * Restores an archive as a blank machine would, into a temporary folder that is removed again, and
 * says what would not come back.
 *
 * It takes the same steps as a real restore. Only declared data is not copied to its path: that path is
 * this machine's live data. Unpacking has already read and checked every byte of it.
 */
export async function testArchive(archivePath: string, password: string | null, live: { place: ArchivePlace, sources: BackupSources }): Promise<BackupTest> {
  const report: BackupTest = { ok: false, encrypted: false, needsPassword: false, restored: [], problems: [], notes: [], missing: [] }

  const admitted = await admitArchive(archivePath)
  if (!admitted.ok)
    return { ...report, problems: [admitted.error] }
  report.encrypted = admitted.entries.some(entry => entry.encrypted)

  let root: string | null = null
  try {
    root = makeStaging(live.place.directory, 'test')
    const staging = path.join(root, 'archive')
    const home = path.join(root, 'home')
    ensureStateDir(home)
    const needed = admitted.entries.reduce((sum, entry) => sum + entry.size, 0)
    const { bavail, bsize } = fs.statfsSync(root)
    if (bavail * bsize < needed + SPARE_BYTES)
      return { ...report, problems: [`not tested: the archive unpacks to ${Math.ceil(needed / 1024 / 1024)} MB, and ${live.place.directory} has ${Math.floor(bavail * bsize / 1024 / 1024)} MB free`] }

    const plan = newRestorePlan({ confirm: true })
    const opened = await openArchive(plan, admitted.entries, archivePath, staging, password)
    if (!('ok' in opened))
      return { ...report, needsPassword: opened.needsPassword, problems: [opened.error ?? 'the archive could not be opened'] }
    if (plan.archive !== undefined)
      report.archive = plan.archive

    const measured = new Map<string, { files: number, bytes: number }>()
    const blank: BackupSources = {
      globalSettingsPath: path.join(home, 'settings.json'),
      globalSecretsPath: path.join(home, '.control-secrets.json'),
      tlsDir: path.join(home, '.tls'),
      registryPath: path.join(home, 'workspaces.json'),
      includePaths: [],
      workspaces: [],
    }
    const measureOnly: typeof copyTree = async (from, target) => {
      measured.set(target, await measure(from))
    }
    const ctx = restoreContext(plan, { confirm: true }, opened.manifest, staging, {
      place: { dataRoot: home, directory: live.place.directory },
      getSources: () => blank,
      encryptsSchedule: () => false,
      copyData: measureOnly,
    })
    const global = planGlobalItems(ctx, false)
    planWorkspaceItems(ctx)
    await planDataItems(ctx, collectDataTargets(ctx, global))
    // Everything skipped so far would not come back: nothing was deselected.
    report.problems.push(...plan.skipped)
    const failure = await runApply(ctx)
    if (failure !== null)
      report.problems.push(errorMessage(failure))
    report.problems.push(...unreadable(blank, [...ctx.createdWorkspaces.values()]))

    for (const item of plan.items) {
      if (!plan.appliedIds.includes(item.id))
        continue
      const size = measured.get(item.label)
      report.restored.push({ id: item.id, label: item.label, ...(item.kind === 'data' && size !== undefined ? size : {}) })
      if (size?.files === 0)
        report.notes.push(`${item.label} holds no files`)
    }

    for (const { workspaceId, serverId } of opened.manifest.dumps ?? []) {
      const dump = path.join(staging, 'dumps', workspaceId, serverId)
      if (!fs.existsSync(dump) || (await measure(dump)).files === 0)
        report.problems.push(`the dump of "${serverId}" is empty or missing`)
      else if (ctx.archivedServers.get(workspaceId)?.find(server => server.id === serverId)?.load == null)
        report.notes.push(`the dump of "${serverId}" comes back as files only: the server has no load hook`)
    }

    report.missing = missingItems(live, new Set(plan.appliedIds), opened.manifest)
    report.ok = report.problems.length === 0
    return report
  }
  catch (error) {
    if (isInvalidPassword(error))
      return { ...report, needsPassword: true, problems: ['the password is wrong'] }
    return { ...report, problems: [...report.problems, errorMessage(error)] }
  }
  finally {
    const left = root === null ? null : await removeStaging(root)
    if (left !== null)
      report.notes.push(left)
    await sweepStaging(live.place.directory)
  }
}

/** The restored files, opened the way the next `up` opens them. */
function unreadable(blank: BackupSources, workspaces: BackupSources['workspaces']): string[] {
  const settings = new GlobalSettingsStore(blank.globalSettingsPath)
  settings.load({ write: false })
  const problems = [settings.configError, new SecretsStore(blank.globalSecretsPath, undefined, 'global').configError]
  for (const workspace of workspaces) {
    const store = new WorkspaceStore(workspace.id, workspace.settingsPath, workspace.serversPath)
    store.load({ write: false })
    problems.push(store.configError, new SecretsStore(workspace.secretsPath, undefined, 'workspace').configError)
  }
  return problems.filter(problem => problem !== null)
}

/** What this machine has now and the archive does not bring back: left out, or added since. */
function missingItems({ sources, place }: { sources: BackupSources, place: ArchivePlace }, restored: ReadonlySet<string>, manifest: { data?: unknown, dumps?: Array<{ workspaceId: string, serverId: string }> }): BackupTest['missing'] {
  const missing = new Map<string, string>()
  const paths = new Set((Array.isArray(manifest.data) ? manifest.data as Array<{ path?: unknown }> : []).map(entry => entry?.path))
  for (const entry of backupEntries(sources, place)) {
    if (entry.kind === 'workspace') {
      if (![...restored].some(id => id.startsWith(`${entry.id}:`))) {
        missing.set(entry.id, entry.label)
        continue
      }
    }
    else if (entry.note === null && !restored.has(entry.id)) {
      missing.set(entry.id, entry.label)
      continue
    }
    for (const item of entry.items) {
      // Reported once, by the entry it belongs to.
      if (!item.included || item.note !== null || restored.has(item.id) || [...missing.keys()].some(id => item.id.startsWith(`${id}:`)))
        continue
      if (item.path !== undefined && (paths.has(item.path) || !fs.existsSync(item.path)))
        continue
      missing.set(item.id, item.path ?? `${entry.label}: ${item.label}`)
    }
  }
  for (const workspace of sources.workspaces) {
    for (const server of workspace.servers) {
      if (server.dump != null && !missing.has(`workspace:${workspace.id}`) && !(manifest.dumps ?? []).some(dump => dump.workspaceId === workspace.id && dump.serverId === server.id))
        missing.set(`workspace:${workspace.id}:dump:${server.id}`, `the dump of "${server.id}"`)
    }
  }
  return [...missing].map(([id, label]) => ({ id, label }))
}
