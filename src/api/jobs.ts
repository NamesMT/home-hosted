import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { JobsService } from '#src/services/jobs'
import type { ActionOrigin, JobEntryView, JobLogView, JobRun, JobsList, LogLine } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { pageLogLines } from '#src/api/logs'
import { ConfigError } from '#src/config/settings'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { workspaceOf, workspaceQuerySchema } from '#src/helpers/workspace'
import { requestOrigin } from '#src/middleware/auth'
import { jobCreateSchema, jobEntryViewSchema, jobLogViewSchema, jobPatchSchema, jobRunDetailSchema, jobRunsListSchema, jobRunStartedSchema, jobsListSchema, logPageQuerySchema, okResponseSchema, serverSecretsSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { booleanParam } from '#src/shared/query-params'

/** `/api/jobs` — a workspace's short-lived commands on cron schedules. */

const idParam = lazy(() => type({ id: 'string >= 1' }))
const runParam = lazy(() => type({ id: 'string >= 1', runId: 'string >= 1' }))
const jobResponse = lazy(() => type({ job: jobEntryViewSchema }))
const stopResponse = lazy(() => type({ ok: 'boolean', stopped: 'boolean' }))
const runQuery = lazy(() => type({ 'wait?': booleanParam }).merge(workspaceQuerySchema))
/** A job's log window: the same schema, bounds and filters as a server's log. */
const jobLogQuery = lazy(() => logPageQuerySchema.merge(workspaceQuerySchema))

/** How long `?wait=true` holds the request before answering `202` with the run still going. */
export const RUN_WAIT_MS = 30_000

/** A jobs-file failure: `JOB_EXISTS` is a 409, anything else a 400 naming what to fix. */
function jobFailure(error: unknown): unknown {
  if (!(error instanceof ConfigError))
    return error
  const status = error.code === 'JOB_EXISTS' ? 409 : 400
  return new DetailedError(error.message, { statusCode: status, code: error.code ?? 'INVALID_JOB' })
}

function unknownJob(id: string): DetailedError {
  return new DetailedError(`no job with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_JOB' })
}

// Both transports validate their own inputs and authorise the workspace before calling these operations.
export function listJobs(jobs: JobsService): JobsList {
  const fileError = jobs.fileError
  return { jobs: jobs.list(), ...(fileError === null ? {} : { fileError }) }
}

export function updateJob(jobs: JobsService, id: string, patch: Record<string, unknown>): JobEntryView {
  try {
    const job = jobs.update(id, patch)
    if (job === null)
      throw unknownJob(id)
    return job
  }
  catch (error) {
    throw jobFailure(error)
  }
}

export function recentJobRuns(jobs: JobsService, id: string): JobRun[] {
  if (!jobs.has(id))
    throw unknownJob(id)
  return jobs.runs(id)
}

export async function stopJob(jobs: JobsService, id: string): Promise<boolean> {
  if (!jobs.has(id))
    throw unknownJob(id)
  return jobs.stop(id)
}

/**
 * Starts a run, refusing a second copy (`409 JOB_RUNNING`) and an unknown or broken job (`404`).
 * Shared with the local `/_hh` channel so both answer the same.
 */
export function startJobRun(jobs: JobsService, id: string, origin: ActionOrigin): { runId: string, finished: Promise<JobRun> } {
  const started = jobs.start(id, 'manual', undefined, origin)
  if (started.ok)
    return started
  if (started.reason === 'running')
    throw new DetailedError(`job "${id}" is already running — stop it first, or wait for it to end`, { statusCode: 409, code: 'JOB_RUNNING' })
  // `stopped`: the workspace is being removed or the panel is stopping, so the job is going away.
  if (started.reason === 'unknown' && jobs.has(id))
    throw new DetailedError(`job "${id}" cannot run: ${jobs.viewOf(id)?.problem ?? 'its entry is not valid'}`, { statusCode: 400, code: 'INVALID_JOB' })
  throw unknownJob(id)
}

/**
 * A job's log page: a server log's filters and `after`/`before` cursors, over the whole log or, with
 * `run`, one run's lines. Shared with the local `/_hh` channel.
 */
export async function readJobLog(jobs: JobsService, id: string, query: { run?: string } & Parameters<typeof pageLogLines>[1]): Promise<JobLogView> {
  if (!jobs.has(id))
    throw unknownJob(id)
  const info = jobs.logInfo(id)
  let reader = (lines: number): Promise<LogLine[]> => jobs.readLog(id, lines)
  if (query.run !== undefined) {
    const detail = await jobs.runDetail(id, query.run)
    if (detail === null)
      throw new DetailedError(`job "${id}" has no run "${query.run}" — only its last runs are kept`, { statusCode: 404, code: 'UNKNOWN_JOB_RUN' })
    reader = async () => detail.lines
  }
  const { lines } = await pageLogLines(reader, query, `the job's log file, ${jobs.logPath(id)}`)
  return { jobId: id, enabled: info.enabled, sizeBytes: info.sizeBytes, files: info.files.map(file => file.name), lines }
}

export function createJobsRoute(deps: AppDeps) {
  const jobsOf = (c: Context): JobsService => workspaceOf(c, deps).jobs

  return appFactory.createApp()
    .get(
      '/jobs',
      describeRoute({
        tags: ['jobs'],
        summary: 'Every job in a workspace, with what each is doing',
        description: 'A broken entry is listed with a `problem` and does not run; the others still do. `fileError` is set when the file as a whole cannot be read.',
        responses: { 200: { description: 'The jobs', content: jsonBody(jobsListSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        const jobs = jobsOf(c)
        return c.json(listJobs(jobs))
      },
    )

    .post(
      '/jobs',
      describeRoute({
        tags: ['jobs'],
        summary: 'Declare a job',
        responses: { 201: { description: 'The job', content: jsonBody(jobResponse) }, 400: ERROR_RESPONSES[400], 409: ERROR_RESPONSES[409] },
      }),
      validate('query', workspaceQuerySchema),
      validate('json', jobCreateSchema),
      (c) => {
        const jobs = jobsOf(c)
        try {
          return c.json({ job: jobs.create(c.req.valid('json')) }, 201)
        }
        catch (error) {
          throw jobFailure(error)
        }
      },
    )

    .get(
      '/jobs/:id',
      describeRoute({
        tags: ['jobs'],
        summary: 'One job, with what it is doing',
        responses: { 200: { description: 'The job', content: jsonBody(jobResponse) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const { id } = c.req.valid('param')
        const job = jobsOf(c).list().find(entry => entry.id === id)
        if (job === undefined)
          throw unknownJob(id)
        return c.json({ job })
      },
    )

    .patch(
      '/jobs/:id',
      describeRoute({
        tags: ['jobs'],
        summary: 'Edit a job',
        description: 'Only the keys sent change; `null` clears `label` or `description`. A new schedule, or enabling a job, waits for the next occurrence — it never runs a past one.',
        responses: { 200: { description: 'The job', content: jsonBody(jobResponse) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', jobPatchSchema),
      (c) => {
        const jobs = jobsOf(c)
        const { id } = c.req.valid('param')
        const job = updateJob(jobs, id, c.req.valid('json'))
        return c.json({ job })
      },
    )

    .delete(
      '/jobs/:id',
      describeRoute({
        tags: ['jobs'],
        summary: 'Remove a job, with its run history, log and stored secrets',
        description: 'A run in flight is stopped first.',
        responses: { 200: { description: 'Removed', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const jobs = jobsOf(c)
        const { id } = c.req.valid('param')
        let removed: boolean
        try {
          removed = await jobs.remove(id)
        }
        catch (error) {
          throw jobFailure(error)
        }
        if (!removed)
          throw unknownJob(id)
        return c.json({ ok: true })
      },
    )

    .post(
      '/jobs/:id/run',
      describeRoute({
        tags: ['jobs'],
        summary: 'Start a run now',
        description: `Answers \`202\` with the \`runId\` as soon as the run starts; follow it in the state frame or \`GET /api/jobs/:id/runs/:runId\`. \`?wait=true\` holds the request until the run ends (\`200\` with \`run\`), for at most ${RUN_WAIT_MS / 1000} s, then answers \`202\`. A run already in flight is \`409 JOB_RUNNING\`, never queued. A failed run is a \`200\`: its \`outcome\` is the answer.`,
        responses: {
          200: { description: 'Ran, with `?wait=true`', content: jsonBody(jobRunStartedSchema) },
          202: { description: 'Started', content: jsonBody(jobRunStartedSchema) },
          400: ERROR_RESPONSES[400],
          404: ERROR_RESPONSES[404],
          409: ERROR_RESPONSES[409],
        },
      }),
      validate('query', runQuery),
      validate('param', idParam),
      async (c) => {
        const query = c.req.valid('query')
        const { runId, finished } = startJobRun(jobsOf(c), c.req.valid('param').id, requestOrigin(c, deps.auth))
        if (query.wait !== true)
          return c.json({ runId }, 202)
        let timer: NodeJS.Timeout | undefined
        const run = await Promise.race([finished, new Promise<null>((resolve) => {
          timer = setTimeout(resolve, RUN_WAIT_MS, null)
        })])
        clearTimeout(timer)
        return run === null ? c.json({ runId }, 202) : c.json({ runId, run }, 200)
      },
    )

    .post(
      '/jobs/:id/stop',
      describeRoute({
        tags: ['jobs'],
        summary: 'Stop the run in flight',
        description: 'Waits for the run to end. `stopped: false` means nothing was running.',
        responses: { 200: { description: 'Stopped, or nothing was running', content: jsonBody(stopResponse) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const jobs = jobsOf(c)
        const { id } = c.req.valid('param')
        return c.json({ ok: true, stopped: await stopJob(jobs, id) })
      },
    )

    .get(
      '/jobs/:id/runs',
      describeRoute({
        tags: ['jobs'],
        summary: 'A job\'s recent runs, newest first',
        responses: { 200: { description: 'The runs', content: jsonBody(jobRunsListSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const jobs = jobsOf(c)
        const { id } = c.req.valid('param')
        return c.json({ runs: recentJobRuns(jobs, id) })
      },
    )

    .get(
      '/jobs/:id/runs/:runId',
      describeRoute({
        tags: ['jobs'],
        summary: 'One run and the lines it wrote',
        responses: { 200: { description: 'The run', content: jsonBody(jobRunDetailSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', runParam),
      async (c) => {
        const jobs = jobsOf(c)
        const { id, runId } = c.req.valid('param')
        if (!jobs.has(id))
          throw unknownJob(id)
        const detail = await jobs.runDetail(id, runId)
        if (detail === null)
          throw new DetailedError(`job "${id}" has no run "${runId}" — only its last runs are kept`, { statusCode: 404, code: 'UNKNOWN_JOB_RUN' })
        return c.json(detail)
      },
    )

    /**
     * A job's secret environment values, write-only. `404` for an unknown job; a name the job does not
     * declare is refused — declaring is the consent, as for servers.
     */
    .put(
      '/jobs/:id/secrets',
      describeRoute({
        tags: ['jobs'],
        summary: 'Set or clear a job\'s secret environment values (write-only)',
        responses: { 200: { description: 'Written', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', serverSecretsSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        writeJobSecrets(runtime, c.req.valid('param').id, c.req.valid('json'))
        return c.json({ ok: true })
      },
    )

    /** A job's own log: what its last runs wrote, served through the server log's tail reader. */
    .get(
      '/jobs/:id/log',
      describeRoute({
        tags: ['jobs'],
        summary: 'A job\'s own log lines, with search, a stream filter and cursors',
        description: 'Pages like `GET /api/logs/:id`: pass a line\'s `cursor` back as `?after=` or `?before=`.',
        responses: { 200: { description: 'Lines', content: jsonBody(jobLogViewSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', jobLogQuery),
      validate('param', idParam),
      async (c) => {
        const query = c.req.valid('query')
        const jobs = jobsOf(c)
        const { id } = c.req.valid('param')
        return c.json(await readJobLog(jobs, id, query))
      },
    )
}

/**
 * Writes or clears a job's secret values. A name the job does not declare is refused: declaring is
 * the consent. The **job** map, never `serverEnv`: an id is unique only within its own domain.
 */
export function writeJobSecrets(
  runtime: { jobs: JobsService, secrets: { jobEnv: (id: string) => Record<string, string>, setJobEnv: (id: string, values: Record<string, string>) => void, unsetJobEnv: (id: string, names: string[]) => void } },
  id: string,
  body: { set?: Record<string, string>, unset?: string[] },
): void {
  const job = runtime.jobs.get(id)
  if (job === null)
    throw unknownJob(id)
  const declared = new Set(job.secretEnv)
  const writing = Object.keys(body.set ?? {})
  const undeclared = writing.filter(name => !declared.has(name))
  if (undeclared.length > 0) {
    throw new DetailedError(
      `${undeclared.map(name => `"${name}"`).join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not declared in this job's secretEnv — add ${undeclared.length === 1 ? 'the name' : 'the names'} to the job first`,
      { statusCode: 400, code: 'INVALID_INPUT', detail: [{ path: 'set', message: `declare ${undeclared.join(', ')} in secretEnv` }] },
    )
  }
  const clearing = body.unset ?? []
  if (clearing.length > 0)
    runtime.secrets.unsetJobEnv(id, clearing)
  if (writing.length > 0)
    runtime.secrets.setJobEnv(id, { ...runtime.secrets.jobEnv(id), ...body.set })
  // `secretEnvSet` in the jobs slice changed.
  runtime.jobs.notifyChanged()
}
