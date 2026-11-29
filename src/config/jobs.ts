import type { JobConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import { type } from 'arktype'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { ConfigError } from '#src/config/settings'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { duplicateSecretEnvNames, jobSchema, jobsFileSchema } from '#src/shared/contracts'
import { cronProblem } from '#src/shared/cron'
import { errorMessage } from '#src/shared/error-message'

/**
 * A workspace's jobs, read from `jobs.config.json`. Not a `WorkspaceStore`: a flat list needs no
 * reload or migration machinery, only the atomic write, the refusal to overwrite an unparseable file
 * and `jobProblems` on every write. Read per call, since a person edits it by hand.
 */
export class JobStore {
  constructor(private readonly file: string) {}

  /** The exact file a backup captures. */
  get path(): string {
    return this.file
  }

  /** Every job, in file order. Throws a `ConfigError` for a broken file, so "no jobs" is never a typo. */
  list(): JobConfig[] {
    const raw = this.readDocument()
    const jobs = raw.jobs
    for (const job of jobs) {
      const problems = jobProblems(job)
      if (problems.length > 0)
        throw new ConfigError(`job "${job.id}" is not runnable: ${problems.join('; ')}`, 'INVALID_JOB')
    }
    return jobs
  }

  /** Every job, or `[]` when the file is absent — the normal state of a workspace with no jobs. */
  listOrEmpty(): JobConfig[] {
    return fs.existsSync(this.file) ? this.list() : []
  }

  /** One job, or `null`. Throws for a broken file, like `list`. */
  get(id: string): JobConfig | null {
    return this.list().find(job => job.id === id) ?? null
  }

  /** Refuses a duplicate id: it names the job's log file and history events. */
  add(input: JobConfig): JobConfig {
    const problems = jobProblems(input)
    if (problems.length > 0)
      throw new ConfigError(`job "${input.id}" is not runnable: ${problems.join('; ')}`, 'INVALID_JOB')
    const jobs = this.listOrEmpty()
    if (jobs.some(job => job.id === input.id))
      throw new ConfigError(`a job with the id "${input.id}" already exists in this workspace`, 'JOB_EXISTS')
    this.write([...jobs, input])
    return input
  }

  /** `null` when no job has the id. */
  update(id: string, patch: Partial<JobConfig> & { label?: string | null }): JobConfig | null {
    const jobs = this.listOrEmpty()
    const index = jobs.findIndex(job => job.id === id)
    if (index === -1)
      return null
    // `label: null` clears it, as in the servers file.
    const merged = { ...jobs[index]!, ...patch } as Record<string, unknown>
    if (patch.label === null)
      delete merged.label
    const parsed = jobSchema(merged)
    if (parsed instanceof type.errors)
      throw new ConfigError(`job "${id}" would be invalid: ${parsed.summary}`, 'INVALID_JOB')
    const problems = jobProblems(parsed)
    if (problems.length > 0)
      throw new ConfigError(`job "${id}" would not be runnable: ${problems.join('; ')}`, 'INVALID_JOB')
    const next = [...jobs]
    next[index] = parsed
    this.write(next)
    return parsed
  }

  /** Removes one. `true` when it was there — its log and history are the caller's to clean up. */
  remove(id: string): boolean {
    const jobs = this.listOrEmpty()
    const next = jobs.filter(job => job.id !== id)
    if (next.length === jobs.length)
      return false
    this.write(next)
    return true
  }

  private readDocument(): { jobs: JobConfig[] } {
    let text: string
    try {
      // A hand-editable file: Windows Notepad writes a BOM that `JSON.parse` refuses.
      text = readStateFile(this.file)
    }
    catch {
      return { jobs: [] }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    }
    catch (error) {
      throw new ConfigError(`${this.file} is not readable JSON (${errorMessage(error)}) — it was left untouched`, 'INVALID_CONFIG')
    }
    const checked = jobsFileSchema(parsed)
    if (checked instanceof type.errors)
      throw new ConfigError(`${this.file} is not a jobs file: ${checked.summary}`, 'INVALID_CONFIG')
    return { jobs: checked.jobs }
  }

  /** Writes atomically, refusing to overwrite a file it cannot parse (someone's unfinished edit). */
  private write(jobs: JobConfig[]): void {
    if (fs.existsSync(this.file))
      this.readDocument()
    const document = {
      meta: { writtenBy: 'home-hosted', schema: CONFIG_SCHEMA },
      jobs,
    }
    writeFileAtomic(this.file, `${JSON.stringify(document, null, 2)}\n`)
  }
}

/**
 * What is wrong with one job; empty when runnable. Covers what a schema cannot express without a
 * `narrow` (which breaks `toJsonSchema`), notably whether the cron expression means anything.
 */
export function jobProblems(job: { id?: string, schedule?: string, secretEnv?: string[] }): string[] {
  const problems: string[] = []
  if (job.schedule !== undefined) {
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
