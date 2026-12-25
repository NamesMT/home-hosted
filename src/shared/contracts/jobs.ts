import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { actionOriginSchema, logLineSchema } from './activity'
import { labelOrNullSchema, secretEnvNamesSchema } from './common'

/** Jobs: the config file, its patches, runs and views. */

/** Only the shape (exactly five fields); `cronProblem()` checks the contents at every write. */
export const cronExpressionSchema = lazy(() => type(/^\S+(?: +\S+){4}$/)
  .describe('a 5-field cron expression (minute hour day-of-month month day-of-week); no seconds field, no @macros'))

/** The refusal for a servers entry that still carries a job field (`kind`/`schedule`); `null` when it carries neither. */
export function entryHasJobFields(entry: Record<string, unknown>, command?: string): string | null {
  const hasKind = typeof entry.kind === 'string'
  const hasSchedule = typeof entry.schedule === 'string'
  if (!hasKind && !hasSchedule)
    return null
  // The caller supplies the command: `src/shared` cannot call `invocation()`, which carries `--home`.
  const migrate = command === undefined ? 'the migrate command' : `\`${command} migrate\``
  if (entry.kind === 'job') {
    return `this entry is a \`job\`, which now lives in jobs.config.json — run ${migrate} to move it, then remove \`kind\`/\`schedule\` here`
  }
  return `\`kind\` and \`schedule\` belong to a job now, not a server — remove them (a server is always a supervised service), or run ${migrate} if this entry is a job`
}

/** The longest one run may take: a day. Bounds a hung script, not a slow backup. */
export const JOB_TIMEOUT_MAX_SECONDS = 86_400

const jobScheduleSchema = lazy(() => cronExpressionSchema.or(type('""')))

/** A short-lived command run manually or on a cron schedule; it has no `port`, `health`, `restart` or `persistent`. */
export const jobSchema = lazy(() => type({
  'id': '/^[a-z0-9][a-z0-9_-]*$/',
  'label?': labelOrNullSchema,
  'description?': 'string',
  'enabled': 'boolean = true',
  'command': 'string >= 1',
  'args': type('string[]').default(() => []),
  'cwd': 'string = "."',
  'env': type('Record<string, string>').default(() => ({})),
  'secretEnv': secretEnvNamesSchema.default(() => []),
  /** Empty for manual runs only, otherwise five cron fields in the host's local timezone. */
  'schedule': jobScheduleSchema.default(''),
  /** How long one run may take before the panel ends it, in seconds. */
  'timeoutSeconds': type('1 <= number.integer <= 86400').default(3600),
  /** Run a missed occurrence once when the panel starts (the most recent one only). */
  'catchUp': 'boolean = true',
}).onUndeclaredKey('reject'))

export type JobConfig = typeof jobSchema.infer

/** A workspace's jobs file; `jobs: []` is the normal state of a workspace with no jobs. */
export const jobsFileSchema = lazy(() => type({
  'meta?': type({
    'writtenBy?': 'string',
    'schema?': 'number',
  }),
  'jobs': jobSchema.array(),
}).onUndeclaredKey('reject'))

/** What started a run: its schedule, a person or client, or the boot catch-up of a missed occurrence. */
export const jobTriggerSchema = lazy(() => type('"schedule" | "manual" | "catch-up"'))

export type JobTrigger = typeof jobTriggerSchema.infer

/**
 * How a run ended. `timeout` is the panel ending it at `timeoutSeconds`, `cancelled` a stop,
 * `spawn-error` a command that never started, `interrupted` a run the panel stopped watching because
 * it exited mid-run. `running` only on the run in flight.
 */
export const jobOutcomeSchema = lazy(() => type('"running" | "ok" | "failed" | "timeout" | "cancelled" | "spawn-error" | "interrupted"'))

export type JobOutcome = typeof jobOutcomeSchema.infer

/** One run, as the job's durable run ledger keeps it. */
export const jobRunSchema = lazy(() => type({
  'runId': 'string',
  'trigger': jobTriggerSchema,
  /** The occurrence a scheduled or catch-up run was for, epoch ms. */
  'scheduledFor?': 'number',
  'startedAt': 'number',
  'endedAt': 'number | null',
  'outcome': jobOutcomeSchema,
  'exitCode': 'number | null',
  'signal': 'string | null',
  /** Why a `spawn-error` run never started. */
  'error?': 'string',
}).merge(actionOriginSchema.partial()).onDeepUndeclaredKey('ignore'))

export type JobRun = typeof jobRunSchema.infer

export const jobEntryViewSchema = lazy(() => type({
  'id': 'string',
  'label?': 'string',
  'description?': 'string',
  'enabled': 'boolean',
  'command': 'string',
  'args': 'string[]',
  'schedule': 'string',
  /** The next time this will run, epoch ms — `null` when manual-only, disabled, broken, or the expression cannot occur. */
  'nextRunAt?': 'number | null',
  'running': 'boolean',
  /** The run in flight. */
  'current?': type({ runId: 'string', startedAt: 'number', trigger: jobTriggerSchema }).onUndeclaredKey('ignore'),
  /** The latest finished run. */
  'last?': type({
    'runId': 'string',
    'outcome': jobOutcomeSchema,
    'exitCode': 'number | null',
    'signal': 'string | null',
    'startedAt': 'number',
    'endedAt?': 'number',
    'durationMs?': 'number',
  }).onUndeclaredKey('ignore'),
  /** Why this entry of the jobs file cannot run; the rest of the file still does. */
  'problem?': 'string',
  /** For older clients: the same facts as `last.endedAt` and `last.exitCode`. */
  'lastRunAt?': 'number',
  'lastExitCode?': 'number | null',
  /** The job's JSONL log in the workspace's `jobs/` log directory. */
  'logPath?': 'string',
  /** Declared secret env names; `secretEnvSet` says which have a stored value. Values never travel. */
  'secretEnv?': 'string[]',
  'secretEnvSet?': 'string[]',
  'timeoutSeconds?': 'number',
  'catchUp?': 'boolean',
  'cwd?': 'string',
  'env?': 'Record<string, string>',
}).onDeepUndeclaredKey('ignore'))

export type JobEntryView = typeof jobEntryViewSchema.infer

export const jobsListSchema = lazy(() => type({
  'jobs': jobEntryViewSchema.array(),
  /** Why the jobs file as a whole cannot be read; none of its jobs run until it is fixed. */
  'fileError?': 'string',
}).onDeepUndeclaredKey('ignore'))

export type JobsList = typeof jobsListSchema.infer

/** Creating a job. Omit the schedule for manual runs only. */
export const jobCreateSchema = lazy(() => type({
  'id': '/^[a-z0-9][a-z0-9_-]*$/',
  'label?': labelOrNullSchema,
  'description?': 'string',
  'enabled?': 'boolean',
  'command': 'string >= 1',
  'args?': 'string[]',
  'cwd?': 'string',
  'env?': 'Record<string, string>',
  'secretEnv?': 'string[]',
  'schedule?': jobScheduleSchema,
  'timeoutSeconds?': '1 <= number.integer <= 86400',
  'catchUp?': 'boolean',
}).onUndeclaredKey('reject'))

export type JobCreate = typeof jobCreateSchema.infer

/** Hand-written, never `.partial()`: a derived patch would carry the defaults. `null` clears a label, description or schedule. */
export const jobPatchSchema = lazy(() => type({
  'label?': labelOrNullSchema.or(type('null')),
  'description?': 'string | null',
  'enabled?': 'boolean',
  'command?': 'string >= 1',
  'args?': 'string[]',
  'cwd?': 'string',
  'env?': 'Record<string, string>',
  'secretEnv?': 'string[]',
  'schedule?': jobScheduleSchema.or(type('null')),
  'timeoutSeconds?': '1 <= number.integer <= 86400',
  'catchUp?': 'boolean',
}).onUndeclaredKey('reject'))

export type JobPatch = typeof jobPatchSchema.infer

/** `POST /api/jobs/:id/run`: the run started (`202`), or, waited for, how it ended (`200`). */
export const jobRunStartedSchema = lazy(() => type({
  'runId': 'string',
  /** Present once the run has ended. */
  'run?': jobRunSchema,
}).onDeepUndeclaredKey('ignore'))

export type JobRunStarted = typeof jobRunStartedSchema.infer

export const jobRunsListSchema = lazy(() => type({ runs: jobRunSchema.array() }).onDeepUndeclaredKey('ignore'))

/** One run and the lines it wrote; `truncated` when only the newest of them are here. */
export const jobRunDetailSchema = lazy(() => type({
  'run': jobRunSchema,
  'lines': logLineSchema.array(),
  'truncated?': 'boolean',
}).onDeepUndeclaredKey('ignore'))

export type JobRunDetail = typeof jobRunDetailSchema.infer
