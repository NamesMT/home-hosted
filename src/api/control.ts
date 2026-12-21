import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { BackupPlanResponse } from '#src/shared/contracts'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { readJobLog, startJobRun, unknownJob, writeJobSecrets } from '#src/api/jobs'
import { deployFailure, writeServerSecrets } from '#src/api/server-ops'
import { ConfigError } from '#src/config/settings'
import { actionAnswer, statusForAction, unknownServerError } from '#src/helpers/action-result'
import { afterResponse } from '#src/helpers/deferred'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { secretEqual } from '#src/helpers/secret-compare'
import { addServerEntry } from '#src/helpers/server-create'
import { validate } from '#src/helpers/validator'
import { workspaceOf, workspaceQuerySchema } from '#src/helpers/workspace'
import { isLoopbackRequest } from '#src/middleware/loopback'

import { selectionOf } from '#src/shared/backup-scope'
import { actionResultSchema, backupLocalResponseSchema, backupSelectionSchema, freePortResultSchema, jobEntryViewSchema, jobLogViewSchema, jobRunsListSchema, jobRunStartedSchema, jobsListSchema, logPageQuerySchema, okResponseSchema, restorePlanSchema, serverCreateSchema, serverSchema, serverSecretsSchema, serverViewSchema, usageViewSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { booleanParam } from '#src/shared/query-params'

/**
 * The local control channel used by `down`, `start`, `stop` and friends: outside `/api`, guarded by
 * the `run.json` token plus a loopback check.
 */
/** The local channel's query keys, declared so a typo is refused and the spec names them. */
const shutdownQuery = lazy(() => type({ 'withPersistent?': booleanParam }).onUndeclaredKey('reject'))
/**
 * A backup password travels in this header, never the query string, which lands in access logs and
 * `ps`; `?password=` stays readable for a CLI from before it.
 */
export const BACKUP_PASSWORD_HEADER = 'x-home-hosted-backup-password'

function backupPassword(c: { req: { header: (name: string) => string | undefined, query: (name: string) => string | undefined } }): string | undefined {
  return c.req.header(BACKUP_PASSWORD_HEADER) ?? c.req.query('password')
}

const backupQuery = lazy(() => type({ 'password?': 'string', 'include?': 'string', 'exclude?': 'string', 'confirm?': booleanParam }).onUndeclaredKey('reject'))
const serversListResponse = lazy(() => type({ servers: serverViewSchema.array() }))
// A stored entry, as `POST /api/servers` answers it; an answer never rejects a newer field.
const storedServerResponse = lazy(() => type({ server: serverSchema }).onDeepUndeclaredKey('ignore'))
const controlSecretsSchema = lazy(() => serverSecretsSchema)
const idParam = lazy(() => type({ id: 'string >= 1' }))
const controlJobResponse = lazy(() => type({ job: jobEntryViewSchema }))
const controlJobPatch = lazy(() => type({ enabled: 'boolean' }).onUndeclaredKey('reject'))
const controlStopResponse = lazy(() => type({ ok: 'boolean', stopped: 'boolean' }))
const controlRunQuery = lazy(() => type({ 'detach?': booleanParam }).merge(workspaceQuerySchema))
const controlJobLogQuery = lazy(() => type({ 'run?': 'string >= 1' }).merge(logPageQuerySchema).merge(workspaceQuerySchema))
const restoreQuery = lazy(() => type({ 'password?': 'string', 'include?': 'string', 'exclude?': 'string', 'confirm?': booleanParam, 'name?': 'string', 'from?': 'string' }).onUndeclaredKey('reject'))

export function createControlRoute(deps: AppDeps) {
  /** The one place the local channel's credentials are read. */
  function assertLocalCall(c: Context, action: string): void {
    const token = c.req.header('x-home-hosted-token')
    // Constant-time: the token is the only thing guarding this channel.
    if (token === undefined || !secretEqual(token, deps.runtimeToken))
      throw new DetailedError('invalid token', { statusCode: 403, code: 'INVALID_TOKEN' })
    if (!isLoopbackRequest(c))
      throw new DetailedError(`only this machine may ${action}`, { statusCode: 403, code: 'NOT_LOOPBACK' })
  }

  /**
   * The credential check as middleware, so it runs before `validate('json', …)` parses the body — no
   * pre-auth work, and no leaking the expected body shape.
   */
  function requireLocalCall(action: string) {
    return async (c: Context, next: () => Promise<void>): Promise<void> => {
      assertLocalCall(c, action)
      await next()
    }
  }

  return appFactory.createApp()
    .post(
      '/shutdown',
      describeRoute({
        tags: ['panel'],
        summary: 'Stop the panel and everything it supervises (local token required)',
        responses: { 200: { description: 'Stopping', content: jsonBody(okResponseSchema) }, 403: { description: 'Bad token, or not a local caller' } },
      }),
      validate('query', shutdownQuery),
      (c) => {
        assertLocalCall(c, 'stop the control panel')

        // A persistent entry survives shutdown unless asked; ending it here, while alive, records the stop.
        const withPersistent = c.req.valid('query').withPersistent ?? false
        // Deferred: the answer has to reach `down` before the process goes away.
        afterResponse(() => deps.onShutdown({ withPersistent }), error => logger.error('shutdown failed', error))

        return c.json({ ok: true })
      },
    )

    .post(
      '/servers/:id/start',
      describeRoute({
        tags: ['panel'],
        summary: 'Start one server, without a session (local token required)',
        responses: { 200: { description: 'Started', content: jsonBody(actionResultSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: { description: 'No such server' }, 409: { description: 'The entry cannot act right now; `code` names why (`SERVER_DISABLED`, `SERVER_BUSY`, `PORT_IN_USE`, `DEPENDENCY_FAILED`, else `ACTION_FAILED`)' } },
      }),
      validate('query', workspaceQuerySchema),
      async (c) => {
        assertLocalCall(c, 'start or stop a server')
        const runtime = workspaceOf(c, deps)
        const result = await runtime.supervisor.start(c.req.param('id'), { actor: 'user' })
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    /** Every server in one workspace — `home-hosted ls`; the same views `GET /api/servers` answers. */
    .get(
      '/servers',
      describeRoute({
        tags: ['panel'],
        summary: 'Every server in one workspace with its live state (local token required)',
        responses: { 200: { description: 'The servers', content: jsonBody(serversListResponse) }, 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        assertLocalCall(c, 'list servers')
        const runtime = workspaceOf(c, deps)
        return c.json({ servers: runtime.supervisor.views() })
      },
    )

    /** A workspace's jobs — `home-hosted job ls` while the panel runs; the same views as `GET /api/jobs`. */
    .get(
      '/jobs',
      describeRoute({
        tags: ['panel'],
        summary: 'Every job in one workspace, with what each is doing (local token required)',
        responses: { 200: { description: 'The jobs', content: jsonBody(jobsListSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        assertLocalCall(c, 'list jobs')
        const { jobs } = workspaceOf(c, deps)
        const fileError = jobs.fileError
        return c.json({ jobs: jobs.list(), ...(fileError === null ? {} : { fileError }) })
      },
    )

    /** Switch a job on or off — `home-hosted job enable|disable`. */
    .post(
      '/jobs/:id/enabled',
      describeRoute({
        tags: ['panel'],
        summary: 'Enable or disable a job (local token required)',
        responses: { 200: { description: 'The job', content: jsonBody(controlJobResponse) }, 400: ERROR_RESPONSES[400], 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      requireLocalCall('change a job'),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', controlJobPatch),
      (c) => {
        const { jobs } = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        let job
        try {
          job = jobs.update(id, c.req.valid('json'))
        }
        catch (error) {
          throw error instanceof ConfigError ? new DetailedError(error.message, { statusCode: 400, code: error.code ?? 'INVALID_JOB' }) : error
        }
        if (job === null)
          throw unknownJob(id)
        return c.json({ job })
      },
    )

    /** A job's own log — `home-hosted job log <id>`; `run` narrows it to one run, `after` follows it. */
    .get(
      '/jobs/:id/log',
      describeRoute({
        tags: ['panel'],
        summary: 'A job\'s own log lines, or one run\'s, with cursors (local token required)',
        responses: { 200: { description: 'Lines', content: jsonBody(jobLogViewSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', controlJobLogQuery),
      validate('param', idParam),
      async (c) => {
        assertLocalCall(c, 'read a job log')
        const query = c.req.valid('query')
        const { jobs } = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!jobs.has(id))
          throw unknownJob(id)
        const info = jobs.logInfo(id)
        const lines = await readJobLog(jobs, id, query)
        return c.json({ jobId: id, enabled: info.enabled, sizeBytes: info.sizeBytes, files: info.files.map(file => file.name), lines })
      },
    )

    /** A job's recent runs — `home-hosted job runs <id>`. */
    .get(
      '/jobs/:id/runs',
      describeRoute({
        tags: ['panel'],
        summary: 'A job\'s recent runs, newest first (local token required)',
        responses: { 200: { description: 'The runs', content: jsonBody(jobRunsListSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        assertLocalCall(c, 'list a job\'s runs')
        const { jobs } = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!jobs.has(id))
          throw unknownJob(id)
        return c.json({ runs: jobs.runs(id) })
      },
    )

    /**
     * Run one job now — `home-hosted job run`. Waits for the end (the run's own timeout bounds it) and
     * answers `200` with the run; `?detach=true` answers `202` once it started.
     */
    .post(
      '/jobs/:id/run',
      describeRoute({
        tags: ['panel'],
        summary: 'Run a job now, and wait for it unless detached (local token required)',
        responses: { 200: { description: 'Ran', content: jsonBody(jobRunStartedSchema) }, 202: { description: 'Started, with `?detach=true`', content: jsonBody(jobRunStartedSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404], 409: ERROR_RESPONSES[409] },
      }),
      validate('query', controlRunQuery),
      validate('param', idParam),
      async (c) => {
        assertLocalCall(c, 'run a job')
        const query = c.req.valid('query')
        const { jobs } = workspaceOf(c, deps)
        const { runId, finished } = startJobRun(jobs, c.req.valid('param').id)
        if (query.detach === true)
          return c.json({ runId }, 202)
        return c.json({ runId, run: await finished }, 200)
      },
    )

    /** Stop a job's run in flight — `home-hosted job stop`. */
    .post(
      '/jobs/:id/stop',
      describeRoute({
        tags: ['panel'],
        summary: 'Stop a job\'s run in flight (local token required)',
        responses: { 200: { description: 'Stopped, or nothing was running', content: jsonBody(controlStopResponse) }, 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        assertLocalCall(c, 'stop a job')
        const { jobs } = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!jobs.has(id))
          throw unknownJob(id)
        return c.json({ ok: true, stopped: await jobs.stop(id) })
      },
    )

    /** Run one entry's deploy steps and wait for the outcome — `home-hosted deploy`. */
    .post(
      '/servers/:id/deploy',
      describeRoute({
        tags: ['panel'],
        summary: 'Run a server\'s deploy steps and wait for the outcome (local token required)',
        responses: { 200: { description: 'Deployed', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404], 409: ERROR_RESPONSES[409] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        assertLocalCall(c, 'deploy a server')
        const runtime = workspaceOf(c, deps)
        const result = await runtime.supervisor.deploy(c.req.valid('param').id)
        if (result.ok)
          return c.json({ ok: true })
        throw deployFailure(result)
      },
    )

    /**
     * A server's secret environment — `home-hosted secret`. `POST`, because the local channel speaks
     * only GET and POST; the body matches `PUT /api/servers/:id/secrets` and nothing is echoed back.
     */
    .post(
      '/servers/secrets/:id',
      describeRoute({
        tags: ['panel'],
        summary: 'Set or clear a server\'s secret environment values (local token required)',
        responses: { 200: { description: 'Written', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      requireLocalCall('read or write a server\'s secrets'),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', controlSecretsSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        writeServerSecrets(runtime, c.req.valid('param').id, c.req.valid('json'))
        return c.json({ ok: true })
      },
    )

    /** A job's secret environment. Job and server maps are separate, so a shared id never collides. */
    .post(
      '/jobs/secrets/:id',
      describeRoute({
        tags: ['panel'],
        summary: 'Set or clear a job\'s secret environment values (local token required)',
        responses: { 200: { description: 'Written', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      requireLocalCall('read or write a job\'s secrets'),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', controlSecretsSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        writeJobSecrets(runtime, c.req.valid('param').id, c.req.valid('json'))
        return c.json({ ok: true })
      },
    )

    /** Add one entry — `home-hosted add`; the same rules as `POST /api/servers`, and it is not started. */
    .post(
      '/servers',
      describeRoute({
        tags: ['panel'],
        summary: 'Add a server to a workspace (local token required)',
        responses: {
          201: { description: 'Created; not started', content: jsonBody(storedServerResponse) },
          400: ERROR_RESPONSES[400],
          403: { description: 'Bad token, or not a local caller' },
          409: { description: 'An entry with this id already exists (`SERVER_EXISTS`), or the config changed on disk (`CONFIG_CHANGED_ON_DISK`)', content: ERROR_RESPONSES[409].content },
        },
      }),
      requireLocalCall('add a server'),
      validate('query', workspaceQuerySchema),
      validate('json', serverCreateSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        return c.json({ server: addServerEntry(runtime.store, c.req.valid('json')) }, 201)
      },
    )

    /** One server's live view, so the CLI can report what a `start` actually led to. */
    .get(
      '/servers/:id',
      describeRoute({
        tags: ['panel'],
        summary: 'One server\'s live state, without a session (local token required)',
        responses: { 200: { description: 'The view', content: jsonBody(serverViewSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: { description: 'No such server' } },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        assertLocalCall(c, 'read one server')
        const runtime = workspaceOf(c, deps)
        const id = c.req.param('id')
        const view = runtime.supervisor.views().find(entry => entry.id === id)
        if (view === undefined)
          throw unknownServerError(id)
        return c.json(view)
      },
    )

    .post(
      '/servers/:id/stop',
      describeRoute({
        tags: ['panel'],
        summary: 'Stop one server, without a session (local token required)',
        responses: { 200: { description: 'Stopped', content: jsonBody(actionResultSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: { description: 'No such server' }, 409: { description: 'The entry cannot act right now; `code` names why (`SERVER_DISABLED`, `SERVER_BUSY`, `PORT_IN_USE`, `DEPENDENCY_FAILED`, else `ACTION_FAILED`)' } },
      }),
      validate('query', workspaceQuerySchema),
      async (c) => {
        assertLocalCall(c, 'start or stop a server')
        const runtime = workspaceOf(c, deps)
        const result = await runtime.supervisor.stop(c.req.param('id'))
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    .post(
      '/servers/:id/restart',
      describeRoute({
        tags: ['panel'],
        summary: 'Restart one server, without a session (local token required)',
        responses: { 200: { description: 'Restarted', content: jsonBody(actionResultSchema) }, 403: { description: 'Bad token, or not a local caller' }, 404: { description: 'No such server' }, 409: { description: 'The entry cannot act right now; `code` names why (`SERVER_DISABLED`, `SERVER_BUSY`, `PORT_IN_USE`, `DEPENDENCY_FAILED`, else `ACTION_FAILED`)' } },
      }),
      validate('query', workspaceQuerySchema),
      async (c) => {
        assertLocalCall(c, 'restart a server')
        const runtime = workspaceOf(c, deps)
        const result = await runtime.supervisor.restart(c.req.param('id'), { actor: 'user' })
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    // Destructive (it signals processes the panel does not own), so it is its own command.
    .post(
      '/servers/:id/free-port',
      describeRoute({
        tags: ['panel'],
        summary: 'Free one server\'s port, without a session (local token required)',
        responses: {
          200: { description: 'What was signalled', content: jsonBody(freePortResultSchema) },
          403: { description: 'Bad token, or not a local caller' },
          404: { description: 'No such server' },
          409: { description: 'Nothing to free, or the holder is supervised by this panel' },
        },
      }),
      validate('query', workspaceQuerySchema),
      async (c) => {
        assertLocalCall(c, 'free a server\'s port')
        const runtime = workspaceOf(c, deps)
        const result = await runtime.supervisor.freePort(c.req.param('id'))
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    /** Backups over the local channel; the same service as `/api/backups`. */
    .get(
      '/backups',
      describeRoute({
        tags: ['panel'],
        summary: 'List the stored backup archives (local token required)',
        responses: { 200: { description: 'The archives', content: jsonBody(backupSelectionSchema) }, 403: { description: 'Bad token, or not a local caller' } },
      }),
      (c) => {
        assertLocalCall(c, 'list backups')
        return c.json(deps.backups.selection())
      },
    )

    /**
     * Every server's live resource reading — `home-hosted usage`. Absent readings stay absent, never `0`.
     */
    .get(
      '/usage',
      describeRoute({
        tags: ['panel'],
        summary: 'Every server\'s live CPU and memory (local token required)',
        responses: { 200: { description: 'The readings', content: jsonBody(usageViewSchema) }, 403: { description: 'Bad token, or not a local caller' } },
      }),
      (c) => {
        assertLocalCall(c, 'read resource usage')
        return c.json(buildUsage(deps))
      },
    )

    .post(
      '/backups',
      describeRoute({
        tags: ['panel'],
        summary: 'Plan a backup, or create it with `confirm=true` (local token required)',
        responses: { 200: { description: 'Without `confirm=true`, the plan (`apply: false`) and nothing written; with it, the archive created', content: jsonBody(backupLocalResponseSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'Bad token, or not a local caller' } },
      }),
      validate('query', backupQuery),
      async (c) => {
        assertLocalCall(c, 'create a backup')
        // Query, not body: the local request helper sends none. Loopback only, like the token.
        const password = backupPassword(c)
        const include = c.req.valid('query').include?.split(',').filter(part => part.length > 0)
        const exclude = c.req.valid('query').exclude?.split(',').filter(part => part.length > 0)
        // Without `confirm` this answers the plan and writes nothing.
        if (c.req.valid('query').confirm !== true) {
          const view = deps.backups.selection()
          const includePaths = deps.backups.view().includePaths
          // The service's own selection rule, so the plan matches what an apply writes.
          const selects = selectionOf({ include, exclude })
          // A plan naming a leaf the apply leaves out is a plan for a different backup; a leaf selection
          // keeps its parent entry in the plan.
          const namesLeafOf = (id: string): boolean =>
            include !== undefined && include.some(entry => entry.startsWith(`${id}:`))
          const entries = view.entries
            .filter(entry => selects(entry.id) || namesLeafOf(entry.id))
            .map(entry => ({ ...entry, items: entry.items.filter(item => selects(item.id)) }))
          return c.json({ apply: false, entries, includePaths } satisfies BackupPlanResponse)
        }
        const result = await deps.backups.create({ password, include, exclude })
        if (!result.ok)
          throw new DetailedError(result.error ?? 'the backup failed', { statusCode: 400, code: 'BACKUP_FAILED' })
        return c.json({ file: result.file, files: deps.backups.list(), ...(result.warnings === undefined ? {} : { warnings: result.warnings }) })
      },
    )

    .post(
      '/backups/restore',
      describeRoute({
        tags: ['panel'],
        summary: 'Plan or apply a restore from a stored archive or a file on this machine (local token required)',
        responses: { 200: { description: 'The plan', content: jsonBody(restorePlanSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'Bad token, or not a local caller' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', restoreQuery),
      async (c) => {
        assertLocalCall(c, 'restore a backup')
        const confirm = c.req.valid('query').confirm === true
        const name = c.req.valid('query').name
        const from = c.req.valid('query').from
        // `name` (in the backups directory) or `from` (any file) — exactly one. `from` only changes where
        // bytes are read from: writes still go only to declared paths, checked by `admitArchive`.
        if (from !== undefined && from.length > 0 && name !== undefined && name.length > 0)
          throw new DetailedError('pass name or from, not both', { statusCode: 400, code: 'NAME_AND_FROM' })
        if (from === undefined || from.length === 0) {
          if (name === undefined || name.length === 0)
            throw new DetailedError('name is required', { statusCode: 400, code: 'MISSING_NAME' })
          // `resolve` is the allowlist: it refuses anything that is not a plain archive name.
          const archive = deps.backups.resolve(name)
          if (archive === null)
            throw new DetailedError(`no backup named "${name}"`, { statusCode: 404, code: 'BACKUP_NOT_FOUND' })
          const include = c.req.valid('query').include?.split(',').filter(part => part.length > 0)
          const exclude = c.req.valid('query').exclude?.split(',').filter(part => part.length > 0)
          return c.json(await deps.backups.restore(archive, { confirm, password: backupPassword(c), include, exclude }))
        }

        // Absolute only: this process's working directory is not the caller's.
        if (!path.isAbsolute(from))
          throw new DetailedError('from must be an absolute path — the panel would resolve a relative one against its own directory', { statusCode: 400, code: 'FROM_NOT_ABSOLUTE' })
        const include = c.req.valid('query').include?.split(',').filter(part => part.length > 0)
        const exclude = c.req.valid('query').exclude?.split(',').filter(part => part.length > 0)
        return c.json(await deps.backups.restore(from, { confirm, password: backupPassword(c), include, exclude }))
      },
    )
}

/** Every server's live reading, flattened across workspaces; a missing sample omits the key, never `0`. */
function buildUsage(deps: AppDeps): { servers: Array<Record<string, unknown>>, sampledAt?: number } {
  const state = deps.panel.getState()
  const servers = state.workspaces.flatMap(workspace => workspace.servers.map((server) => {
    const resources = server.resources
    const history = server.history
    return {
      id: server.id,
      workspaceId: server.workspaceId ?? workspace.id,
      label: server.config.label ?? server.id,
      status: server.status,
      ...(resources?.cpuPercent == null ? {} : { cpuPercent: resources.cpuPercent }),
      ...(resources?.rssBytes == null ? {} : { rssBytes: resources.rssBytes }),
      ...(resources?.nanny === undefined ? {} : { application: resources.application, nanny: resources.nanny }),
      ...(resources == null ? {} : { processes: resources.processes, sampledAt: resources.sampledAt }),
      ...(history == null
        ? {}
        : {
            restarts: history.restarts,
            crashes: history.crashes,
            ...(history.uptimeRatio == null ? {} : { uptimeRatio: history.uptimeRatio }),
            ...(history.lastExitAt == null ? {} : { lastExitAt: history.lastExitAt }),
          }),
    }
  }))
  return {
    servers,
    ...(state.host.sampledAt == null ? {} : { sampledAt: state.host.sampledAt }),
  }
}
