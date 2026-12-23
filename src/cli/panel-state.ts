/**
 * The whole panel in one read (`GET /api/state`, forwarded by `/_hh/api`), for the commands that show
 * more than one workspace. Typed loosely and checked by hand: an older panel may answer, and the
 * schemas cost a short command more than all its other work.
 */
import type { ControlAnswer } from '#src/helpers/daemon'
import type { Runtime } from '#src/helpers/runtime-record'
import type { HealthState, HistoryEvent, JobEntryView, ServerOrphan, ServerStatus } from '#src/shared/contracts'
import { needsAttention } from '#src/shared/server-attention'
import { isRecord } from '#src/shared/shape'

/** The fields of a server's view these commands read. */
export interface StateServer {
  id: string
  status?: string
  health?: string
  stoppedByPanel?: boolean
  lastError?: string | null
  unhealthySince?: number | null
  url?: string | null
  pid?: number | null
  restartRequired?: boolean
  history?: { events?: HistoryEvent[] }
  config?: { port?: number | null, command?: string, args?: string[], autostart?: boolean, persistent?: boolean, enabled?: boolean }
}

export interface StateWorkspace {
  id: string
  configError?: string | null
  jobsError?: string
  orphans?: ServerOrphan[]
  servers: StateServer[]
  jobs?: JobEntryView[]
}

export const STATE_PATH = '/_hh/api/state'

/** Every workspace with its live servers and jobs, or `null` when this panel cannot say (an older one, no answer). */
export async function readPanelState(runtime: Runtime, timeoutMs = 5000): Promise<StateWorkspace[] | null> {
  const { requestControl } = await import('#src/helpers/daemon')
  return stateFrom(await requestControl(runtime, STATE_PATH, timeoutMs, 'GET'))
}

/** The workspaces of an answer to `STATE_PATH`, or `null` when it is not one. */
export function stateFrom(answer: ControlAnswer | null): StateWorkspace[] | null {
  if (answer?.status !== 200 || !isRecord(answer.body) || !Array.isArray(answer.body.workspaces))
    return null
  return (answer.body.workspaces as unknown[])
    .filter((entry): entry is Record<string, unknown> & StateWorkspace => isRecord(entry) && typeof entry.id === 'string')
    .map(entry => ({ ...entry, servers: Array.isArray(entry.servers) ? entry.servers : [] }))
}

const MAX_REASON = 200

/** Text that ends up in a table cell or a JSON summary: one line, no escape codes, at most 200 characters. */
export function oneLine(text: string): string {
  // eslint-disable-next-line no-control-regex
  const flat = text.replace(/\u001B\[[0-9;]*[A-Z]/gi, '').replace(/[\s\u0000-\u001F\u007F]+/g, ' ').trim()
  return flat.length <= MAX_REASON ? flat : `${flat.slice(0, MAX_REASON - 1)}…`
}

export function serverNeedsAttention(server: Pick<StateServer, 'status' | 'health' | 'stoppedByPanel'>): boolean {
  return needsAttention({
    status: server.status as ServerStatus,
    ...(server.health === undefined ? {} : { health: server.health as HealthState }),
    ...(server.stoppedByPanel === undefined ? {} : { stoppedByPanel: server.stoppedByPanel }),
  })
}

export function isUnhealthy(server: Pick<StateServer, 'status' | 'health'>): boolean {
  return server.status === 'running' && server.health === 'unhealthy'
}

/** Why the entry is in the state it is in. A failing health check sets no `lastError`; its event says what failed. */
export function reasonOf(server: StateServer): string | null {
  if (typeof server.lastError === 'string' && server.lastError.length > 0)
    return oneLine(server.lastError)
  if (!isUnhealthy(server))
    return null
  const failed = server.history?.events?.findLast(event => event.type === 'unhealthy')?.detail
  return failed === undefined || failed.length === 0 ? null : oneLine(failed)
}

export interface PanelProblem {
  kind: 'config' | 'jobs-file' | 'orphan' | 'job-broken' | 'job-failed'
  workspaceId: string
  id?: string
  message: string
}

/** What is wrong besides the servers themselves. */
export function panelProblems(workspaces: readonly StateWorkspace[]): PanelProblem[] {
  return workspaces.flatMap((workspace) => {
    const workspaceId = workspace.id
    const found: PanelProblem[] = []
    if (typeof workspace.configError === 'string' && workspace.configError.length > 0)
      found.push({ kind: 'config', workspaceId, message: oneLine(workspace.configError) })
    if (typeof workspace.jobsError === 'string' && workspace.jobsError.length > 0)
      found.push({ kind: 'jobs-file', workspaceId, message: oneLine(workspace.jobsError) })
    for (const orphan of workspace.orphans ?? [])
      found.push({ kind: 'orphan', workspaceId, id: orphan.serverId, message: `pid ${orphan.pid} still runs, but no entry declares it any more` })
    for (const job of workspace.jobs ?? []) {
      if (job.problem !== undefined)
        found.push({ kind: 'job-broken', workspaceId, id: job.id, message: oneLine(job.problem) })
      const failed = failedRun(job)
      if (failed !== null)
        found.push({ kind: 'job-failed', workspaceId, id: job.id, message: failed })
    }
    return found
  })
}

/** The outcomes the panel notifies about; a stop somebody asked for is not a failure. */
function failedRun(job: JobEntryView): string | null {
  switch (job.last?.outcome) {
    case 'failed':
      return `the last run failed with ${job.last.signal === null ? `exit code ${job.last.exitCode ?? 'unknown'}` : `signal ${job.last.signal}`}`
    case 'timeout':
      return 'the last run timed out'
    case 'spawn-error':
      return 'the last run could not start'
    default:
      return null
  }
}
