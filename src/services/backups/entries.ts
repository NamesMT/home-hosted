import type { SecretScope } from '#src/config/secret-parts'
import type { ArchivePlace } from '#src/services/backups/paths'
import type { BackupSources, BackupWorkspaceSource } from '#src/services/backups/sources'
import type { BackupEntry } from '#src/shared/contracts'
import fs from 'node:fs'
import { KNOWN_SECRET_KEYS, parseSecrets, presentSecretKeys, secretParts } from '#src/config/secret-parts'
import { declaredData } from '#src/services/backups/paths'
import { readText } from '#src/services/backups/sources'

/** The selection tree: everything a backup could capture, with the ids a request names it by. */

/** Wording and catalog key of each known secret; an unlisted key reads as its own name. */
export const SECRET_LABELS: Record<string, { en: string, key?: string }> = {
  password: { en: 'Password (before 0.14)', key: 'settings.backup.secretPassword' },
  apiToken: { en: 'API token (before 0.14)', key: 'settings.backup.secretApiToken' },
  telegram: { en: 'Telegram bot token', key: 'settings.backup.secretTelegram' },
  ddns: { en: 'DDNS credentials', key: 'settings.backup.secretDdns' },
  accounts: { en: 'Accounts', key: 'settings.backup.secretAccounts' },
  apiTokens: { en: 'API tokens (before 0.15)', key: 'settings.backup.secretApiTokens' },
  serverEnv: { en: 'Server secret environment', key: 'settings.backup.secretServerEnv' },
  jobEnv: { en: 'Job secret environment', key: 'settings.backup.secretJobEnv' },
  deployHooks: { en: 'Push webhook secrets', key: 'settings.backup.secretDeployHooks' },
}

/** The note on a file, or a secret, this panel does not have. */
const NOT_SET = { note: 'not set', noteKey: 'settings.backup.noteMissing' } as const

/** Pre-accounts slots: an upgraded file no longer has them, so an absent one is not worth a row. */
const LEGACY_SECRET_SLOTS = new Set(['password', 'apiToken'])

/** Selectable entries: the three global slices, then one per workspace. */
export function backupEntries(sources: BackupSources, place: ArchivePlace): BackupEntry[] {
  const entries: BackupEntry[] = [
    { id: 'global:settings', label: 'Global settings', labelKey: 'settings.backup.entryGlobalSettings', kind: 'settings', ...missingNote(sources.globalSettingsPath), items: [] },
    { id: 'global:secrets', label: 'Global secrets (accounts)', labelKey: 'settings.backup.entryGlobalSecrets', kind: 'secrets', ...missingNote(sources.globalSecretsPath), items: secretItems('global', 'global:secrets', sources.globalSecretsPath) },
    { id: 'global:tls', label: 'TLS certificate', labelKey: 'settings.backup.entryTlsCertificate', kind: 'tls', ...missingNote(sources.tlsDir), items: [] },
  ]

  for (const workspace of sources.workspaces) {
    entries.push({
      id: `workspace:${workspace.id}`,
      label: workspace.label,
      kind: 'workspace',
      workspaceId: workspace.id,
      note: null,
      items: workspaceItems(workspace, sources.includePaths, place),
    })
  }

  return entries
}

/**
 * One leaf per secret, so one can come back without the others. Derived from the file's own keys,
 * so a secret added later appears without a second list.
 */
function secretItems(scope: SecretScope, entryId: string, path: string): BackupEntry['items'] {
  const present = presentSecretKeys(parseSecrets(readText(path) ?? ''))
  const parts = secretParts(scope, present)
  // Every known slot is listed, set or not; an unknown key in the file is listed as its own name.
  const known = KNOWN_SECRET_KEYS[scope]
  const missing = known.filter(key => !parts.some(part => part.key === key) && !LEGACY_SECRET_SLOTS.has(key))
  const leaf = (key: string, included: boolean): BackupEntry['items'][number] => {
    const label = SECRET_LABELS[key]
    return {
      id: `${entryId}:${key}`,
      label: label?.en ?? key,
      ...(label?.key === undefined ? {} : { labelKey: label.key }),
      kind: 'secrets',
      secret: key,
      included,
      ...(included ? { note: null } : NOT_SET),
    }
  }
  return [...parts.map(part => leaf(part.key, true)), ...missing.map(key => leaf(key, false))]
}

function workspaceItems(workspace: BackupWorkspaceSource, includePaths: string[], place: ArchivePlace): BackupEntry['items'] {
  const id = workspace.id
  const items: BackupEntry['items'] = [
    { id: `workspace:${id}:settings`, label: 'Settings', labelKey: 'settings.backup.leafSettings', kind: 'settings', included: true, ...missingNote(workspace.settingsPath) },
    { id: `workspace:${id}:servers`, label: 'Servers', labelKey: 'settings.backup.leafServers', kind: 'servers', included: true, ...missingNote(workspace.serversPath) },
    { id: `workspace:${id}:jobs`, label: 'Jobs', labelKey: 'settings.backup.leafJobs', kind: 'jobs', included: true, ...missingNote(workspace.jobsPath) },
    // The whole-file leaf is what older clients send; the per-secret leaves follow it.
    { id: `workspace:${id}:secrets`, label: 'Secrets', labelKey: 'settings.backup.leafSecrets', kind: 'secrets', included: true, ...missingNote(workspace.secretsPath) },
    ...secretItems('workspace', `workspace:${id}:secrets`, workspace.secretsPath),
  ]

  for (const declared of declaredData(workspace.servers, includePaths, place)) {
    items.push({
      id: `workspace:${id}:data:${declared.path}`,
      label: declared.path,
      kind: 'data',
      path: declared.path,
      origin: declared.origin,
      included: declared.included,
      note: declared.note,
      ...(declared.noteKey === undefined ? {} : { noteKey: declared.noteKey }),
      ...(declared.noteParams === undefined ? {} : { noteParams: declared.noteParams }),
      ignoreGenerated: declared.ignoreGenerated,
    })
  }

  return items
}

function missingNote(target: string): Pick<BackupEntry, 'note' | 'noteKey'> {
  return fs.existsSync(target) ? { note: null } : NOT_SET
}
