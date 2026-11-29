import type { JobRun } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { logger } from '#src/helpers/logger'
import { jobRunSchema } from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'

/** Runs kept per job; the oldest roll off. */
export const MAX_JOB_RUNS = 50

/**
 * Each job's durable run history, one JSONL file per job id (`<id>.runs.jsonl`). A run is written
 * when it starts and again when it ends, so a run the panel never saw end is known after a restart
 * (`interrupted`), and the scheduler's "when did this last run" survives one. Read once per job per
 * process, then served from memory.
 */
export class JobRunLedger {
  /** Oldest first. */
  private readonly cache = new Map<string, JobRun[]>()

  constructor(private readonly dir: string) {}

  /** Newest first. */
  runs(id: string): JobRun[] {
    return [...this.load(id)].reverse()
  }

  run(id: string, runId: string): JobRun | null {
    return this.load(id).find(run => run.runId === runId) ?? null
  }

  latest(id: string): JobRun | null {
    return this.load(id).at(-1) ?? null
  }

  latestFinished(id: string): JobRun | null {
    return this.load(id).findLast(run => run.outcome !== 'running') ?? null
  }

  /** Writes a new run or a later state of one (matched by `runId`). */
  record(id: string, run: JobRun): void {
    const runs = this.load(id)
    const index = runs.findIndex(candidate => candidate.runId === run.runId)
    if (index === -1)
      runs.push(run)
    else
      runs[index] = run
    if (runs.length > MAX_JOB_RUNS)
      runs.splice(0, runs.length - MAX_JOB_RUNS)
    this.save(id, runs)
  }

  /** Drops a removed job's history, so a re-declared id starts clean. */
  forget(id: string): void {
    this.cache.delete(id)
    fs.rmSync(this.file(id), { force: true })
  }

  private file(id: string): string {
    return path.join(this.dir, `${id}.runs.jsonl`)
  }

  private load(id: string): JobRun[] {
    const cached = this.cache.get(id)
    if (cached !== undefined)
      return cached
    const runs: JobRun[] = []
    let text = ''
    try {
      text = fs.readFileSync(this.file(id), 'utf8')
    }
    catch {
      // No runs yet.
    }
    for (const line of text.split(/\r?\n/)) {
      if (line.trim().length === 0)
        continue
      try {
        const parsed = jobRunSchema(JSON.parse(line))
        if (parsed instanceof type.errors)
          continue
        // Read before this process started any run: one still `running` outlived the panel that watched it.
        runs.push(parsed.outcome === 'running' ? { ...parsed, outcome: 'interrupted' } : parsed)
      }
      catch {
        // A torn last line from a crash; the rest is still history.
      }
    }
    this.cache.set(id, runs)
    return runs
  }

  private save(id: string, runs: JobRun[]): void {
    try {
      writeFileAtomic(this.file(id), runs.map(run => `${JSON.stringify(run)}\n`).join(''))
    }
    catch (error) {
      // History must never stop a run; memory still answers until the next restart.
      logger.warn(`job "${id}": could not write its run history: ${errorMessage(error)}`)
    }
  }
}
