import type { JobRunResultBody } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { dim, fail, green, invocation, paint } from '#src/cli/io'
import { formatClockIso } from '#src/shared/ui-format'

/**
 * `home-hosted job` — list a workspace's jobs, run one, read its log.
 *
 * `job run` waits and exits 1 on failure: a job's exit code is its outcome. It runs only through the
 * panel, which owns the process, history and notification; without one it is refused.
 */

const workspaceArg = { type: 'string', alias: 'w', description: 'the workspace that owns it (default: the panel\'s default workspace)' } as const

export const jobListCommand = defineCommand({
  meta: { name: 'ls' },
  args: {
    workspace: workspaceArg,
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  async run({ args }) {
    const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : undefined
    // Through `/_hh`, like every other CLI read.
    const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
    const runtime = readRuntime()
    if (runtime === null || !await runtimeIsAlive(runtime))
      fail(`home-hosted is not running — jobs live in the panel, so start it with \`${invocation()} up\``)

    const where = workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`
    const answer = await requestControl(runtime, `/_hh/jobs${where}`, 15_000, 'GET')
    if (answer === null)
      fail(`the control panel is not answering on ${runtime.probeUrl}`)
    if (answer.status !== 200) {
      const body = (answer.body ?? {}) as { message?: string }
      fail(body.message ?? `the panel answered ${answer.status}`)
    }

    const { jobs } = (answer.body ?? { jobs: [] }) as { jobs: Array<{ id: string, schedule: string, running: boolean, enabled: boolean, nextRunAt?: number | null }> }
    if (args.json === true) {
      process.stdout.write(`${JSON.stringify({ jobs })}\n`)
      return
    }
    if (jobs.length === 0) {
      process.stdout.write(`${dim(`no jobs declared — declare one in jobs.config.json, or from the Jobs page`)}\n`)
      return
    }
    process.stdout.write(`${dim(`${'ID'.padEnd(20)} ${'SCHEDULE'.padEnd(16)} ${'NEXT'.padEnd(18)} STATE`)}
`)
    for (const job of jobs) {
      const state = job.running ? 'running' : job.enabled ? 'scheduled' : 'disabled'
      // `null` nextRunAt (can never come due) prints as `never`.
      const next = job.enabled ? relativeToNow(job.nextRunAt) : '—'
      process.stdout.write(`${job.id.padEnd(20)} ${job.schedule.padEnd(16)} ${next.padEnd(18)} ${state}\n`)
    }
  },
})

/** `in 3 minutes` … `never`, worded by `Intl.RelativeTimeFormat`. */
function relativeToNow(at: number | null | undefined): string {
  if (at === null || at === undefined)
    return 'never'
  const minutes = Math.round((at - Date.now()) / 60_000)
  const format = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
  if (Math.abs(minutes) < 60)
    return format.format(minutes, 'minute')
  const hours = Math.round(minutes / 60)
  if (Math.abs(hours) < 48)
    return format.format(hours, 'hour')
  return format.format(Math.round(hours / 24), 'day')
}

export const jobRunCommand = defineCommand({
  meta: { name: 'run' },
  args: {
    id: { type: 'positional', required: false, description: 'the job id from the workspace\'s jobs.config.json' },
    workspace: workspaceArg,
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  async run({ args }) {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    if (id.length === 0)
      fail(`job run needs a job id — see \`${invocation()} job ls\``)
    const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : undefined
    const json = args.json === true
    const where = workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`

    const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
    const runtime = readRuntime()
    if (runtime === null || !await runtimeIsAlive(runtime))
      fail(`home-hosted is not running — a job is run by the panel, so start it with \`${invocation()} up\``)

    // The transport's timeout, not the run's: the panel ends a hung run on its own.
    const answer = await requestControl(runtime, `/_hh/jobs/${encodeURIComponent(id)}/run${where}`, 24 * 60 * 60_000, 'POST')
    if (answer === null)
      fail(`the control panel is not answering on ${runtime.probeUrl}`)

    const body = (answer.body ?? {}) as Partial<JobRunResultBody> & { message?: string, code?: string }

    if (answer.status !== 200) {
      const reason = body.message ?? `the panel answered ${answer.status}`
      if (json) {
        process.stdout.write(`${JSON.stringify({ job: id, ok: false, code: body.code, exitCode: body.exitCode ?? null, durationMs: body.durationMs ?? null, cancelled: body.cancelled ?? false, error: reason })}\n`)
        process.exitCode = 1
        return
      }
      fail(reason)
    }

    if (json) {
      process.stdout.write(`${JSON.stringify({ job: id, ok: body.exitCode === 0 && body.cancelled !== true, exitCode: body.exitCode ?? null, signal: body.signal ?? null, durationMs: body.durationMs ?? 0, cancelled: body.cancelled === true })}\n`)
      // A job's exit code is its outcome.
      if (body.exitCode !== 0 || body.cancelled === true)
        process.exitCode = 1
      return
    }
    process.stdout.write(`${green('ran')} ${id} — ${jobRunLine(body)}\n`)
    // A run's output is in the job's own log; the panel log keeps only the summary.
    process.stdout.write(`${dim(`its output is in the job's own log — \`${invocation()} job log ${id}\``)}\n`)
    if (body.exitCode !== 0 || body.cancelled === true)
      process.exitCode = 1
  },
})

export function jobRunLine(outcome: { exitCode?: number | null, signal?: string | null, durationMs?: number, cancelled?: boolean }): string {
  const took = `${Math.max(1, Math.round((outcome.durationMs ?? 0) / 1000))}s`
  if (outcome.cancelled === true)
    return `stopped after ${took}`
  if (outcome.signal !== null && outcome.signal !== undefined)
    return `killed by ${outcome.signal} after ${took}`
  return `exit code ${outcome.exitCode ?? '?'} after ${took}`
}

export const jobLogCommand = defineCommand({
  meta: { name: 'log' },
  args: {
    id: { type: 'positional', required: false, description: 'the job id from the workspace\'s jobs.config.json' },
    workspace: workspaceArg,
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  async run({ args }) {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    if (id.length === 0)
      fail(`job log needs a job id — see \`${invocation()} job ls\``)
    const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : undefined

    const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
    const runtime = readRuntime()
    if (runtime === null || !await runtimeIsAlive(runtime))
      fail(`home-hosted is not running — a job's log is written by the panel, so start it with \`${invocation()} up\``)

    const where = workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`
    const answer = await requestControl(runtime, `/_hh/jobs/${encodeURIComponent(id)}/log${where}`, 15_000, 'GET')
    if (answer === null)
      fail(`the control panel is not answering on ${runtime.probeUrl}`)
    if (answer.status !== 200) {
      const body = (answer.body ?? {}) as { message?: string }
      fail(body.message ?? `the panel answered ${answer.status}`)
    }

    const body = (answer.body ?? { lines: [] }) as { enabled?: boolean, lines: Array<{ ts: number, stream: string, text: string }> }
    // One document or nothing: an empty log is `{ lines: [] }`.
    if (args.json === true) {
      process.stdout.write(`${JSON.stringify({ job: id, lines: body.lines ?? [] })}\n`)
      return
    }
    if (body.enabled === false) {
      process.stdout.write(`${dim('the panel keeps no job logs — enable "persist" in the workspace log settings')}\n`)
      return
    }
    const lines = body.lines ?? []
    if (lines.length === 0) {
      process.stdout.write(`${dim(`no output yet — this job has not run since it was declared`)}`)
      process.stdout.write('\n')
      return
    }
    for (const line of lines) {
      const stamp = formatClockIso(line.ts)
      process.stdout.write(`${dim(stamp)} ${line.stream === 'stderr' ? paint('31', line.stream) : line.stream.padEnd(6)} ${line.text}\n`)
    }
  },
})

export const jobCommand = defineCommand({
  meta: { name: 'job' },
  // Declared so `job` alone answers with this command's usage instead of citty's `No command specified.`
  args: { command: { type: 'positional', required: false } },
  subCommands: { ls: jobListCommand, run: jobRunCommand, log: jobLogCommand },
  run({ args }) {
    const command = String(args.command ?? '')
    if (command !== 'ls' && command !== 'run' && command !== 'log')
      fail(`use \`${invocation()} job ls|run|log <id>\``)
  },
})
