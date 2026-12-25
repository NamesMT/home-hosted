import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'
import { stopSchema } from './common'
import { logsSchema } from './settings'

/** What the panel keeps beside a running entry. */

/** What the panel hands a persistent entry's nanny, written 0600 and unlinked on read; everything is pre-resolved. */
export const nannySpecSchema = lazy(() => type({
  serverId: 'string',
  command: 'string',
  args: 'string[]',
  cwd: 'string',
  env: 'Record<string, string>',
  /** Directory of the JSONL the nanny writes; `<dir>/<id>.log`, exactly as the panel names it. */
  logDir: 'string',
  logs: logsSchema,
  stop: stopSchema,
  // These files cross panel versions, so an unknown key is ignored at every level.
}).onDeepUndeclaredKey('ignore'))

export type NannySpec = typeof nannySpecSchema.infer

const nannyExitSchema = lazy(() => type({
  code: 'number | null',
  signal: 'string | null',
  at: 'number',
  runtimeMs: 'number',
}).onDeepUndeclaredKey('ignore'))

export type NannyExit = typeof nannyExitSchema.infer

/** The public half of one launch's identity. Only the nanny holds the private key. */
const nannyProofSchema = lazy(() => type({
  version: '1',
  port: '1 <= number.integer <= 65535',
  key: 'string == 60',
}))

/** Older writers refresh heartbeatAt. A proof-capable nanny writes only at lifecycle transitions. */
export const nannyStateSchema = lazy(() => type({
  'serverId': 'string',
  'nannyPid': 'number',
  'childPid': 'number | null',
  'startedAt': 'number',
  'logFile': 'string',
  'heartbeatAt': 'number',
  'proof?': nannyProofSchema,
  'lastExit?': nannyExitSchema,
}).onDeepUndeclaredKey('ignore'))

export type NannyState = typeof nannyStateSchema.infer

/** Supervision state that must outlast a panel restart (retry budgets, `runOnce`). */
export const entryStateSchema = lazy(() => type({
  /** Attempts spent on the current crash sequence; reset once the process stays up. */
  'restarts': 'number.integer >= 0',
  /** Force restarts spent on the current unhealthy sequence, separate from crash `restarts`. */
  'healthRestarts?': 'number.integer >= 0',
  'bootstrapDone': 'boolean',
  /** A restored dump still to load once the entry is up (the load hook needs a running server). */
  'pendingLoad?': 'string | null',
  /** The last child spawned for a non-persistent entry, so a later boot recognizes its own survivor. */
  'lastPid?': 'number | null',
  'lastStartedAt?': 'number | null',
}))

export type EntryState = typeof entryStateSchema.infer
