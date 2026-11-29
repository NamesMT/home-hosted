import type { JobRow } from '@shared/api-client'
import type { JobCreate, JobOutcome, JobPatch } from '@shared/contracts'
import type { CronSummary } from '@shared/cron'
import type { Tone } from '@/lib/status'
import { cronClock, cronSummary, nextCronRuns, parseCron } from '@shared/cron'
import { t } from '@/i18n'
import { formatDuration, formatWeekdayShort } from '@/lib/format'

/** The Jobs page's form logic, kept out of the template so it can be tested on its own. */

export const DEFAULT_TIMEOUT_SECONDS = 3600

export interface JobForm {
  id: string
  label: string
  description: string
  command: string
  /** One argument per line, no shell parsing. */
  args: string
  schedule: string
  cwd: string
  timeoutSeconds: number | null
  enabled: boolean
  catchUp: boolean
  /** The declared secret **names**, one per line. A value never enters this model. */
  secretEnv: string
}

export function blankForm(): JobForm {
  return { id: '', label: '', description: '', command: '', args: '', schedule: '', cwd: '', timeoutSeconds: DEFAULT_TIMEOUT_SECONDS, enabled: true, catchUp: true, secretEnv: '' }
}

/** Everything the stored entry carries, so a save cannot reset a field the person never touched. */
export function formOf(job: JobRow): JobForm {
  return {
    id: job.id,
    label: job.label ?? '',
    description: job.description ?? '',
    command: job.command,
    args: job.args.join('\n'),
    schedule: job.schedule,
    cwd: job.cwd ?? '',
    timeoutSeconds: job.timeoutSeconds ?? DEFAULT_TIMEOUT_SECONDS,
    enabled: job.enabled,
    catchUp: job.catchUp ?? true,
    secretEnv: (job.secretEnv ?? []).join('\n'),
  }
}

export function linesOf(text: string): string[] {
  return text.split('\n').map(line => line.trim()).filter(line => line.length > 0)
}

function textOrNull(text: string): string | null {
  const trimmed = text.trim()
  return trimmed.length === 0 ? null : trimmed
}

function timeoutOf(form: JobForm): number {
  const seconds = form.timeoutSeconds
  return seconds === null || !Number.isInteger(seconds) || seconds < 1 ? DEFAULT_TIMEOUT_SECONDS : seconds
}

export function createBody(form: JobForm): JobCreate {
  const label = textOrNull(form.label)
  const description = textOrNull(form.description)
  return {
    id: form.id.trim(),
    command: form.command.trim(),
    args: linesOf(form.args),
    schedule: form.schedule.trim(),
    cwd: form.cwd.trim().length === 0 ? '.' : form.cwd.trim(),
    timeoutSeconds: timeoutOf(form),
    enabled: form.enabled,
    catchUp: form.catchUp,
    secretEnv: [...new Set(linesOf(form.secretEnv))],
    ...(label === null ? {} : { label }),
    ...(description === null ? {} : { description }),
  }
}

/** The id is not in the patch: it names the job's log, run history and secrets. */
export function patchBody(form: JobForm): JobPatch {
  const { id: _id, ...body } = createBody(form)
  return { ...body, label: textOrNull(form.label), description: textOrNull(form.description) }
}

export const SCHEDULE_PRESETS = [
  { key: 'hourly', expression: '0 * * * *' },
  { key: 'daily', expression: '0 3 * * *' },
  { key: 'weekly', expression: '0 3 * * 1' },
  { key: 'monthly', expression: '0 3 1 * *' },
] as const

/** A schedule in words, or `null` when it is too irregular to say better than the expression. */
export function summaryText(summary: CronSummary): string | null {
  switch (summary.kind) {
    case 'everyMinutes':
      return summary.minutes === 1 ? t('jobs.summary.everyMinute') : t('jobs.summary.every', { duration: formatDuration(summary.minutes * 60_000) })
    case 'hourly':
      return t('jobs.summary.hourly', { minute: String(summary.minute).padStart(2, '0') })
    case 'daily':
      return t('jobs.summary.daily', { time: cronClock(summary.hour, summary.minute) })
    case 'weekly':
      return t('jobs.summary.weekly', { days: [...new Set(summary.days.map(day => day % 7))].map(formatWeekdayShort).join(', '), time: cronClock(summary.hour, summary.minute) })
    case 'monthly':
      return t('jobs.summary.monthly', { day: summary.day, time: cronClock(summary.hour, summary.minute) })
    default:
      return null
  }
}

export interface SchedulePreview {
  problem: string | null
  summary: string | null
  next: number[]
}

/** What the schedule box says under itself while it is typed: the parse error, or the words and next runs. */
export function schedulePreview(expression: string, now: number): SchedulePreview {
  const trimmed = expression.trim()
  if (trimmed.length === 0)
    return { problem: null, summary: null, next: [] }
  const parsed = parseCron(trimmed)
  if (!parsed.ok)
    return { problem: parsed.problem, summary: null, next: [] }
  return { problem: null, summary: summaryText(cronSummary(parsed.spec)), next: nextCronRuns(parsed.spec, new Date(now), 3) }
}

/** The schedule column's words for a stored expression. */
export function scheduleWords(expression: string): string | null {
  const parsed = parseCron(expression)
  return parsed.ok ? summaryText(cronSummary(parsed.spec)) : null
}

/** How a run ended, as a badge: anything but `ok` and a stop is a failure a person must see. */
export function outcomeTone(outcome: JobOutcome): Tone {
  switch (outcome) {
    case 'ok':
      return 'ok'
    case 'cancelled':
    case 'interrupted':
      return 'warn'
    case 'running':
      return 'info'
    default:
      return 'danger'
  }
}

export function outcomeText(outcome: JobOutcome): string {
  return t(`jobs.outcome.${outcome}`)
}
