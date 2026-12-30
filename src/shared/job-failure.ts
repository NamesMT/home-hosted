import type { JobRun } from './contracts'

/** The outcomes the panel notifies about; a stop somebody asked for is not a failure. */
export function failedRun(job: { last?: Pick<JobRun, 'outcome' | 'signal' | 'exitCode'> | null }): string | null {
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

/** The panel returns runs newest first, including retries and cancellations. */
export function latestFailure(runs: JobRun[]): JobRun | undefined {
  return runs.find(last => failedRun({ last }) !== null)
}
