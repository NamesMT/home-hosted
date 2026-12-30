import type { HistoryStore } from '#src/services/history'
import type { Entry } from '#src/services/supervisor/entry'
import type { ServerView } from '#src/shared/contracts'
import { bindHost, displayHost } from '#src/helpers/bind'
import { leaveRunningOnPanelStop } from '#src/services/supervisor/entry'
import { pendingRestartFields } from '#src/services/supervisor/restart-required'
import { crashExcerpt } from '#src/shared/crash-cause'

/** Uptime/crash counters are reported over this window. */
const HISTORY_WINDOW_MS = 24 * 60 * 60 * 1000
const HISTORY_CACHE_MS = 5000
/** Enough for an exception message; a minified stack line is not worth a frame's bytes. */
const STDERR_LINE_CHARS = 500

/**
 * What the failed run last wrote to stderr: "gave up after 3 retries (code 1)" names no cause, and
 * the lines before it usually do. Only for a run that failed, and only lines that run wrote — with
 * stack frames and the runtime banner dropped, since a Node stack alone outlasts a short window.
 */
function lastStderr(entry: Entry): string[] {
  if ((entry.status !== 'crashed' && entry.status !== 'backoff') || entry.lastError === null || entry.startedAt === null)
    return []
  const since = entry.startedAt
  const lines = entry.logs.recentStderr.filter(line => line.ts >= since).map(line => line.text.slice(0, STDERR_LINE_CHARS))
  return crashExcerpt(lines, 5)
}

/** Rebuilt when history changes or every few seconds: the view runs per frame and the window math is O(events). */
function summarizeHistory(entry: Entry, history: HistoryStore): ServerView['history'] {
  const now = Date.now()
  const revision = history.revision
  const cached = entry.historyCache
  if (cached !== null && cached.revision === revision && now - cached.at < HISTORY_CACHE_MS)
    return cached.summary

  // Any live run, not only a spawned child: a reattached or adopted process has no child handle.
  const live = entry.child !== null || (entry.adopted && entry.pid !== null)
  const runningSince = live && entry.startedAt !== null ? entry.startedAt : null
  const summary = history.summarize(entry.config.id, HISTORY_WINDOW_MS, now, runningSince)
  entry.historyCache = { revision, at: now, summary }
  return summary
}

export function buildView(
  entry: Entry,
  workspaceId: string,
  history: HistoryStore,
  /** Which of `config.secretEnv` have a value stored. Names only — the values never leave the store. */
  secretEnvSet: readonly string[] = [],
  { hasDeployHook = false, snoozedUntil, recoveryPaused }: { hasDeployHook?: boolean, snoozedUntil?: number, recoveryPaused?: boolean } = {},
): ServerView {
  const config = entry.config
  const restartFields = pendingRestartFields(config, entry.startedFrom)
  const host = displayHost(config.bind)
  const stderr = lastStderr(entry)
  return {
    id: config.id,
    workspaceId,
    config,
    bindHost: bindHost(config.bind),
    url: config.port === undefined || config.port === null ? null : `http://${host}:${config.port}`,
    status: entry.status,
    health: entry.health,
    portState: entry.portState,
    pid: entry.pid,
    // Omitted when false: an optional ArkType property rejects an explicit undefined.
    ...(entry.adopted ? { adopted: true } : {}),
    ...(entry.stoppedByPanel ? { stoppedByPanel: true } : {}),
    startedAt: entry.startedAt,
    exitCode: entry.exitCode,
    exitSignal: entry.exitSignal,
    restarts: entry.restarts,
    maxRetries: config.restart.maxRetries,
    lastError: entry.lastError,
    ...(stderr.length === 0 ? {} : { lastStderr: stderr }),
    nextRetryAt: entry.nextRetryAt,
    unhealthySince: entry.unhealthySince,
    bufferedLines: entry.logs.size,
    history: summarizeHistory(entry, history),
    responseMs: entry.responseMs,
    resources: entry.resources,
    ...(entry.pid === null ? {} : { panelStopAction: leaveRunningOnPanelStop(entry) ? 'leave-running' as const : 'stop' as const }),
    ...(restartFields.length > 0 ? { restartRequired: true, restartFields } : {}),
    ...(config.deploy === undefined || config.deploy === null
      ? {}
      : {
          deploy: {
            running: entry.deploying,
            ...(entry.deployLastAt === null ? {} : { lastAt: entry.deployLastAt }),
            ...(entry.deployLastOutcome === null ? {} : { lastOutcome: entry.deployLastOutcome }),
            ...(entry.deployLastError === null ? {} : { lastError: entry.deployLastError }),
            ...(hasDeployHook ? { hook: true } : {}),
          },
        }),
    ...(secretEnvSet.length === 0 ? {} : { secretEnvSet: [...secretEnvSet] }),
    ...(recoveryPaused ? { recoveryPaused: true } : {}),
    ...(snoozedUntil === undefined ? {} : { snoozedUntil }),
  }
}
