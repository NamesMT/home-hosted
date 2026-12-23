/** This UI's API barrel and resolver callback; `selection.ts` owns the workspace ref to avoid a circular import. */
import { useWorkspaceResolver } from '@shared/api-client'
import { selectedWorkspaceId } from '@/lib/selection'

export * from '@shared/api-client'
// Named rather than left to the star export: `test/shared/ui-parity.test.ts` reads this file by
// name.
export { restoreStoredBackup, restoreUploadedBackup, uploadUi } from '@shared/api-client'
export type { RestoreOptions } from '@shared/api-client'

useWorkspaceResolver(() => selectedWorkspaceId.value)

export type {
  BackupFile,
  BackupsView,
  RestorePlan,
  SettingsSaved,
  SettingsView,
  WorkspaceView,
} from '@shared/contracts'

/** A data path a backup would capture, flattened out of the entry tree. */
export interface BackupPathEntry {
  path: string
  /** Which leaf this path is in a backup's `include`; older panels omit it. */
  id?: string
  origin: string
  included: boolean
  note: string | null
}
