import type { JobEntryView, JobRun, LogLine } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { parseEntryRef, workspaceFlag } from '#src/cli/entry-ref'
import { delay, dim, fail, green, invocation, paint, printJson } from '#src/cli/io'
import { jobAddCommand, jobEditCommand, jobRmCommand } from '#src/cli/job-config'
import { parseSearch } from '#src/cli/log-filter'
import { parseLines } from '#src/cli/logs'
import { liveControl } from '#src/cli/panel-api'
import { plainId, readRef, unknownRefusal } from '#src/cli/server-ref'
import { matchesLog } from '#src/services/log-search'
import { latestFailure } from '#src/shared/job-failure'
import { formatClockIso, formatDateTimeIso, formatDuration } from '#src/shared/ui-format'

/**
 * `home-hosted job` — a workspace's jobs, through the running panel, which owns the processes, the
 * run history and the notifications. Without a panel every subcommand is refused.
 *
 * `job run` waits and exits 1 unless the run succeeded: a job's exit code is its outcome.
 */

const workspaceArg = { type: 'string', alias: 'w', description: 'the workspace that owns it (default: the panel\'s default workspace)' } as const
const idArg = { type: 'positional', required: false, description: 'the job id from the workspace\'s jobs.config.json' } as const
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const

/** The most the panel answers of a job's log at once, and what it answers when nothing is asked for. */
const LOG_MAX_TAIL = 5000
const LOG_DEFAULT_LINES = 500

/** How often `log --follow` asks for new lines. */
const FOLLOW_POLL_MS = 1000

interface Answer { status: number, body: Record<string, unknown> }

/** One `/_hh` request; refuses when no panel answers, and fails with the panel's own sentence on a refusal. */
async function control(path: string, options: { method?: 'GET' | 'POST', payload?: unknown, workspace?: string, query?: Record<string, string>, timeoutMs?: number, why: string, raw?: boolean, about?: { id: string, command: string } }): Promise<Answer> {
  const live = await liveControl(options.method ?? 'GET', path, {
    query: { ...options.query, workspace: options.workspace },
    timeoutMs: options.timeoutMs,
    body: options.payload,
  })
  if (live === null)
    fail(`home-hosted is not running — ${options.why}, so start it with \`${invocation()} up\``)
  const { answer } = live
  const body = (answer.body ?? {}) as Record<string, unknown>
  if (body.code === 'UNKNOWN_JOB' && options.about !== undefined)
    body.message = await unknownRefusal(String(body.message), { ...options.about, kind: 'job' })
  if (answer.status >= 300 && options.raw !== true)
    fail(typeof body.message === 'string' ? body.message : `the panel answered ${answer.status}`)
  return { status: answer.status, body }
}

function readId(raw: unknown, command: string): string {
  const id = typeof raw === 'string' ? raw.trim() : ''
  if (id.length === 0)
    fail(`job ${command} needs a job id — see \`${invocation()} job ls\``)
  return id
}

function readWorkspace(raw: unknown): string | undefined {
  return typeof raw === 'string' ? raw.trim() : undefined
}

const jobPath = (id: string, tail = ''): string => `/_hh/jobs/${encodeURIComponent(id)}${tail}`

const OUTCOME_WORDS: Record<JobRun['outcome'], string> = {
  'running': 'running',
  'ok': 'ok',
  'failed': 'failed',
  'timeout': 'timed out',
  'cancelled': 'stopped',
  'spawn-error': 'did not start',
  'interrupted': 'interrupted',
}

export const jobListCommand = defineCommand({
  meta: { name: 'ls' },
  args: { workspace: workspaceArg, json: jsonArg },
  async run({ args }) {
    const { body } = await control('/_hh/jobs', { workspace: readWorkspace(args.workspace), why: 'jobs live in the panel' })
    const jobs = (body.jobs ?? []) as JobEntryView[]
    if (args.json === true) {
      printJson({ jobs, ...(typeof body.fileError === 'string' ? { fileError: body.fileError } : {}) })
      return
    }
    if (typeof body.fileError === 'string')
      process.stderr.write(`${paint('31', 'the jobs file cannot be read:')} ${body.fileError}\n`)
    if (jobs.length === 0) {
      process.stdout.write(`${dim('no jobs declared — declare one in jobs.config.json, or from the Jobs page')}\n`)
      return
    }
    process.stdout.write(`${dim(`${'ID'.padEnd(20)} ${'SCHEDULE'.padEnd(16)} ${'NEXT'.padEnd(14)} ${'LAST'.padEnd(26)} STATE`)}\n`)
    const now = Date.now()
    for (const job of jobs)
      process.stdout.write(`${jobLine(job, now)}\n`)
  },
})

/** One `ls` row. Exported for its test. */
export function jobLine(job: JobEntryView, now: number): string {
  const state = job.problem !== undefined ? 'broken' : job.running ? 'running' : !job.schedule ? 'manual' : job.enabled ? 'scheduled' : 'disabled'
  const next = job.problem !== undefined || !job.schedule || !job.enabled ? '—' : relativeToNow(job.nextRunAt, now)
  // A run the panel never saw end has no duration; say so rather than rendering NaN.
  const last = job.last === undefined
    ? '—'
    : job.last.durationMs === undefined ? OUTCOME_WORDS[job.last.outcome] : `${OUTCOME_WORDS[job.last.outcome]} in ${formatDuration(job.last.durationMs)}`
  const row = `${job.id.padEnd(20)} ${(job.schedule || '—').padEnd(16)} ${next.padEnd(14)} ${last.padEnd(26)} ${state}`
  return job.problem === undefined ? row : `${row}\n  ${paint('31', job.problem)}`
}

/** `in 3 minutes` … `never`, worded by `Intl.RelativeTimeFormat`. */
function relativeToNow(at: number | null | undefined, now: number): string {
  if (at === null || at === undefined)
    return 'never'
  const minutes = Math.round((at - now) / 60_000)
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (Math.abs(minutes) < 60)
    return format.format(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 48)
    return format.format(hours, 'hour')
  return format.format(Math.round(hours / 24), 'day')
}

/** How a run ended, in one line. Exported for its test. */
export function runLine(run: JobRun): string {
  const took = formatDuration((run.endedAt ?? Date.now()) - run.startedAt)
  switch (run.outcome) {
    case 'ok':
      return `finished in ${took}`
    case 'running':
      return `still running after ${took}`
    case 'timeout':
      return `timed out after ${took}`
    case 'cancelled':
      return `stopped after ${took}`
    case 'interrupted':
      return `interrupted after ${took} — the panel stopped`
    case 'spawn-error':
      return `could not start: ${run.error ?? 'unknown error'}`
    default:
      return `failed after ${took} — ${run.signal === null ? `exit code ${run.exitCode ?? 'unknown'}` : `killed by ${run.signal}`}`
  }
}

export const jobRunCommand = defineCommand({
  meta: { name: 'run' },
  args: {
    id: idArg,
    workspace: workspaceArg,
    detach: { type: 'boolean', description: 'start it and return at once' },
    json: jsonArg,
  },
  async run({ args }) {
    const id = plainId(readId(args.id, 'run'), 'job run')
    const json = args.json === true
    const detach = args.detach === true
    const workspace = readWorkspace(args.workspace)
    const { status, body } = await control(jobPath(id, '/run'), {
      method: 'POST',
      workspace,
      ...(detach ? { query: { detach: 'true' } } : {}),
      // The transport's bound, not the run's: the panel ends a run at its own timeout (a day at most).
      timeoutMs: detach ? 15_000 : 25 * 60 * 60_000,
      why: 'a job is run by the panel',
      raw: json,
      about: { id, command: 'job run' },
    })
    if (status >= 300) {
      // `--json` still prints one document for a refusal, and exits 1.
      printJson({ job: id, ok: false, code: body.code, error: body.message ?? `the panel answered ${status}` })
      process.exitCode = 1
      return
    }
    const runId = String(body.runId)
    const run = body.run as JobRun | undefined
    if (run === undefined) {
      if (json)
        printJson({ job: id, runId })
      else
        process.stdout.write(`${green('started')} ${id} — run ${runId}\n${dim(`follow it with \`${invocation()} job log ${id} --run ${runId}${workspaceFlag(workspace)} --follow\``)}\n`)
      return
    }
    const ok = run.outcome === 'ok'
    if (json) {
      printJson({ job: id, ok, ...run })
    }
    else {
      process.stdout.write(`${ok ? green('ran') : paint('31', 'ran')} ${id} — ${runLine(run)}\n`)
      process.stdout.write(`${dim(`its output: \`${invocation()} job log ${id} --run ${runId}${workspaceFlag(workspace)}\``)}\n`)
    }
    if (!ok)
      process.exitCode = 1
  },
})

export const jobStopCommand = defineCommand({
  meta: { name: 'stop' },
  args: { id: idArg, workspace: workspaceArg, json: jsonArg },
  async run({ args }) {
    const id = plainId(readId(args.id, 'stop'), 'job stop')
    const { body } = await control(jobPath(id, '/stop'), { method: 'POST', workspace: readWorkspace(args.workspace), timeoutMs: 30_000, why: 'a job is run by the panel', about: { id, command: 'job stop' } })
    const stopped = body.stopped === true
    if (args.json === true)
      printJson({ job: id, stopped })
    else
      process.stdout.write(stopped ? `${green('stopped')} ${id}\n` : `${dim(`${id} was not running`)}\n`)
  },
})

function toggleCommand(enabled: boolean) {
  const name = enabled ? 'enable' : 'disable'
  return defineCommand({
    meta: { name },
    args: { id: idArg, workspace: workspaceArg, json: jsonArg },
    async run({ args }) {
      const id = plainId(readId(args.id, name), `job ${name}`)
      const { body } = await control(jobPath(id, '/enabled'), { method: 'POST', payload: { enabled }, workspace: readWorkspace(args.workspace), why: 'jobs live in the panel', about: { id, command: `job ${name}` } })
      const job = body.job as JobEntryView
      if (args.json === true) {
        printJson({ job })
        return
      }
      const next = enabled && typeof job.nextRunAt === 'number' ? ` — next run ${formatDateTimeIso(job.nextRunAt)}` : ''
      process.stdout.write(`${green(enabled ? 'enabled' : 'disabled')} ${id}${next}\n`)
    },
  })
}

const runArg = { type: 'string', description: 'only this run (an id from job run or job runs)' } as const

function selectedRun(value?: string): string | undefined {
  if (value !== undefined && !value.trim())
    fail('give a run id after --run')
  return value?.trim()
}

export const jobRunsCommand = defineCommand({
  meta: { name: 'runs' },
  args: { id: idArg, workspace: workspaceArg, run: runArg, json: jsonArg },
  async run({ args }) {
    const { id, workspace } = readRef(readId(args.id, 'runs'), readWorkspace(args.workspace))
    const runId = selectedRun(args.run)
    const { body } = await control(jobPath(id, '/runs'), { workspace, why: 'a job\'s runs are kept by the panel', about: { id, command: 'job runs' } })
    const history = (body.runs ?? []) as JobRun[]
    const runs = runId === undefined ? history : history.filter(run => run.runId === runId)
    if (runId !== undefined && runs.length === 0) {
      if (args.json !== true)
        fail(`no retained run "${runId}" for job "${id}"`)
      printJson({ job: id, runId, code: 'UNKNOWN_JOB_RUN', runs })
      process.exitCode = 1
      return
    }
    if (args.json === true) {
      printJson({ job: id, runs })
      return
    }
    if (runs.length === 0) {
      process.stdout.write(`${dim(`${id} has not run yet`)}\n`)
      return
    }
    process.stdout.write(`${dim(`${'RUN'.padEnd(14)} ${'STARTED'.padEnd(20)} ${'TRIGGER'.padEnd(9)} OUTCOME`)}\n`)
    for (const run of runs)
      process.stdout.write(`${run.runId.padEnd(14)} ${formatDateTimeIso(run.startedAt).padEnd(20)} ${run.trigger.padEnd(9)} ${runLine(run)}\n`)
  },
})

export const jobLogCommand = defineCommand({
  meta: { name: 'log' },
  args: {
    id: idArg,
    workspace: workspaceArg,
    lines: { type: 'string', description: `how many lines to show: 1 to ${LOG_MAX_TAIL} (default ${LOG_DEFAULT_LINES})` },
    search: { type: 'string', description: 'only lines containing this text, upper or lower case' },
    run: { ...runArg, description: 'a run id or last-failed for the latest retained failure' },
    follow: { type: 'boolean', alias: 'f', description: 'keep printing new lines until interrupted' },
    json: jsonArg,
  },
  async run({ args }) {
    const ref = parseEntryRef(readId(args.id, 'log'), readWorkspace(args.workspace))
    if ('error' in ref)
      fail(ref.error)
    const { id, workspace } = ref
    const filter = parseSearch(args.search)
    if ('error' in filter)
      fail(filter.error)
    const count = args.lines === undefined ? { lines: LOG_DEFAULT_LINES } : parseLines(args.lines)
    if ('error' in count || count.lines < 1 || count.lines > LOG_MAX_TAIL)
      fail(`--lines takes a whole number from 1 to ${LOG_MAX_TAIL}, the most the panel reads of a job's log — got "${args.lines}"`)
    let run = selectedRun(args.run)
    let failure: JobRun | undefined
    if (run === 'last-failed') {
      const { body } = await control(jobPath(id, '/runs'), { workspace, why: 'a job\'s runs are kept by the panel', about: { id, command: 'job log' } })
      const history = (body.runs ?? []) as JobRun[]
      failure = latestFailure(history)
      if (!failure?.runId?.trim()) {
        if (args.json !== true)
          fail(`no retained failed run for job "${id}"`)
        printJson({ job: id, code: 'NO_RETAINED_FAILURE', lines: [] })
        process.exitCode = 1
        return
      }
      run = failure.runId
    }
    const json = args.json === true
    const follow = args.follow === true
    const searching = filter.search !== undefined
    const read = async (after?: string) => {
      const query: Record<string, string> = {}
      // Searched here, not by the panel: `--follow` needs the cursor of the last line, matching or not.
      // Fewer than the default is cut here too: a cursor counts from the start of the panel's window.
      const tail = searching ? LOG_MAX_TAIL : count.lines
      if (after === undefined && tail > LOG_DEFAULT_LINES)
        query.tail = String(tail)
      if (run !== undefined)
        query.run = run
      if (after !== undefined)
        query.after = after
      const { body } = await control(jobPath(id, '/log'), { workspace, query, why: 'a job\'s log is written by the panel' })
      return { enabled: body.enabled, lines: (body.lines ?? []) as LogLine[] }
    }
    const matching = (lines: LogLine[]): LogLine[] => searching ? lines.filter(line => matchesLog(line, filter)) : lines
    const print = (lines: LogLine[]): void => {
      for (const line of lines) {
        // A stream has no document: one `{ job, line }` object per line, like `logs --follow --json`.
        if (json && follow)
          process.stdout.write(`${JSON.stringify({ job: id, line })}\n`)
        else if (!json)
          process.stdout.write(`${dim(formatClockIso(line.ts))} ${line.stream === 'stderr' ? paint('31', line.stream) : line.stream.padEnd(6)} ${line.text}\n`)
      }
    }

    const { lines: opening, enabled } = await read()
    const matched = matching(opening)
    const lines = matched.slice(-count.lines)
    if (json && !follow) {
      printJson({
        job: id,
        enabled,
        ...(run === undefined ? {} : { run }),
        ...(failure && { outcome: failure.outcome, exitCode: failure.exitCode, signal: failure.signal, error: failure.error }),
        lines,
        ...(searching ? { matched: matched.length } : {}),
      })
      return
    }
    if (lines.length === 0 && !follow) {
      const empty = enabled === false ? 'job log persistence is off' : run === undefined ? 'no retained output' : `no retained output for run ${run}`
      process.stdout.write(`${dim(opening.length > 0 ? 'no line matches' : empty)}\n`)
    }
    print(lines)
    if (!follow)
      return
    // The panel's cursor names one line exactly, so a page after it neither repeats nor skips one.
    let cursor = opening.at(-1)?.cursor
    for (;;) {
      await delay(FOLLOW_POLL_MS)
      const { lines: fresh } = await read(cursor)
      print(matching(fresh))
      cursor = fresh.at(-1)?.cursor ?? cursor
    }
  },
})

const SUBCOMMANDS = {
  ls: jobListCommand,
  add: jobAddCommand,
  edit: jobEditCommand,
  rm: jobRmCommand,
  run: jobRunCommand,
  stop: jobStopCommand,
  enable: toggleCommand(true),
  disable: toggleCommand(false),
  runs: jobRunsCommand,
  log: jobLogCommand,
}

export const jobCommand = defineCommand({
  meta: { name: 'job' },
  // Declared so `job` alone answers with this command's usage instead of citty's `No command specified.`
  args: { command: { type: 'positional', required: false } },
  subCommands: SUBCOMMANDS,
  run({ args }) {
    const command = String(args.command ?? '')
    if (!(command in SUBCOMMANDS))
      fail(`use \`${invocation()} job ${Object.keys(SUBCOMMANDS).join('|')} <id>\``)
  },
})
