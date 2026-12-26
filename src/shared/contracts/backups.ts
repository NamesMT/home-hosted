/** Backups: the archive list, the capture tree, the restore plan and both request shapes. */
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { passwordValueSchema } from './accounts'
import { workspaceIdSchema } from './common'

/** How the copy of one archive to the second place went. */
export const backupCopySchema = lazy(() => type({
  'archive': 'string',
  'automatic': 'boolean',
  /**
   * `copied`: the command exited 0; `verified`: the check passed too; `refused`: a plain archive that may not leave; `skipped`: a newer
   * one was ready first.
   */
  'status': '"running" | "copied" | "verified" | "failed" | "refused" | "skipped"',
  'at': 'number',
  /** In words; for a failed command, with its last output lines. */
  'reason?': 'string',
  'durationMs?': 'number',
}))
export type BackupCopy = typeof backupCopySchema.infer

const copiesFailingSchema = lazy(() => type({
  /** When the first automatic archive of this run of failures was not copied. */
  since: 'number',
  archive: 'string',
  reason: 'string',
}))

/** Where the off-site copies stand. `failing` lasts from the first failed automatic copy to the next good one. */
export const backupCopiesViewSchema = lazy(() => type({
  /** The archive being sent now. */
  'running?': 'string',
  'last?': backupCopySchema,
  'failing?': copiesFailingSchema,
}))
export type BackupCopiesView = typeof backupCopiesViewSchema.infer

/** `.hh/backup-copies.json`: the results, kept so a restart neither forgets nor repeats a failure. */
export const backupCopiesFileSchema = lazy(() => type({
  'last?': backupCopySchema,
  'failing?': copiesFailingSchema,
  'copies': backupCopySchema.array(),
}))

export const backupFileSchema = lazy(() => type({
  'name': 'string',
  'sizeBytes': 'number',
  'createdAt': 'number',
  'encrypted': 'boolean',
  /** Absent when no off-site copy was ever tried. */
  'copy?': backupCopySchema,
}))

export type BackupFile = typeof backupFileSchema.infer

/** One selectable backup entry: a global item, or a workspace whose `items` are its sub-choices. */
export const backupEntrySchema = lazy(() => type({
  /** `global:settings` | `global:secrets` | `global:tls` | `workspace:<id>`. */
  'id': 'string',
  /** The panel's English wording, for older or single-language UIs; a translated UI uses `labelKey`. */
  'label': 'string',
  /** A catalog key for `label`, with its placeholder values, so a UI can render its own language. */
  'labelKey?': 'string',
  'labelParams?': 'Record<string, string>',
  'kind': '"settings" | "secrets" | "tls" | "workspace"',
  'workspaceId?': 'string',
  'note': 'string | null',
  'noteKey?': 'string',
  'noteParams?': 'Record<string, string>',
  'items': type({
    'id': 'string',
    'label': 'string',
    'labelKey?': 'string',
    'labelParams?': 'Record<string, string>',
    'kind': '"settings" | "servers" | "secrets" | "jobs" | "data"',
    /** Which secret a `secrets` leaf carries (`password`, `apiToken`, `telegram`, `ddns`, …). */
    'secret?': 'string',
    'path?': 'string',
    /** Who declared a data path: `global`, `<serverId>:backupPaths` or `<serverId>:<ENV>`. */
    'origin?': 'string',
    'included': 'boolean',
    'note': 'string | null',
    'noteKey?': 'string',
    'noteParams?': 'Record<string, string>',
    'ignoreGenerated?': 'boolean',
  }).array(),
}))
export type BackupEntry = typeof backupEntrySchema.infer

/**
 * What an automatic backup captures: `only` is `--include`, `except` is `--all --exclude`, and a
 * coarse id covers every leaf under it. An empty `ids` is refused as ambiguous.
 */
export const backupScopeSchema = lazy(() => type({
  mode: '"only" | "except"',
  ids: type('string >= 1').array().atLeastLength(1),
}).onUndeclaredKey('reject'))
export type BackupScope = typeof backupScopeSchema.infer

export const backupScheduleSchema = lazy(() => type({
  /** 0 turns the schedule off; otherwise the gap between automatic archives. */
  intervalMs: 'number.integer >= 0 = 0',
  /** How many automatic archives to keep. Manual ones are never pruned by it. */
  keep: 'number.integer >= 1 = 7',
  /** Absent means the whole default scope; not defaulted, so an untouched file stays distinguishable. */
  scope: backupScopeSchema.optional(),
  /** Encrypt every automatic archive with the stored backup password; without one the pass fails. */
  encrypt: 'boolean?',
}).onUndeclaredKey('reject'))
export type BackupScheduleConfig = typeof backupScheduleSchema.infer

/** A second is the least that can start a program; a day bounds a hung upload. */
export const offsiteTimeoutSchema = lazy(() => type('1000 <= number.integer <= 86400000'))

/** Checks a copy after it was sent, with the same placeholders. An empty `command` means no check. */
const offsiteVerifySchema = lazy(() => type({
  command: 'string <= 1024 = ""',
  args: type('string <= 4096').array().atMostLength(64).default(() => []),
  timeoutMs: offsiteTimeoutSchema.default(3_600_000),
  /** Its output must also contain the archive's SHA-256, as `sha256sum` and `rclone hashsum` print it. */
  expectSha256: 'boolean = false',
}).onUndeclaredKey('reject'))

/**
 * Sending each finished archive to a second place: one program and its argument list, never a shell.
 * `{archive}` is the archive's path and `{name}` its file name. No `env` on purpose: this file is no
 * place for a credential, and rclone, ssh and restic each have their own.
 */
export const backupOffsiteSchema = lazy(() => type({
  enabled: 'boolean = false',
  command: 'string <= 1024 = ""',
  args: type('string <= 4096').array().atMostLength(64).default(() => []),
  timeoutMs: offsiteTimeoutSchema.default(3_600_000),
  /** An archive can hold secrets, so a plain one stays on the machine unless this says otherwise. */
  allowUnencrypted: 'boolean = false',
  verify: offsiteVerifySchema.default(() => ({})),
}).onUndeclaredKey('reject'))
export type BackupOffsiteConfig = typeof backupOffsiteSchema.infer

/** The schedule as a response carries it: undeclared keys are accepted at every level (`scope` is nested). */
export const backupScheduleViewSchema = lazy(() => backupScheduleSchema.onDeepUndeclaredKey('ignore'))

export const backupOffsiteViewSchema = lazy(() => backupOffsiteSchema.onDeepUndeclaredKey('ignore'))

export const backupsViewSchema = lazy(() => type({
  'enabled': 'boolean',
  'dir': 'string',
  'keep': 'number',
  /** Optional for an older panel; read as the schema defaults when absent. */
  'schedule?': backupScheduleViewSchema,
  /** Whether a password for automatic archives is stored — never the value. Absent on an older panel. */
  'schedulePasswordSet?': 'boolean',
  /** The off-site copy's settings, absent until set up; and how the copies are going. */
  'offsite?': backupOffsiteViewSchema,
  'copies?': backupCopiesViewSchema,
  /** When the last automatic archive was written; null until one has run. */
  'lastAutomaticAt?': 'number | null',
  /** Why the last scheduled pass failed, and when; null once a pass succeeds. */
  'scheduleError?': type({
    message: 'string',
    at: 'number',
  }),
  'includePaths': type('string[]'),
  /** Sent only by an older panel; the selection model now lives at `GET /api/backups`. */
  'entries?': backupEntrySchema.array(),
  'files?': backupFileSchema.array(),
}))
export type BackupsView = typeof backupsViewSchema.infer

/** What a capture could include and what is on disk; its own route because building it is too costly per frame. */
export const backupSelectionSchema = lazy(() => type({
  dir: 'string',
  entries: backupEntrySchema.array(),
  files: backupFileSchema.array(),
}))
export type BackupSelection = typeof backupSelectionSchema.infer

/** One restorable slice of an archive: a global item, a workspace item, or a data path. */
export const restoreItemSchema = lazy(() => type({
  /** A backup entry or leaf id (`workspace:<id>:servers`, `data:<path>`, ...). */
  'id': 'string',
  'label': 'string',
  'labelKey?': 'string',
  'labelParams?': 'Record<string, string>',
  'kind': '"settings" | "secrets" | "servers" | "jobs" | "tls" | "data"',
  'workspaceId?': 'string',
  /** false when the current instance does not declare it, or it is not in the archive. */
  'restorable': 'boolean',
  'selected': 'boolean',
  'note': 'string | null',
  'noteKey?': 'string',
  'noteParams?': 'Record<string, string>',
}))
export type RestoreItem = typeof restoreItemSchema.infer

/** Why one thing was skipped, in parts, so a translated UI can word it; `skipped` keeps the English sentences. */
export const restoreSkipSchema = lazy(() => type({
  'label': 'string',
  'labelKey?': 'string',
  'labelParams?': 'Record<string, string>',
  /** A catalog key for the parenthesis, e.g. `not selected`; absent when there is none. */
  'reasonKey?': 'string',
  'reasonParams?': 'Record<string, string>',
}))
export type RestoreSkip = typeof restoreSkipSchema.infer

export const restorePlanSchema = lazy(() => type({
  'dryRun': 'boolean',
  'encrypted': 'boolean',
  'needsPassword': 'boolean',
  /** Where the archive says it came from; absent for an older archive or panel. */
  'archive?': type({
    'writtenBy?': 'string',
    'schema?': 'number',
  }),
  'items': restoreItemSchema.array(),
  /** The one server this plan was asked for. */
  'server?': type({ workspaceId: 'string', id: 'string' }),
  /** Every server the archive holds, each of which can be restored alone; absent from a one-server plan and an older panel. */
  'archivedServers?': type({ workspaceId: 'string', id: 'string' }).array(),
  /** One row per backup hook that ran; `output` is a bounded tail, not a log. */
  'hooks?': type({
    'serverId': 'string',
    'workspaceId': 'string',
    'action': '"dump" | "load"',
    'ok': 'boolean',
    'output?': 'string',
  }).array(),
  'applied': type('string[]'),
  /** The ids `applied` names, so a UI can render its own labels. */
  'appliedIds?': type('string[]'),
  'skipped': type('string[]'),
  'skippedItems?': restoreSkipSchema.array(),
  /** Only the panel's own listener needs a restart; its servers are re-read live. */
  'restartRequired': 'boolean',
  'reloaded': 'boolean',
  /** Running servers whose declared data path this restore overwrote: anything written since the archive is gone. */
  'replacedUnderRunning?': type({
    workspaceId: 'string',
    serverId: 'string',
    path: 'string',
  }).array(),
  /** Workspaces this restore created because the archive named them and the host did not have them. */
  'createdWorkspaces?': type('string[]'),
  'error': 'string?',
}))
export type RestorePlan = typeof restorePlanSchema.infer

export const backupTestRequestSchema = lazy(() => type({
  /** For an encrypted archive. Never stored. */
  password: passwordValueSchema.optional(),
}).onUndeclaredKey('reject'))

/** What a trial restore into a temporary folder found. */
export const backupTestSchema = lazy(() => type({
  /** Everything in the archive can be restored; `missing` does not change it. */
  'ok': 'boolean',
  'encrypted': 'boolean',
  /** No password was given for an encrypted archive, or it was wrong. */
  'needsPassword': 'boolean',
  'archive?': type({
    'writtenBy?': 'string',
    'schema?': 'number',
  }),
  /** What came back; `files` and `bytes` for a data path. */
  'restored': type({ 'id': 'string', 'label': 'string', 'files?': 'number', 'bytes?': 'number' }).array(),
  /** Why something in the archive would not come back. */
  'problems': type('string[]'),
  'notes': type('string[]'),
  /** What this machine has now and the archive does not: left out, or added since. */
  'missing': type({ id: 'string', label: 'string' }).array(),
}))
export type BackupTest = typeof backupTestSchema.infer

export const backupCreateSchema = lazy(() => type({
  /** Optional: encrypts the archive. Never stored. */
  password: passwordValueSchema.optional(),
  /** Leaf ids to capture (`global:settings`, `workspace:<id>:servers`, `data:<path>`, ...); omitted means everything. */
  include: type('string[] >= 1').optional(),
  /** Leaf ids to leave out, applied after `include`. Empty is refused as ambiguous, like `include`. */
  exclude: type('string[] >= 1').optional(),
}).onUndeclaredKey('reject'))
export type BackupCreate = typeof backupCreateSchema.infer

export const restoreRequestSchema = lazy(() => type({
  name: 'string?',
  password: passwordValueSchema.optional(),
  /** Restores this server only: its entry, its secret values and its data. `workspaceId` may be left out when one workspace in the archive has this id. */
  server: type({ 'workspaceId?': workspaceIdSchema, 'id': 'string >= 1' }).onUndeclaredKey('reject').optional(),
  /** Item ids to restore; omitted means every restorable item. */
  include: type('string[]').optional(),
  /** Item ids to leave out, applied after `include`. Empty is refused as ambiguous. */
  exclude: type('string[] >= 1').optional(),
}).onUndeclaredKey('reject'))
export type RestoreRequest = typeof restoreRequestSchema.infer
