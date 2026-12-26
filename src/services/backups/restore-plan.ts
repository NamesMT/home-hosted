import type { ResolvedGlobalConfig } from '#src/config/schema'
import type { SecretScope } from '#src/config/secret-parts'
import type { AccountRecord } from '#src/config/secrets'
import type { copyTree } from '#src/helpers/copy-tree'
import type { BackupManifest } from '#src/services/backups/archive-safety'
import type { ArchivePlace } from '#src/services/backups/paths'
import type { BackupSources, BackupWorkspaceSource } from '#src/services/backups/sources'
import type { selectionOf } from '#src/shared/backup-scope'
import type { RestoreItem, RestorePlan, RestoreSkip, ServerConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { readAccounts } from '#src/config/accounts'
import { parseGlobalSettings } from '#src/config/parse'
import { mergeSecrets, parseSecrets, presentSecretKeys, secretParts } from '#src/config/secret-parts'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'
import { waitForStateLock } from '#src/helpers/restore-lock'
import { REGISTRY } from '#src/services/backups/archive-safety'
import { liftArchived, readableGlobalSettings, readableJobsFile, readableServersFile, readableWorkspaceSettings, readArchivedRegistry } from '#src/services/backups/archived-config'
import { SECRET_LABELS } from '#src/services/backups/entries'
import { readText } from '#src/services/backups/sources'
import { GLOBAL_RESTORE_ITEMS, selectedBy } from '#src/shared/backup-scope'
import { workspaceIdSchema } from '#src/shared/contracts'

/** The plan of a restore: what each phase shares, and the settings, secrets, servers and jobs it may write. */

/** One server in an archive; without a workspace, the only one there with this id. */
export interface ServerRef { workspaceId?: string, id: string }

export interface RestoreCommandOptions {
  confirm: boolean
  /** Restores this server only: its entry, its secret values and its data. `include` and `exclude` then pick among those. */
  server?: ServerRef
  /** Required for, and ignored by, archives that are not password-protected. */
  password?: string
  /** Item ids to restore; omitted means every restorable item. */
  include?: string[]
  /** Item ids to leave out, applied after `include` (e.g. `--exclude global:secrets`). */
  exclude?: string[]
  /** Asked before anything is written when the settings being restored switch authentication off; throws to refuse. */
  authorizeAuthOff?: () => void
}

/** What every phase of a restore reads and writes, passed explicitly so each phase shows what it touches. */
export interface RestoreContext {
  plan: AppRestorePlan
  options: RestoreCommandOptions
  sources: BackupSources
  /** The state root and the archive directory. */
  place: ArchivePlace
  /** Where the archive was unpacked; removed by `restoreArchive`'s `finally`. */
  staging: string
  copyData: typeof copyTree
  manifest: BackupManifest
  selects: ReturnType<typeof selectionOf>
  /** The writes to run, keyed by item id; insertion order is the apply order. */
  actions: Map<string, () => void | Promise<void>>
  /** Every archived servers file this release can read, selected or not. Written by `planWorkspaceItems`. */
  archivedServers: Map<string, ServerConfig[]>
  /** Workspaces the archive names that this host lacks. Written by `planWorkspaceItems`. */
  createdWorkspaces: Map<string, BackupWorkspaceSource>
}

/** The plan, narrowed to the fields this side always fills. */
export type AppRestorePlan = RestorePlan & { appliedIds: string[], skippedItems: RestoreSkip[], createdWorkspaces: string[], replacedUnderRunning: NonNullable<RestorePlan['replacedUnderRunning']> }

/** The two facts about the archive's own settings that the data and restart phases need. */
export interface ArchivedGlobal {
  /** The archive's `settings.json` text, or null when it carried none. */
  settingsText: string | null
  /** The archive's settings, lifted to this release's schema, or null when unreadable. */
  parsedGlobal: ResolvedGlobalConfig | null
}

/**
 * The two closures every planning phase writes through. `addItem` fills `actions` in call order and
 * `runApply` drains it in that order, so the sequence of `addItem` calls is the apply order.
 */
export function itemWriters(ctx: RestoreContext): {
  secretsApply: (scope: SecretScope, entryId: string, target: string, archived: string) => () => void
  addItem: (item: Omit<RestoreItem, 'selected'>, apply: (() => void | Promise<void>) | null, aliases?: string[]) => void
} {
  const { plan, selects, actions } = ctx

  /**
   * Writes one archived secrets file, always by field: an archive carries only what its selection
   * captured, and the live file may hold secrets the archive predates.
   */
  const secretsApply = (scope: SecretScope, entryId: string, target: string, archived: string): (() => void) => {
    const parts = secretParts(scope, presentSecretKeys(parseSecrets(archived)))
    const take = parts.filter(part => !selects.isExcluded(`${entryId}:${part.key}`)
      && !part.fields.some(field => selects.isExcluded(`${entryId}:${field}`)))
    return (): void => {
      ensureStateDir(path.dirname(target))
      mergeIntoFile(target, archived, take.flatMap(part => part.fields))
    }
  }

  const addItem = (item: Omit<RestoreItem, 'selected'>, apply: (() => void | Promise<void>) | null, aliases: string[] = []): void => {
    if (apply === null) {
      plan.items.push({ ...item, selected: false })
      plan.skipped.push(`${item.label}${item.note === null ? '' : ` (${item.note})`}`)
      plan.skippedItems.push({
        label: item.label,
        ...(item.labelKey === undefined ? {} : { labelKey: item.labelKey }),
        ...(item.labelParams === undefined ? {} : { labelParams: item.labelParams }),
        // The note is the reason when there is one.
        reasonKey: item.noteKey ?? 'settings.restore.reasonUnrestorable',
        ...(item.noteParams === undefined ? {} : { reasonParams: item.noteParams }),
      })
      return
    }
    // `selectedBy`, the same rule the route's credential guard asks, so aliases are honoured alike.
    const selected = selectedBy(selects, aliases.length === 0 ? item : { ...item, aliases })
    plan.items.push({ ...item, selected })
    if (selected) {
      actions.set(item.id, apply)
    }
    else {
      plan.skipped.push(`${item.label} (not selected)`)
      plan.skippedItems.push({
        label: item.label,
        ...(item.labelKey === undefined ? {} : { labelKey: item.labelKey }),
        ...(item.labelParams === undefined ? {} : { labelParams: item.labelParams }),
        reasonKey: 'settings.restore.reasonNotSelected',
      })
    }
  }
  return { secretsApply, addItem }
}

/** Says which accounts of now would sign in without their second step after the restore. */
function twoStepEnded(now: string | null, archived: string): Pick<RestoreItem, 'note' | 'noteKey' | 'noteParams'> {
  const accounts = (text: string): AccountRecord[] => readAccounts(parseSecrets(text).accounts)
  const after = accounts(archived)
  const ended = accounts(now ?? '').filter(({ id, twoStep }) => twoStep !== undefined && after.some(account => account.id === id && account.twoStep === undefined)).map(account => account.id).join(', ')
  return ended === '' ? { note: null } : { note: `turns two-step sign-in off for ${ended}`, noteKey: 'settings.backup.noteTwoStepOff', noteParams: { accounts: ended } }
}

/**
 * The global slices: settings, secrets (plus one leaf per secret), and the TLS pair. Returns the
 * archive's own settings for the later phases.
 */
export function planGlobalItems(ctx: RestoreContext, encryptsSchedule: boolean): ArchivedGlobal {
  const { plan, sources, staging, actions } = ctx
  const { secretsApply, addItem } = itemWriters(ctx)

  // ---------------------------------------------------------------- global
  const settingsText = readText(path.join(staging, 'global', 'settings.json'))
  const liftedGlobal = readableGlobalSettings(settingsText)
  const parsedGlobal = liftedGlobal === null ? null : parseGlobalSettings(liftedGlobal).config
  if (settingsText !== null && parsedGlobal === null) {
    plan.skipped.push('Global settings (the archive\'s settings are not valid)')
    plan.skippedItems.push({ label: 'Global settings', labelKey: 'settings.backup.entryGlobalSettings', reasonKey: 'settings.restore.reasonInvalidSettings' })
  }
  if (parsedGlobal !== null && liftedGlobal !== null) {
    // The lifted config is written: the archived file's stamp is one this release refuses.
    const encryptionNote = encryptsSchedule && parsedGlobal.backups.schedule.encrypt !== true
      ? { note: 'turns the encryption of automatic backups off', noteKey: 'settings.backup.noteEncryptionOff' }
      : { note: null }
    const globalText = `${JSON.stringify(liftedGlobal, null, 2)}\n`
    addItem({ id: GLOBAL_RESTORE_ITEMS.settings.id, label: 'Global settings', labelKey: 'settings.backup.entryGlobalSettings', kind: 'settings', restorable: true, ...encryptionNote }, () => {
      writeFileAtomic(sources.globalSettingsPath, globalText)
    }, [...GLOBAL_RESTORE_ITEMS.settings.aliases])
  }

  if (ctx.options.confirm && parsedGlobal?.control.auth.enabled === false && actions.has(GLOBAL_RESTORE_ITEMS.settings.id))
    ctx.options.authorizeAuthOff?.()

  const globalSecrets = readText(path.join(staging, 'global', 'secrets.json'))
  if (globalSecrets !== null) {
    const twoStepNote = twoStepEnded(readText(sources.globalSecretsPath), globalSecrets)
    addItem(
      { id: GLOBAL_RESTORE_ITEMS.credentials.id, label: 'Global secrets (accounts)', labelKey: 'settings.backup.entryGlobalSecrets', kind: 'secrets', restorable: true, ...twoStepNote },
      secretsApply('global', GLOBAL_RESTORE_ITEMS.credentials.id, sources.globalSecretsPath, globalSecrets),
      [...GLOBAL_RESTORE_ITEMS.credentials.aliases],
    )
    // One item per secret, so one can come back without the others; each merges by field.
    for (const part of secretParts('global', presentSecretKeys(parseSecrets(globalSecrets)))) {
      const leafId = `${GLOBAL_RESTORE_ITEMS.credentials.id}:${part.key}`
      addItem({
        id: leafId,
        label: `Global secrets: ${SECRET_LABELS[part.key]?.en ?? part.key}`,
        labelKey: 'settings.backup.restoreItemLabel',
        labelParams: { workspace: 'global', item: part.key },
        kind: 'secrets',
        restorable: true,
        ...(part.fields.includes('accounts') ? twoStepNote : { note: null }),
      }, () => {
        // The whole entry, when it is applied, already merges every field this one carries.
        if (actions.has(GLOBAL_RESTORE_ITEMS.credentials.id))
          return
        mergeIntoFile(sources.globalSecretsPath, globalSecrets, part.fields)
      },
      // The leaf's alias spelling (`secrets:password`), so `--exclude secrets` reaches it like its parent.
      GLOBAL_RESTORE_ITEMS.credentials.aliases.map(alias => `${alias}:${part.key}`))
    }
  }

  const tlsInArchive = path.join(staging, 'global', 'tls')
  if (fs.existsSync(tlsInArchive)) {
    const files = fs.readdirSync(tlsInArchive).filter(file => fs.statSync(path.join(tlsInArchive, file)).isFile())
    addItem({ id: GLOBAL_RESTORE_ITEMS.tls.id, label: 'TLS certificate', labelKey: 'settings.backup.entryTlsCertificate', kind: 'tls', restorable: true, note: null }, () => {
      ensureStateDir(sources.tlsDir)
      for (const file of files) {
        const mode = file.endsWith('.key.pem') ? { mode: 0o600 } : {}
        writeFileAtomic(path.join(sources.tlsDir, file), fs.readFileSync(path.join(tlsInArchive, file), 'utf8'), mode)
      }
    }, [...GLOBAL_RESTORE_ITEMS.tls.aliases])
  }
  return { settingsText, parsedGlobal }
}

/** The live workspace, or the one this restore creates for an id this host lacks; `null` when the id cannot be one. */
export function restorableWorkspace(ctx: RestoreContext, id: string): BackupWorkspaceSource | null {
  const { sources, createdWorkspaces, staging, place } = ctx
  const known = sources.workspaces.find(candidate => candidate.id === id) ?? createdWorkspaces.get(id)
  if (known !== undefined)
    return known
  if (workspaceIdSchema(id) instanceof type.errors)
    return null
  // The registry is the only place a label lives; an archive without one falls back to the id.
  const label = readArchivedRegistry(path.join(staging, 'global', REGISTRY)).find(entry => entry.id === id)?.label ?? id
  // Created rather than skipped, so the data pass never matches across workspaces.
  const created: BackupWorkspaceSource = { id, label, ...workspacePathsFor(place.dataRoot, id), servers: [] }
  createdWorkspaces.set(id, created)
  return created
}

/**
 * One item group per workspace the archive names. A workspace this host lacks is created, not
 * skipped; its directories are made only when a leaf applies, so a dry run writes nothing.
 */
export function planWorkspaceItems(ctx: RestoreContext): void {
  const { plan, staging, actions, archivedServers } = ctx
  const { secretsApply, addItem } = itemWriters(ctx)

  const archiveWorkspaces = path.join(staging, 'workspaces')
  if (fs.existsSync(archiveWorkspaces)) {
    for (const entry of fs.readdirSync(archiveWorkspaces, { withFileTypes: true })) {
      if (!entry.isDirectory())
        continue
      const id = entry.name
      const dir = path.join(archiveWorkspaces, id)
      const settings = readText(path.join(dir, 'settings.json'))
      const servers = readText(path.join(dir, 'servers.config.json'))
      const jobs = readText(path.join(dir, 'jobs.config.json'))
      const secrets = readText(path.join(dir, 'secrets.json'))
      const workspace = restorableWorkspace(ctx, id)
      if (workspace === null) {
        plan.skipped.push(`${id} (not a usable workspace id)`)
        plan.skippedItems.push({ label: id, reasonKey: 'settings.restore.reasonInvalidWorkspace' })
        continue
      }
      if (settings !== null) {
        const liftedSettings = readableWorkspaceSettings(settings)
        if (liftedSettings !== null) {
          const settingsText = `${JSON.stringify(liftedSettings, null, 2)}\n`
          addItem({ id: `workspace:${id}:settings`, label: `${workspace.label}: Settings`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'settings' }, kind: 'settings', workspaceId: id, restorable: true, note: null }, () => {
            ensureStateDir(path.dirname(workspace.settingsPath))
            writeFileAtomic(workspace.settingsPath, settingsText)
          })
        }
        else {
          plan.skipped.push(`${workspace.label}: Settings (the archive's settings are not valid)`)
          plan.skippedItems.push({ label: `${workspace.label}: Settings`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'settings' }, reasonKey: 'settings.restore.reasonInvalidSettings' })
        }
      }

      if (servers !== null) {
        const parsed = readableServersFile(servers)
        const liftedServers = parsed === null ? null : liftArchived(JSON.parse(servers))
        if (parsed !== null && liftedServers !== null) {
          const serversText = `${JSON.stringify(liftedServers, null, 2)}\n`
          archivedServers.set(id, parsed)
          addItem({ id: `workspace:${id}:servers`, label: `${workspace.label}: Servers`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'servers' }, kind: 'servers', workspaceId: id, restorable: true, note: null }, () => {
            ensureStateDir(path.dirname(workspace.serversPath))
            writeFileAtomic(workspace.serversPath, serversText)
          })
        }
        else {
          plan.skipped.push(`${workspace.label}: Servers (the archive's servers are not valid)`)
          plan.skippedItems.push({ label: `${workspace.label}: Servers`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'servers' }, reasonKey: 'settings.restore.reasonInvalidServers' })
        }
      }

      if (jobs !== null) {
        const liftedJobs = readableJobsFile(jobs)
        if (liftedJobs !== null) {
          const jobsText = `${JSON.stringify(liftedJobs, null, 2)}\n`
          addItem({ id: `workspace:${id}:jobs`, label: `${workspace.label}: Jobs`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'jobs' }, kind: 'jobs', workspaceId: id, restorable: true, note: null }, () => {
            writeRestoredJobs(workspace.jobsPath, jobsText)
          })
        }
        else {
          plan.skipped.push(`${workspace.label}: Jobs (the archive's jobs are not valid)`)
          plan.skippedItems.push({ label: `${workspace.label}: Jobs`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'jobs' }, reasonKey: 'settings.restore.reasonInvalidJobs' })
        }
      }

      if (secrets !== null) {
        addItem({ id: `workspace:${id}:secrets`, label: `${workspace.label}: Secrets`, labelKey: 'settings.backup.restoreItemLabel', labelParams: { workspace: workspace.label, item: 'secrets' }, kind: 'secrets', workspaceId: id, restorable: true, note: null }, secretsApply('workspace', `workspace:${id}:secrets`, workspace.secretsPath, secrets))
        for (const part of secretParts('workspace', presentSecretKeys(parseSecrets(secrets)))) {
          addItem({
            id: `workspace:${id}:secrets:${part.key}`,
            label: `${workspace.label}: ${SECRET_LABELS[part.key]?.en ?? part.key}`,
            labelKey: 'settings.backup.restoreItemLabel',
            labelParams: { workspace: workspace.label, item: part.key },
            kind: 'secrets',
            workspaceId: id,
            restorable: true,
            note: null,
          }, () => {
            if (actions.has(`workspace:${id}:secrets`))
              return
            ensureStateDir(path.dirname(workspace.secretsPath))
            mergeIntoFile(workspace.secretsPath, secrets, part.fields)
          })
        }
      }
    }
  }
}

/**
 * Where a workspace created by a restore keeps its leaves, under the service's own `dataRoot` rather
 * than the import-time path helpers.
 */
function workspacePathsFor(dataRoot: string, id: string): Pick<BackupWorkspaceSource, 'settingsPath' | 'serversPath' | 'jobsPath' | 'secretsPath'> {
  const dir = path.join(dataRoot, id)
  return {
    settingsPath: path.join(dir, 'settings.json'),
    serversPath: path.join(dir, 'servers.config.json'),
    jobsPath: path.join(dir, 'jobs.config.json'),
    secretsPath: path.join(dir, '.secrets.json'),
  }
}

/**
 * Restores only `fields` from an archived secrets document into a live one, leaving other keys alone
 * and clearing a selected field the archive does not carry.
 */
function mergeIntoFile(target: string, archived: string, fields: string[]): void {
  updateSecretsFile(target, current => mergeSecrets(current, parseSecrets(archived), fields))
}

export function updateSecretsFile(target: string, change: (current: Record<string, unknown>) => Record<string, unknown>): void {
  // The lock every secrets write takes: an account changed meanwhile must not be written back.
  const lock = waitForStateLock(path.dirname(target), 'secrets.lock', 'restore secrets', 5000)
  if (lock === null)
    throw new Error(`another process is writing ${target} — try again in a moment`)
  try {
    writeFileAtomic(target, `${JSON.stringify(change(parseSecrets(readText(target) ?? '')), null, 2)}\n`, { mode: 0o600 })
  }
  finally {
    lock.release()
  }
}

/**
 * Writes a restored `jobs.config.json`, keeping the replaced file as `<file>.bak` (the name
 * `migrate` uses) when there was one.
 */
function writeRestoredJobs(file: string, text: string): void {
  if (fs.existsSync(file))
    fs.copyFileSync(file, `${file}.bak`)
  writeFileAtomic(file, text)
}
