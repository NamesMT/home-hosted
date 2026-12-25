import type { JobConfig } from '#src/shared/contracts'
import { type } from 'arktype'
import { asNoRequest, ConfigChangeLog } from '#src/config/change-log'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { ConfigError } from '#src/config/settings'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { fileStatKey } from '#src/helpers/file-identity'
import { duplicateSecretEnvNames, JOB_TIMEOUT_MAX_SECONDS, jobSchema } from '#src/shared/contracts'
import { cronProblem } from '#src/shared/cron'
import { errorMessage } from '#src/shared/error-message'
import { isRecord } from '#src/shared/shape'

export type JobEntry
  = | { ok: true, job: JobConfig }
    | { ok: false, id: string, problem: string, raw: Record<string, unknown> }

export interface JobsSnapshot {
  /** Every entry in file order, broken ones included. */
  entries: JobEntry[]
  /** Why the file as a whole cannot be read; `entries` is then empty. */
  fileError: string | null
}

const EMPTY: JobsSnapshot = { entries: [], fileError: null }

/**
 * A workspace's jobs, read from `jobs.config.json`. Each job is checked on its own: a broken one
 * becomes a row with a `problem` and the rest still run. The parsed file is cached and re-read only
 * when `refresh()` sees it change, so the 1 Hz tick and the state frame cost no syscall.
 */
export class JobStore {
  private snapshot: JobsSnapshot | null = null
  /** The raw entries the snapshot came from, so a write keeps a broken entry as the person left it. */
  private raw: unknown[] = []
  private stamp: string | null = null
  /** The entries of the last file that could be read, which the next change is recorded against. */
  private recorded: unknown[] | null = null

  readonly changeLog: ConfigChangeLog

  constructor(private readonly file: string) {
    this.changeLog = ConfigChangeLog.beside(file)
  }

  /** The entries as the file holds them, for undoing a change. */
  get document(): { jobs: unknown[] } {
    this.read()
    return { jobs: this.raw }
  }

  /** The exact file a backup captures. */
  get path(): string {
    return this.file
  }

  read(): JobsSnapshot {
    if (this.snapshot === null)
      this.load()
    return this.snapshot!
  }

  /** The runnable jobs, in file order. */
  list(): JobConfig[] {
    return this.read().entries.flatMap(entry => entry.ok ? [entry.job] : [])
  }

  get(id: string): JobConfig | null {
    return this.list().find(job => job.id === id) ?? null
  }

  /** Re-reads the file when it changed on disk; `true` when it did. */
  refresh(): boolean {
    if (this.snapshot !== null && fileStatKey(this.file) === this.stamp)
      return false
    const before = this.snapshot === null ? null : JSON.stringify(this.snapshot)
    this.load({ edited: true })
    return JSON.stringify(this.snapshot) !== before
  }

  /** Refuses a duplicate id: it names the job's log file and run history. */
  add(input: JobConfig): JobConfig {
    assertRunnable(input.id, input)
    const raw = this.writableEntries()
    if (raw.some(entry => idOf(entry) === input.id))
      throw new ConfigError(`a job with the id "${input.id}" already exists in this workspace`, 'JOB_EXISTS')
    this.write([...raw, { ...input }])
    return input
  }

  /** `null` when no job has the id. `null` clears `label` or `description`. */
  update(id: string, patch: Record<string, unknown>): JobConfig | null {
    const raw = this.writableEntries()
    const index = raw.findIndex(entry => idOf(entry) === id)
    if (index === -1)
      return null
    // A broken entry can be fixed by a patch: the merge starts from what the file holds.
    const merged: Record<string, unknown> = { ...raw[index] as Record<string, unknown>, ...patch }
    for (const key of ['label', 'description', 'schedule'] as const) {
      if (patch[key] === null)
        delete merged[key]
    }
    const parsed = jobSchema(merged)
    if (parsed instanceof type.errors)
      throw new ConfigError(`job "${id}" would be invalid: ${parsed.summary}`, 'INVALID_JOB')
    assertRunnable(id, parsed)
    const next = [...raw]
    next[index] = parsed
    this.write(next)
    return parsed
  }

  /** Removes one, broken or not. `true` when it was there. */
  remove(id: string): boolean {
    const raw = this.writableEntries()
    const next = raw.filter(entry => idOf(entry) !== id)
    if (next.length === raw.length)
      return false
    this.write(next)
    return true
  }

  /** `edited`: the file was changed by something other than this store. */
  private load(options: { edited?: boolean } = {}): void {
    this.stamp = fileStatKey(this.file)
    if (this.stamp === 'missing') {
      this.raw = []
      this.snapshot = EMPTY
      this.recordChange(options)
      return
    }
    try {
      // A hand-editable file: Windows Notepad writes a BOM that `JSON.parse` refuses.
      const document = readJobsDocument(readStateFile(this.file), this.file)
      this.raw = document
      this.snapshot = { entries: checkEntries(document), fileError: null }
      this.recordChange(options)
    }
    catch (error) {
      this.raw = []
      this.snapshot = { entries: [], fileError: errorMessage(error) }
    }
  }

  private recordChange(options: { edited?: boolean }): void {
    if (this.recorded !== null)
      this.changeLog.record('jobs', { jobs: this.recorded }, { jobs: this.raw }, options)
    this.recorded = this.raw
  }

  /** The entries a write builds on, after a fresh look; refuses a file it cannot parse (someone's unfinished edit). */
  private writableEntries(): unknown[] {
    asNoRequest(() => this.refresh())
    const { fileError } = this.read()
    if (fileError !== null)
      throw new ConfigError(`${fileError} — fix the file first; it was left untouched`, 'INVALID_CONFIG')
    return this.raw
  }

  private write(entries: unknown[]): void {
    const document = {
      meta: { writtenBy: 'home-hosted', schema: CONFIG_SCHEMA },
      jobs: entries,
    }
    writeFileAtomic(this.file, `${JSON.stringify(document, null, 2)}\n`)
    this.load()
  }
}

/** The file's `jobs` list, lifted to this release's field names. Throws for a file that is not a jobs file. */
function readJobsDocument(text: string, file: string): unknown[] {
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  }
  catch (error) {
    throw new Error(`${file} is not readable JSON (${errorMessage(error)})`)
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.jobs))
    throw new Error(`${file} is not a jobs file: it needs a \`jobs\` list`)
  const unknownKeys = Object.keys(parsed).filter(key => key !== 'jobs' && key !== 'meta')
  if (unknownKeys.length > 0)
    throw new Error(`${file} is not a jobs file: unknown key ${unknownKeys.map(key => `\`${key}\``).join(', ')}`)
  return parsed.jobs.map(entry => isRecord(entry) ? liftJob(entry).job : entry)
}

function idOf(entry: unknown): string | null {
  return isRecord(entry) && typeof entry.id === 'string' && entry.id.length > 0 ? entry.id : null
}

function checkEntries(raw: unknown[]): JobEntry[] {
  const seen = new Set<string>()
  return raw.map((entry, index) => {
    const id = idOf(entry) ?? `#${index + 1}`
    const broken = (problem: string): JobEntry => ({ ok: false, id, problem, raw: isRecord(entry) ? entry : {} })
    if (!isRecord(entry))
      return broken('an entry of `jobs` must be an object')
    if (seen.has(id))
      return broken(`another job above already has the id "${id}"`)
    seen.add(id)
    const parsed = jobSchema(entry)
    if (parsed instanceof type.errors)
      return broken(parsed.summary)
    const problems = jobProblems(parsed)
    if (problems.length > 0)
      return broken(problems.join('; '))
    return { ok: true, job: parsed }
  })
}

function assertRunnable(id: string, job: { schedule?: string, secretEnv?: string[] }): void {
  const problems = jobProblems(job)
  if (problems.length > 0)
    throw new ConfigError(`job "${id}" would not be runnable: ${problems.join('; ')}`, 'INVALID_JOB')
}

/**
 * One job entry in this release's field names: `timeoutMs` (before 0.20) becomes `timeoutSeconds`,
 * rounded up so a lift never shortens a timeout. `lifted` says whether anything changed.
 */
export function liftJob(entry: Record<string, unknown>): { job: Record<string, unknown>, lifted: boolean } {
  if (!('timeoutMs' in entry))
    return { job: entry, lifted: false }
  const { timeoutMs, ...rest } = entry
  if (rest.timeoutSeconds === undefined && typeof timeoutMs === 'number' && Number.isFinite(timeoutMs))
    rest.timeoutSeconds = Math.min(JOB_TIMEOUT_MAX_SECONDS, Math.max(1, Math.ceil(timeoutMs / 1000)))
  return { job: rest, lifted: true }
}

/** A jobs document lifted by `liftJob`, for `migrate`; `lifted` names the jobs it changed. */
export function liftJobsDocument(document: Record<string, unknown>): { document: Record<string, unknown>, lifted: string[] } {
  if (!Array.isArray(document.jobs))
    return { document, lifted: [] }
  const lifted: string[] = []
  const jobs = document.jobs.map((entry) => {
    if (!isRecord(entry))
      return entry
    const result = liftJob(entry)
    if (result.lifted)
      lifted.push(String(entry.id))
    return result.job
  })
  return { document: { ...document, jobs }, lifted }
}

/**
 * What is wrong with one job; empty when runnable. Covers what a schema cannot express without a
 * `narrow` (which breaks `toJsonSchema`), notably whether the cron expression means anything.
 */
export function jobProblems(job: { schedule?: string, secretEnv?: string[] }): string[] {
  const problems: string[] = []
  if (job.schedule !== undefined && job.schedule !== '') {
    const problem = cronProblem(job.schedule)
    if (problem !== null)
      problems.push(`schedule: ${problem}`)
  }
  if (job.secretEnv !== undefined) {
    const duplicate = duplicateSecretEnvNames(job.secretEnv)
    if (duplicate.length > 0)
      problems.push(`secretEnv names a variable twice: ${duplicate.join(', ')}`)
  }
  return problems
}
