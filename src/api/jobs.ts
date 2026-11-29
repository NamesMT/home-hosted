import type { AppDeps } from '#src/app'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { ConfigError } from '#src/config/settings'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { requireWorkspace, workspaceQuerySchema } from '#src/helpers/workspace'
import { jobCreateSchema, jobEntryViewSchema, jobLogViewSchema, jobPatchSchema, jobsListSchema, logHistoryQuerySchema, okResponseSchema, serverSecretsSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { booleanParam } from '#src/shared/query-params'

/** `/api/jobs` — a workspace's short-lived commands on cron schedules. */

const idParam = lazy(() => type({ id: 'string >= 1' }))
const jobResponse = lazy(() => type({ job: jobEntryViewSchema }))
const jobsQuery = lazy(() => type({ 'wait?': booleanParam }).merge(workspaceQuerySchema))
/** A job's log window: the same schema, bounds and filters as a server's log. */
const jobLogQuery = lazy(() => logHistoryQuerySchema.merge(workspaceQuerySchema))

/** A jobs-file failure: `JOB_EXISTS` is a 409, anything else a 400 naming what to fix. */
function jobFailure(error: ConfigError): DetailedError {
  const status = error.code === 'JOB_EXISTS' ? 409 : 400
  return new DetailedError(error.message, { statusCode: status, code: error.code ?? 'INVALID_JOB' })
}

export function createJobsRoute(deps: AppDeps) {
  return appFactory.createApp()
    .get(
      '/jobs',
      describeRoute({
        tags: ['jobs'],
        summary: 'Every job in a workspace, with what each is doing',
        responses: { 200: { description: 'The jobs', content: jsonBody(jobsListSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        try {
          return c.json({ jobs: runtime.jobs.list() })
        }
        catch (error) {
          if (error instanceof ConfigError)
            throw jobFailure(error)
          throw error
        }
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
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        try {
          // The schema's defaults fill what the caller omitted, so the stored entry is complete.
          const body = c.req.valid('json')
          const { jobSchema } = await import('#src/shared/contracts')
          const entry = jobSchema(body)
          if (entry instanceof type.errors)
            throw new DetailedError(entry.summary, { statusCode: 400, code: 'INVALID_INPUT' })
          runtime.jobs.jobs.add(entry)
          return c.json({ job: runtime.jobs.list().find(candidate => candidate.id === entry.id)! }, 201)
        }
        catch (error) {
          if (error instanceof ConfigError)
            throw jobFailure(error)
          throw error
        }
      },
    )

    .patch(
      '/jobs/:id',
      describeRoute({
        tags: ['jobs'],
        summary: 'Edit a job',
        responses: { 200: { description: 'The job', content: jsonBody(jobResponse) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', jobPatchSchema),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        try {
          if (runtime.jobs.jobs.update(id, c.req.valid('json')) === null)
            throw new DetailedError(`no job with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_JOB' })
          return c.json({ job: runtime.jobs.list().find(entry => entry.id === id)! })
        }
        catch (error) {
          if (error instanceof ConfigError)
            throw jobFailure(error)
          throw error
        }
      },
    )

    .delete(
      '/jobs/:id',
      describeRoute({
        tags: ['jobs'],
        summary: 'Remove a job',
        responses: { 200: { description: 'Removed', content: jsonBody(okResponseSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        // A removed job must not keep running: its log and history would outlive the entry.
        void runtime.jobs.stop(id)
        if (!runtime.jobs.jobs.remove(id))
          throw new DetailedError(`no job with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_JOB' })
        // A re-declared job of the same id must start clean: no dead run's output or credentials.
        runtime.jobs.clearLog(id)
        runtime.secrets.forgetJobEnv(id)
        return c.json({ ok: true })
      },
    )

    /** Stop a run in flight, without removing the job. */
    .post(
      '/jobs/:id/stop',
      describeRoute({
        tags: ['jobs'],
        summary: 'Stop a run in flight',
        responses: { 200: { description: 'Stopped, or nothing was running', content: jsonBody(okResponseSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (runtime.jobs.get(id) === null)
          throw new DetailedError(`no job with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_JOB' })
        // `false` means nothing was running, which is an answered question rather than an error.
        await runtime.jobs.stop(id)
        return c.json({ ok: true })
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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        const job = runtime.jobs.get(id)
        if (job === null)
          throw new DetailedError(`no job with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_JOB' })

        const body = c.req.valid('json')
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
        if (writing.length > 0) {
          // The job map, not the server one: a job and a server may share an id.
          const next = { ...runtime.secrets.jobEnv(id) }
          for (const [name, value] of Object.entries(body.set ?? {}))
            next[name] = value
          runtime.secrets.setJobEnv(id, next)
        }
        return c.json({ ok: true })
      },
    )

    /** A job's own log: what its last runs wrote, served through the server log's tail reader. */
    .get(
      '/jobs/:id/log',
      describeRoute({
        tags: ['jobs'],
        summary: 'A job\'s own log lines, with search and a stream filter',
        responses: { 200: { description: 'Lines', content: jsonBody(jobLogViewSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', jobLogQuery),
      validate('param', idParam),
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (runtime.jobs.get(id) === null)
          throw new DetailedError(`no job with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_JOB' })

        const query = c.req.valid('query')
        const tail = query.tail ?? 500
        const info = runtime.jobs.logInfo(id)

        // A filter reads the whole window, not the display tail, or it answers short.
        const search = query.search?.trim() ?? ''
        const stream = query.stream ?? ''
        const window = search.length > 0 || stream.length > 0 || query.since !== undefined || query.before !== undefined
          ? Math.max(tail, 5000)
          : tail

        let lines = await runtime.jobs.readLog(id, window)
        if (stream.length > 0)
          lines = lines.filter(line => line.stream === stream)

        if (search.length > 0) {
          const needle = search.toLowerCase()
          lines = lines.filter(line => line.text.toLowerCase().includes(needle))
        }

        // Exclusive cursors on both ends, so a client polling both ways never sees a line twice.
        if (query.since !== undefined)
          lines = lines.filter(line => line.ts > query.since!).slice(0, tail)
        else if (query.before !== undefined)
          lines = lines.filter(line => line.ts < query.before!).slice(-tail)
        else
          lines = lines.slice(-tail)

        return c.json({
          jobId: id,
          enabled: info.enabled,
          sizeBytes: info.sizeBytes,
          files: info.files.map(file => file.name),
          lines,
        })
      },
    )

    /**
     * Run one now, and wait for the exit code; `?wait=false` answers `202`. A run already in flight is
     * `409 JOB_RUNNING`, never queued.
     */
    .post(
      '/jobs/:id/run',
      describeRoute({
        tags: ['jobs'],
        summary: 'Run a job now and wait for its exit code',
        responses: {
          200: { description: 'Ran', content: jsonBody(type({ 'ok': 'boolean', 'exitCode?': 'number | null', 'durationMs?': 'number', 'cancelled?': 'boolean', 'error?': 'string' })) },
          202: { description: 'Started, with `?wait=false`', content: jsonBody(okResponseSchema) },
          404: ERROR_RESPONSES[404],
          409: ERROR_RESPONSES[409],
        },
      }),
      validate('query', jobsQuery),
      validate('param', idParam),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (runtime.jobs.get(id) === null)
          throw new DetailedError(`no job with the id "${id}"`, { statusCode: 404, code: 'UNKNOWN_JOB' })

        if (c.req.valid('query').wait === false) {
          void runtime.jobs.run(id)
          return c.json({ ok: true }, 202)
        }

        return (async () => {
          const record = await runtime.jobs.run(id)
          if (record === null)
            throw new DetailedError(`job "${id}" is already running`, { statusCode: 409, code: 'JOB_RUNNING' })
          const durationMs = record.endedAt === null ? 0 : record.endedAt - record.startedAt
          return c.json({
            ok: record.exitCode === 0 && !record.cancelled,
            exitCode: record.exitCode,
            signal: record.signal,
            durationMs,
            cancelled: record.cancelled,
          })
        })()
      },
    )
}
