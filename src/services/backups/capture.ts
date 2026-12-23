import type { SecretScope } from '#src/config/secret-parts'
import type { BackupManifest } from '#src/services/backups/archive-safety'
import type { ArchivePlace } from '#src/services/backups/paths'
import type { BackupSources } from '#src/services/backups/sources'
import type { BackupFile } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { archivableSecrets, parseSecrets, pickSecrets, presentSecretKeys, secretParts } from '#src/config/secret-parts'
import { copyTree } from '#src/helpers/copy-tree'
import { isInside } from '#src/helpers/path-inside'
import { ensureStateDir } from '#src/helpers/paths'
import { appVersion } from '#src/helpers/version'
import { hookFailure, runBackupHook } from '#src/providers/backup-hook'
import { MANIFEST, REGISTRY, resolveExisting } from '#src/services/backups/archive-safety'
import { declaredData, slugifyPath } from '#src/services/backups/paths'
import { readText } from '#src/services/backups/sources'
import { selectionOf } from '#src/shared/backup-scope'
import { isGeneratedPath } from '#src/shared/generated'

/** Copies what a backup asked for into a staging tree, ending with the manifest. Nothing here writes an archive. */

/**
 * Every file name the panel writes a secret into. A secrets document reaches an archive only through
 * `copySecrets`, so the raw data copy refuses these names wherever a declared tree holds them.
 */
const SECRET_FILE_NAMES = ['.control-secrets.json', '.secrets.json', '.shared-credential', '.shared-credential.next'] as const

/** The live name, or the temp name `writeFileAtomic` leaves behind if it crashed before the rename. */
const SECRET_DOCUMENT_NAMES = new RegExp(
  // `i`, because a case-insensitive filesystem can give the hex suffix back in either case.
  `^(?:${SECRET_FILE_NAMES.map(name => name.replaceAll('.', '\\.')).join('|')})(?:\\.\\d+\\.[0-9a-f]{8}\\.tmp)?$`,
  'i',
)

function isSecretDocument(name: string): boolean {
  return SECRET_DOCUMENT_NAMES.test(name)
}

/** True when the tree at `root` contains at least one file (stops at the first). */
function holdsAnyFile(root: string): boolean {
  let stats: fs.Stats | undefined
  try {
    stats = fs.lstatSync(root)
  }
  catch {
    return false
  }
  if (!stats.isDirectory())
    return stats.isFile()
  let names: string[]
  try {
    names = fs.readdirSync(root)
  }
  catch {
    return false
  }
  return names.some(name => holdsAnyFile(path.join(root, name)))
}

/** Copies one source into the staging tree; false when there was nothing there. */
async function copyInto(place: ArchivePlace, staging: string, relative: string, source: string, ignoreGenerated = false): Promise<boolean> {
  if (!fs.existsSync(source))
    return false
  const target = path.join(staging, relative)
  ensureStateDir(path.dirname(target))
  // Never copy the archive directory into itself. Both sides resolved: `copyTree` walks the real path
  // of a declared root that is itself a link.
  const archiveDir = resolveExisting(path.resolve(place.directory))
  const root = resolveExisting(path.resolve(source))
  await copyTree(source, target, (from) => {
    const resolved = path.resolve(from)
    if (isInside(archiveDir, resolved))
      return false
    // Secrets never travel raw, nor the temp copy a crashed atomic write leaves.
    if (isSecretDocument(path.basename(resolved)))
      return false
    if (!ignoreGenerated || resolved === root)
      return true
    return !isGeneratedPath(path.relative(root, resolved))
  })
  return true
}

/** How a backup ended. `publicError` is the reason without what a hook printed, for a message that leaves the machine. */
export interface BackupOutcome { ok: boolean, file?: BackupFile, error?: string, publicError?: string, warnings?: string[] }

/** Fills `staging` with the selected state, data and dumps. A refusal removes the tree again; a throw leaves that to the caller. */
export async function captureSelection(
  staging: string,
  place: ArchivePlace,
  sources: BackupSources,
  options: { include?: string[], exclude?: string[] },
  createdAt: number,
): Promise<{ ok: true, warnings: string[] } | { ok: false, error: string, publicError?: string }> {
  const selects = selectionOf(options)
  // `wanted` answers which fields were named, for the secrets narrowing below.
  const wanted = options.include === undefined ? null : new Set(options.include)
  // A workspace id alone means every leaf of that workspace.
  const capturesWorkspace = (id: string, suffix: string): boolean => selects(`workspace:${id}:${suffix}`)
  /** The secrets of one scope the request asked for; `null` means every one of them. */
  const selectedSecretFields = (entryId: string, path: string, scope: SecretScope, workspaceId?: string): string[] | null => {
    const present = presentSecretKeys(parseSecrets(readText(path) ?? ''))
    const parts = secretParts(scope, present)
    // Per field: `--include global:secrets:password` names one field, not its siblings.
    const picked = parts.filter((part) => {
      if (selects.isExcluded(entryId) || selects.isExcluded(`${entryId}:${part.key}`))
        return false
      return wanted === null
        || wanted.has(entryId)
        || (workspaceId !== undefined && wanted.has(`workspace:${workspaceId}`))
        || wanted.has(`${entryId}:${part.key}`)
        || part.fields.some(field => wanted.has(`${entryId}:${field}`))
    })
    return picked.length === parts.length ? null : picked.flatMap(part => part.fields)
  }

  ensureStateDir(staging)
  let captured = 0
  const copy = async (relative: string, source: string, ignoreGenerated = false): Promise<void> => {
    if (await copyInto(place, staging, relative, source, ignoreGenerated))
      captured++
  }
  /**
   * Captures one secrets file, narrowed to the picked secrets; the restore side merges by field.
   */
  const copySecrets = async (relative: string, source: string, entryId: string, scope: SecretScope, workspaceId?: string): Promise<void> => {
    const text = readText(source)
    if (text === null)
      return
    const fields = selectedSecretFields(entryId, source, scope, workspaceId)
    // A whole selection still strips the plaintext first-run password. Never fall back to copying the
    // original bytes: unreadable is not safe to copy verbatim.
    const chosen = fields === null ? archivableSecrets(text) : pickSecrets(parseSecrets(text), fields)
    if (chosen === null)
      return
    const target = path.join(staging, relative)
    ensureStateDir(path.dirname(target))
    // 0600, as the live file: the archive must not be more readable than its source.
    fs.writeFileSync(target, chosen.endsWith('\n') ? chosen : `${chosen}\n`, { mode: 0o600 })
    captured++
  }

  // True when the request touches a secrets entry, one of its leaves, or (for a workspace) the
  // workspace id. Upwards too: a named leaf still needs its file captured.
  const touchesSecrets = (entryId: string, workspaceId?: string): boolean =>
    selects(entryId)
    || (wanted !== null && [...wanted].some(id => id.startsWith(`${entryId}:`)))
    || (workspaceId !== undefined && selects(`workspace:${workspaceId}:secrets`))

  if (selects('global:settings'))
    await copy('global/settings.json', sources.globalSettingsPath)
  if (touchesSecrets('global:secrets'))
    await copySecrets('global/secrets.json', sources.globalSecretsPath, 'global:secrets', 'global')
  if (selects('global:tls'))
    await copy('global/tls', sources.tlsDir)
  // Always: the registry is how a restore onto a blank host learns a workspace exists. Not counted as
  // a capture, so an empty selection is still refused below.
  await copyInto(place, staging, `global/${REGISTRY}`, sources.registryPath)

  /**
   * The dump phase, before anything is copied: the dump is the authoritative artifact, and a failed
   * one must not leave an archive that looks complete. Output lands in `dumps/<workspace>/<server>/`.
   */
  const dumped: Array<{ workspaceId: string, serverId: string }> = []
  for (const workspace of sources.workspaces) {
    for (const server of workspace.servers) {
      const hook = server.dump
      if (hook === undefined || hook === null)
        continue
      // The dump belongs to the entry: an exclusion of the entry or its dump skips running the hook.
      if (!selects(`workspace:${workspace.id}:dump:${server.id}`)) {
        continue
      }
      const relative = path.join('dumps', workspace.id, server.id)
      const dumpDir = path.join(staging, relative)
      const result = await runBackupHook(hook, server, dumpDir)
      if (!result.ok) {
        await fs.promises.rm(staging, { recursive: true, force: true })
        // What the hook printed may hold a credential, so it stays out of a message that leaves the machine.
        return { ok: false, error: hookFailure('dump', server, result), publicError: hookFailure('dump', server, { ...result, output: '' }) }
      }
      dumped.push({ workspaceId: workspace.id, serverId: server.id })
    }
  }

  const data: BackupManifest['data'] = []
  const warnings: string[] = []
  for (const workspace of sources.workspaces) {
    const root = `workspaces/${workspace.id}`
    if (capturesWorkspace(workspace.id, 'settings'))
      await copy(`${root}/settings.json`, workspace.settingsPath)
    if (capturesWorkspace(workspace.id, 'servers'))
      await copy(`${root}/servers.config.json`, workspace.serversPath)
    // Skipped when absent, so a workspace with no jobs gains no empty `jobs.config.json` on restore.
    if (capturesWorkspace(workspace.id, 'jobs'))
      await copy(`${root}/jobs.config.json`, workspace.jobsPath)
    if (touchesSecrets(`workspace:${workspace.id}:secrets`, workspace.id))
      await copySecrets(`${root}/secrets.json`, workspace.secretsPath, `workspace:${workspace.id}:secrets`, 'workspace', workspace.id)

    for (const declared of declaredData(workspace.servers, sources.includePaths, place)) {
      if (!declared.included)
        continue
      if (!capturesWorkspace(workspace.id, `data:${declared.path}`))
        continue
      if (!fs.existsSync(declared.path))
        continue
      // The same directory declared by two workspaces (a global include path) is captured once.
      const resolved = path.resolve(declared.path)
      if (data.some(entry => path.resolve(entry.path) === resolved))
        continue
      const slug = slugifyPath(declared.path)
      if (!await copyInto(place, staging, path.join('data', slug), declared.path, declared.ignoreGenerated))
        continue
      captured++
      data.push({ slug, path: declared.path, origin: declared.origin, workspace: workspace.id })
      // Captured but empty (an unmounted volume?): still written, but not silently.
      if (!holdsAnyFile(path.join(staging, 'data', slug)))
        warnings.push(`"${declared.path}" was captured but holds no files`)
    }
  }

  // A selection (an exclusion is one too) that captured nothing would only produce a manifest.
  if ((wanted !== null || (options.exclude?.length ?? 0) > 0) && captured === 0) {
    await fs.promises.rm(staging, { recursive: true, force: true })
    return { ok: false, error: 'nothing was selected to back up' }
  }

  const manifest: BackupManifest = {
    version: 1,
    createdAt,
    hostname: os.hostname(),
    writtenBy: appVersion(),
    schema: CONFIG_SCHEMA,
    data,
    // Distinguishes "no dump for it" from "taken before the hook existed".
    ...(dumped.length === 0 ? {} : { dumps: dumped }),
  }
  fs.writeFileSync(path.join(staging, MANIFEST), `${JSON.stringify(manifest, null, 2)}\n`)
  return { ok: true, warnings }
}
