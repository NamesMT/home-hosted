import type { BackupService } from '#src/services/backups'
import type { ServerRef } from '#src/services/backups/restore-plan'
import type { RestorePlan } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { selectionWritesCredentials } from '#src/shared/backup-scope'

/** What `/_hh` and `/api` both do for a backup and a restore: a check added here holds on both channels. */

export interface BackupSelectionInput {
  password?: string
  include?: string[]
  exclude?: string[]
}

/** The path of a stored archive. `resolve` is the allowlist: it refuses anything but a plain archive name. */
export function storedArchive(backups: BackupService, name: string, unknown = 'unknown backup'): string {
  const file = backups.resolve(name)
  if (file === null)
    throw new DetailedError(unknown, { statusCode: 404, code: 'BACKUP_NOT_FOUND' })
  return file
}

/** Takes a backup. `include` and `exclude` together: the exclusion applies after the selection, as in the CLI. */
export async function createBackup(backups: BackupService, { password, include, exclude }: BackupSelectionInput) {
  const result = await backups.create({ password, include, exclude })
  if (!result.ok)
    throw new DetailedError(result.error ?? 'the backup failed', { statusCode: 400, code: 'BACKUP_FAILED' })
  return { file: result.file, files: backups.list(), ...(result.warnings === undefined ? {} : { warnings: result.warnings }) }
}

export interface RestoreInput extends BackupSelectionInput {
  server?: ServerRef
  archive: string
  /** `false` plans only. */
  confirm: boolean
  /** Throws unless this caller may replace the panel's accounts; asked before a restore that would. */
  authorizeCredentials: () => void
  /** The same for a restore whose settings switch authentication off, known only once the archive is open. */
  authorizeAuthOff: () => void
}

/** Plans or applies a restore. A refused archive or password is in the plan; each route answers it its own way. */
export async function restoreBackup(backups: BackupService, { archive, confirm, authorizeCredentials, authorizeAuthOff, password, server, include, exclude }: RestoreInput): Promise<RestorePlan> {
  // One server's restore plans nothing panel-wide.
  if (confirm && server === undefined && selectionWritesCredentials({ include, exclude }))
    authorizeCredentials()
  return await backups.restore(archive, { confirm, password, server, include, exclude, authorizeAuthOff })
}
