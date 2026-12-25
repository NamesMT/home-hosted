export {
  accountCreatedBodySchema,
  accountCreateSchema,
  accountIdBodySchema,
  accountListSchema,
  accountPatchSchema,
  accountSecretSchema,
  accountViewSchema,
  apiTokenScopeSchema,
  loginSchema,
  passwordValueSchema,
  scopeInfoSchema,
} from './contracts/accounts'

export type {
  AccountCreateRequest,
  AccountPatchRequest,
  AccountSecretRequest,
  AccountView,
  LoginRequest,
} from './contracts/accounts'
export {
  backupCopiesFileSchema,
  backupCopiesViewSchema,
  backupCopySchema,
  backupCreateSchema,
  backupEntrySchema,
  backupFileSchema,
  backupOffsiteSchema,
  backupScheduleSchema,
  backupScheduleViewSchema,
  backupSelectionSchema,
  backupsViewSchema,
  backupTestRequestSchema,
  backupTestSchema,
  restoreItemSchema,
  restorePlanSchema,
  restoreRequestSchema,
  restoreSkipSchema,
} from './contracts/backups'

export type {
  BackupCopiesView,
  BackupCopy,
  BackupCreate,
  BackupEntry,
  BackupFile,
  BackupOffsiteConfig,
  BackupScheduleConfig,
  BackupScope,
  BackupSelection,
  BackupsView,
  BackupTest,
  RestoreItem,
  RestorePlan,
  RestoreRequest,
  RestoreSkip,
} from './contracts/backups'
export { configHistorySchema, configUndoneSchema } from './contracts/config-history'

export type { ConfigChange, ConfigFileKind, ConfigUndone } from './contracts/config-history'
/** Every shared schema. The definitions are in `contracts/`, which never imports this file. */
export * from './contracts/core'

export {
  ddnsConfigSchema,
  ddnsCredentialsSchema,
  ddnsDomainSchema,
  ddnsPatchSchema,
  ddnsProviderFieldSchema,
  ddnsProviderInfoSchema,
  ddnsStatusSchema,
  ddnsViewSchema,
} from './contracts/ddns'
export type {
  DdnsAccount,
  DdnsConfig,
  DdnsDomain,
  DdnsPatch,
  DdnsProviderField,
  DdnsProviderInfo,
  DdnsRecordState,
  DdnsRecordType,
  DdnsRecordView,
  DdnsStatus,
  DdnsView,
} from './contracts/ddns'

export { SSE_EVENT_NAMES, sseLogFrameSchema, sseMessageSchema, ssePingFrameSchema, sseServerFrameSchema, sseStateFrameSchema } from './contracts/frames'
export type { SseMessage } from './contracts/frames'

export {
  bufferedLogsResponseSchema,
  jobLogViewSchema,
  logHistoryQuerySchema,
  logHistoryViewSchema,
  logPageQuerySchema,
  logSearchQuerySchema,
  logSearchViewSchema,
  logServersViewSchema,
} from './contracts/logs'
export type { JobLogView, LogCursor, LogHistoryView, LogMatch, LogSearchView, LogServerView } from './contracts/logs'

export {
  proxyCertificateSchema,
  proxyCertificateUploadSchema,
  proxyConfigSchema,
  proxyEngineInstallSchema,
  proxyEngineStatusSchema,
  proxyPatchSchema,
  proxyRouteChangeSchema,
  proxyRoutePatchSchema,
  proxyRouteSchema,
  proxyRouteViewSchema,
  proxyStatusSchema,
  proxyViewSchema,
} from './contracts/proxy'
export type {
  ProxyCertificateState,
  ProxyCertificateView,
  ProxyConfig,
  ProxyDnsAccountView,
  ProxyEngineInfo,
  ProxyEngineStatus,
  ProxyPatch,
  ProxyRoute,
  ProxyRoutePatch,
  ProxyRouteStatus,
  ProxyRouteView,
  ProxyRunState,
  ProxyStatus,
  ProxyTarget,
  ProxyTlsMode,
  ProxyView,
} from './contracts/proxy'
