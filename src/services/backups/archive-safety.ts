import fs from 'node:fs'
import path from 'node:path'
import { isInside } from '#src/helpers/path-inside'
import { isZipArchive, listZip } from '#src/providers/archive'
import { errorMessage } from '#src/shared/error-message'

/** What an archive may hold and where a restore may write: the path-safety gates of backup and restore. */

export const MANIFEST = 'manifest.json'
/** The workspace registry inside an archive, under `global/`. */
export const REGISTRY = 'workspaces.json'
const ALLOWED_ROOTS = new Set(['global', 'workspaces', 'data', 'dumps'])

export interface BackupManifest {
  version: 1
  createdAt: number
  hostname: string
  /** The release that wrote the archive and its config schema; absent in older archives. */
  writtenBy?: string
  schema?: number
  /** `origin` and `workspace` are what let a restore land under *this* machine's paths. */
  data: Array<{ slug: string, path: string, origin?: string, workspace?: string }>
  /** Entries whose `dump` hook ran, and whose dump is under `dumps/<workspace>/<server>/`. */
  dumps?: Array<{ workspaceId: string, serverId: string }>
}

/**
 * Whether one archive path segment is a name a filesystem will accept as-is: no separator (`\` on
 * Windows), no `:` (drive/stream), no control character.
 */
function isPortableSegment(segment: string): boolean {
  for (const character of segment) {
    const code = character.codePointAt(0) ?? 0
    if (character === '\\' || character === ':' || code < 0x20 || code === 0x7F)
      return false
  }
  return true
}

/**
 * Structural allowlist for archive entries. A regex alone is not enough: `..`
 * is made of allowed characters, so segments are checked explicitly and any
 * entry that could resolve outside the staging directory aborts the restore.
 */
export function isSafeArchiveEntry(entry: string): boolean {
  if (entry.startsWith('/') || entry.includes('\0'))
    return false

  const cleaned = entry.replace(/^\.\//, '').replace(/\/+$/, '')
  if (cleaned.length === 0)
    return true
  if (cleaned === MANIFEST)
    return true

  const segments = cleaned.split('/')
  if (segments.some(segment => segment.length === 0 || segment === '.' || segment === '..'))
    return false
  if (!ALLOWED_ROOTS.has(segments[0]!))
    return false
  // Not a character allowlist: a declared tree holds arbitrary names; only a segment that could move
  // the path is refused.
  return segments.every(isPortableSegment)
}

/**
 * The gates an archive passes before a restore is planned from it: it is a zip, and every entry is
 * inside the layout this service writes. Shared by the upload route and `backup restore --from`.
 */
export type ArchiveAdmission
  = | { ok: true, entries: Awaited<ReturnType<typeof listZip>> }
    | { ok: false, error: string }

export async function admitArchive(archivePath: string): Promise<ArchiveAdmission> {
  if (!isZipArchive(archivePath))
    return { ok: false, error: 'the archive is not a home-hosted backup (a zip file was expected)' }

  // The central directory is readable without a password, so a backup can be listed and its
  // selection offered before the password is ever entered.
  let entries: Awaited<ReturnType<typeof listZip>>
  try {
    entries = await listZip(archivePath)
  }
  catch (error) {
    return { ok: false, error: `the archive could not be read: ${errorMessage(error)}` }
  }

  if (entries.length === 0)
    return { ok: false, error: 'the archive is empty' }
  if (entries.length > 100_000)
    return { ok: false, error: 'the archive has too many entries' }

  const invalid = entries.filter(entry => !isSafeArchiveEntry(entry.name))
  if (invalid.length > 0)
    return { ok: false, error: `the archive contains unexpected entries (e.g. ${invalid.slice(0, 3).map(entry => entry.name).join(', ')})` }

  return { ok: true, entries }
}

/** Resolves symlinks on the deepest existing ancestor, keeping the rest verbatim. */
export function resolveExisting(target: string): string {
  let prefix = target
  const rest: string[] = []
  for (;;) {
    try {
      return path.join(fs.realpathSync(prefix), ...rest)
    }
    catch {
      const parent = path.dirname(prefix)
      if (parent === prefix)
        return target
      rest.unshift(path.basename(prefix))
      prefix = parent
    }
  }
}

/**
 * `isInside` after resolving symlinks, so a link inside a declared path cannot stand for somewhere
 * else on either capture or restore.
 */
export function isInsideResolved(parent: string, child: string): boolean {
  // Both sides resolve, so a symlinked ancestor (`/var` on macOS) cancels out.
  return isInside(resolveExisting(path.resolve(parent)), resolveExisting(path.resolve(child)))
}

/**
 * Every file name the panel writes a secret into. A secrets document reaches an archive only through
 * `copySecrets`, so the raw data copy, out or back, refuses these names wherever a declared tree holds them.
 */
const SECRET_FILE_NAMES = ['.control-secrets.json', '.secrets.json', '.shared-credential', '.shared-credential.next'] as const

/** The live name, or the temp name `writeFileAtomic` leaves behind if it crashed before the rename. */
const SECRET_DOCUMENT_NAMES = new RegExp(
  // `i`, because a case-insensitive filesystem can give the hex suffix back in either case.
  `^(?:${SECRET_FILE_NAMES.map(name => name.replaceAll('.', '\\.')).join('|')})(?:\\.\\d+\\.[0-9a-f]{8}\\.tmp)?$`,
  'i',
)

export function isSecretDocument(name: string): boolean {
  return SECRET_DOCUMENT_NAMES.test(name)
}
