/**
 * This UI's view of the panel API: the shared client plus the contract types the views name. No
 * workspace resolver is installed, so an omitted workspace means "let the panel pick".
 */
export * from '@shared/api-client'
// Named rather than left to the star export: `test/shared/ui-parity.test.ts` reads this file by
// name.
export { restoreStoredBackup, restoreUploadedBackup, uploadUi } from '@shared/api-client'
export type { RestoreOptions } from '@shared/api-client'

export type {
  BackupFile,
  BackupsView,
  ProxyView,
  RestorePlan,
  SettingsView,
  UiStatus,
  WorkspaceView,
} from '@shared/contracts'
