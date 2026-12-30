import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { StreamFrame } from '#src/helpers/event-stream'
import type { WorkspaceRuntime } from '#src/services/panel'
import type { ServerConfig, UsageEvent } from '#src/shared/contracts'
import { randomBytes } from 'node:crypto'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { deployAndWait, writeServerSecrets } from '#src/api/server-ops'
import { ConfigError } from '#src/config/store'
import { actionAnswer, actionCode, statusForAction, unknownServerError } from '#src/helpers/action-result'
import { configFailure } from '#src/helpers/error'
import { resumePoint, serveEventStream } from '#src/helpers/event-stream'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { ERROR_RESPONSES, jsonBody, sseResponse } from '#src/helpers/openapi'
import { addServerEntry, serverWarnings } from '#src/helpers/server-create'
import { validate } from '#src/helpers/validator'
import { readableView, workspaceLimit, workspaceOf, workspaceQuerySchema, workspacesDeclaring } from '#src/helpers/workspace'
import { INTERNAL_FREE_PORT, requestOrigin } from '#src/middleware/auth'
import { dependencyViews } from '#src/services/dependencies'
import { serverKey } from '#src/services/events'
import { actionResultSchema, bufferedLogsResponseSchema, dependencyViewSchema, deployHookSchema, deployResultSchema, freePortResultSchema, logQuerySchema, okResponseSchema, serverCreateSchema, serverPatchSchema, serverSecretsSchema, serverUsageSchema, serverViewSchema, serverWriteResponseSchema, snoozeSchema, usageQuerySchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { booleanParam, integerParam } from '#src/shared/query-params'
import { USAGE_MAX_POINTS } from '#src/shared/usage-history'

const idParam = lazy(() => type({ id: 'string >= 1' }))
const serverResponse = lazy(() => type({ 'server': serverViewSchema, 'dependencies?': dependencyViewSchema.array() }))
const snoozedResponse = lazy(() => type({ ok: 'boolean', until: 'number' }))
const serversResponse = lazy(() => type({ 'servers': serverViewSchema.array(), 'fileError?': 'string' }))
/** `?wait=false` answers at once; omitted means wait for the outcome, which is what a script wants. */
const editQuery = lazy(() => type({ 'ifPreview?': /^[a-f0-9]{64}$/, 'dryRun?': booleanParam }).merge(workspaceQuerySchema))
const deployQuery = lazy(() => type({ 'wait?': booleanParam }).merge(workspaceQuerySchema))
const usageHistoryQuery = lazy(() => usageQuerySchema.merge(workspaceQuerySchema))
/** What a usage chart marks: the runs that ended or began, and the changes of version. */
const USAGE_EVENTS = new Set(['start', 'exit', 'crash', 'forced-restart', 'deploy'])
const bufferedLogsQuery = lazy(() => logQuerySchema.merge(workspaceQuerySchema))
/** The stream route's query: the workspace, plus `?since=<seq>` for a `fetch`-based reader. */
const streamQuery = lazy(() => type({
  'since?': integerParam(0, 9_999_999_999_999),
}).merge(workspaceQuerySchema))
/** `stop-all`'s own query: the workspace (as the merge argument, to stay strict), plus `withPersistent`. */
const stopAllQuery = lazy(() => type({ 'withPersistent?': booleanParam }).merge(workspaceQuerySchema))

/** A create or `PUT` answer, with `warnings` when the entry cannot start (omitted when none). */
function withWarnings(answer: { server: ServerConfig }): { server: ServerConfig, warnings?: string[] } {
  const warnings = serverWarnings(answer.server)
  return warnings.length === 0 ? answer : { ...answer, warnings }
}

async function freeServerPort(runtime: WorkspaceRuntime, id: string) {
  const result = await runtime.supervisor.freePort(id)
  if (!result.ok) {
    // `UNKNOWN_SERVER` for a missing id; every other refusal is about the port.
    throw new DetailedError(result.error ?? `could not free the port for "${id}"`, {
      statusCode: statusForAction(result),
      code: actionCode(result) === 'UNKNOWN_SERVER' ? 'UNKNOWN_SERVER' : 'FREE_PORT_FAILED',
    })
  }
  return result
}

export function createServersRoute(deps: AppDeps) {
  const viewsOf = (c: Context, runtime: WorkspaceRuntime) => runtime.supervisor.views().map(view => readableView(c, runtime.id, view))
  /** The 404 for a missing id, naming the workspaces the caller may see that do declare it. */
  const unknownHere = (c: Context, id: string) => unknownServerError(id, workspacesDeclaring(deps.panel, id, workspaceLimit(c)))

  return appFactory.createApp()
    .get(
      '/',
      describeRoute({
        tags: ['servers'],
        summary: 'Every supervised server in one workspace, with its live state',
        description: 'Check `fileError` before treating a missing entry as absent. Invalid workspace settings or server configuration can leave the inventory incomplete or stale.',
        responses: { 200: { description: 'The servers', content: jsonBody(serversResponse) } },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        return c.json({ servers: viewsOf(c, runtime), fileError: runtime.store.configError ?? undefined })
      },
    )

    .post(
      '/',
      describeRoute({
        tags: ['servers'],
        summary: 'Add a server to a workspace',
        description: 'The answer has an optional `warnings` list when the entry cannot start as written (`command` holding a whole command line).',
        responses: {
          201: { description: 'Created. An `autostart` entry is not started: autostart applies when the panel starts — start it with `POST /api/servers/{id}/start`', content: jsonBody(serverWriteResponseSchema) },
          400: ERROR_RESPONSES[400],
          409: { description: 'An entry with this id already exists (`SERVER_EXISTS`), or the config file was edited on disk since the panel read it (`CONFIG_CHANGED_ON_DISK`)', content: ERROR_RESPONSES[409].content },
        },
      }),
      validate('query', workspaceQuerySchema),
      validate('json', serverCreateSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const server = addServerEntry(runtime.store, c.req.valid('json'))
        c.set('createdServerId', server.id)
        return c.json(withWarnings({ server }), 201)
      },
    )

    /**
     * Declare an entry whether or not it exists. The body is the whole entry, never a patch, so a re-run
     * converges: 201 when it created, 200 when it replaced.
     */
    .put(
      '/:id',
      describeRoute({
        tags: ['servers'],
        summary: 'Create or replace one entry (idempotent)',
        description: 'The body is the whole entry and must repeat the path `id` (`400 ID_MISMATCH` otherwise, never a rename). `201` when it created, `200` when it replaced.',
        responses: {
          200: { description: 'Replaced', content: jsonBody(serverWriteResponseSchema) },
          201: { description: 'Created', content: jsonBody(serverWriteResponseSchema) },
          400: ERROR_RESPONSES[400],
          409: ERROR_RESPONSES[409],
        },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', serverCreateSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        const body = c.req.valid('json')
        // The path names the entry; a body naming a different one is a mistake, not a rename.
        if (body.id !== id)
          throw new DetailedError(`the body's id "${body.id}" does not match the path id "${id}"`, { statusCode: 400, code: 'ID_MISMATCH' })

        try {
          const result = runtime.store.putServer(body)
          return c.json(withWarnings({ server: result.server }), result.created ? 201 : 200)
        }
        catch (error) {
          throw configFailure(error, 'INVALID_SERVER')
        }
      },
    )

    /** Stop a process the panel started that no entry claims any more. */
    .post(
      '/orphans/:id/stop',
      describeRoute({
        tags: ['servers'],
        summary: 'Stop an orphaned process this panel started',
        responses: { 200: { description: 'Stopped', content: jsonBody(okResponseSchema) }, 404: ERROR_RESPONSES[404], 409: { description: 'The process survived the stop' } },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const id = c.req.valid('param').id
        const result = await runtime.supervisor.stopOrphan(id)
        if (!result.ok) {
          // 404 when nothing is running under that id; 409 when a process refused to die.
          const survived = result.reason === 'survivor'
          throw new DetailedError(result.error, {
            statusCode: survived ? 409 : 404,
            code: survived ? 'ORPHAN_SURVIVED' : 'UNKNOWN_ORPHAN',
          })
        }
        return c.json({ ok: true })
      },
    )

    // Registered before `/:id` so the literal segments always win.
    .post(
      '/start-all',
      describeRoute({ tags: ['servers'], summary: 'Start every enabled server in a workspace', responses: { 200: { description: 'The servers', content: jsonBody(serversResponse) } } }),
      validate('query', workspaceQuerySchema),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        // The caller's actor, never `boot`: history says who brought these up.
        await runtime.supervisor.startAll(requestOrigin(c, deps.auth))
        return c.json({ servers: viewsOf(c, runtime) })
      },
    )

    .post(
      '/stop-all',
      describeRoute({
        tags: ['servers'],
        summary: 'Stop every server in a workspace, persistent entries included if asked',
        responses: { 200: { description: 'The servers', content: jsonBody(serversResponse) } },
      }),
      validate('query', stopAllQuery),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        await runtime.supervisor.stopAll({ withPersistent: c.req.valid('query').withPersistent ?? false, ...requestOrigin(c, deps.auth) })
        return c.json({ servers: viewsOf(c, runtime) })
      },
    )

    .get(
      '/:id',
      describeRoute({ tags: ['servers'], summary: 'One server', description: '`config` is the entry, beside its live `status`, `health` and `lastError`. `restartRequired: true` means the process still runs with older settings.', responses: { 200: { description: 'The server', content: jsonBody(serverResponse) }, 404: ERROR_RESPONSES[404] } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        const views = runtime.supervisor.views()
        const server = views.find(entry => entry.id === id)
        if (!server)
          throw unknownHere(c, id)
        return c.json({ server: readableView(c, runtime.id, server), dependencies: dependencyViews(server, views) })
      },
    )

    .get(
      '/:id/usage',
      describeRoute({
        tags: ['servers'],
        summary: 'Recorded CPU and memory, with the restarts and crashes in the same window',
        description: '`hours` is 1 to 168 (default 24). Readings are kept for 7 days in 5-minute buckets; a longer window merges buckets to about 400 points, and `bucketMs` says how wide each is. A span with no reading has no point, and a member that was never measured is absent. `events` are this server\'s `start`, `exit`, `crash`, `forced-restart` and `deploy` history events, the newest 400.',
        responses: { 200: { description: 'The history', content: jsonBody(serverUsageSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', usageHistoryQuery),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)

        const history = await runtime.usage.history(id, c.req.valid('query').hours ?? 24)
        const events: UsageEvent[] = runtime.history.all()
          .filter(event => event.serverId === id && event.ts >= history.from && USAGE_EVENTS.has(event.type))
          .slice(-USAGE_MAX_POINTS)
          .map(({ ts, type }) => ({ ts, type }))
        return c.json({ ...history, events })
      },
    )

    .get(
      '/:id/logs',
      describeRoute({ tags: ['servers'], summary: 'Buffered log lines from memory', description: '`limit` is 1 to 100000.', responses: { 200: { description: 'Lines', content: jsonBody(bufferedLogsResponseSchema) }, 404: ERROR_RESPONSES[404] } }),
      validate('query', bufferedLogsQuery),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)

        return c.json({ lines: runtime.supervisor.logLines(id, c.req.valid('query').limit) })
      },
    )

    .get(
      '/:id/stream',
      describeRoute({
        tags: ['servers'],
        summary: 'Server state and logs as server-sent events',
        description: 'Every frame carries an `id:` sequence. Reconnect with `Last-Event-ID` (or `?since=<seq>`) to replay buffered `log` frames after one current `server` snapshot.',
        responses: { 200: sseResponse('one `server` frame, then its last 200 `log` lines, then live frames'), 404: ERROR_RESPONSES[404] },
      }),
      validate('query', streamQuery),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)

        const since = resumePoint(c, c.req.valid('query').since)

        return serveEventStream(c, deps.auth, (send, resumeFrom) => {
          // Snapshots first, always; they are never replayed.
          const server = runtime.supervisor.views().find(entry => entry.id === id)
          send({ type: 'server', ts: Date.now(), workspaceId: runtime.id, serverId: id, server } as StreamFrame)
          // A fresh stream is seeded with buffered lines; a resume's replay already carries them.
          if (resumeFrom === null) {
            send({ type: 'log', ts: Date.now(), workspaceId: runtime.id, serverId: id, lines: runtime.supervisor.logLines(id, 200) } as StreamFrame)
            return deps.hub.subscribe(serverKey(runtime.id, id), send)
          }
          return deps.hub.subscribeFrom(serverKey(runtime.id, id), resumeFrom, send)
        }, { since, currentSeq: () => deps.hub.lastSeq })
      },
    )

    .post(
      '/:id/start',
      describeRoute({ tags: ['servers'], summary: 'Start a server', responses: { 200: { description: 'Result', content: jsonBody(actionResultSchema) }, 404: ERROR_RESPONSES[404], 409: { description: 'The entry cannot act right now' } } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if ((c.env as Record<symbol, unknown> | undefined)?.[INTERNAL_FREE_PORT] === true)
          await freeServerPort(runtime, id)
        const result = await runtime.supervisor.start(id, requestOrigin(c, deps.auth))
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    .post(
      '/:id/stop',
      describeRoute({ tags: ['servers'], summary: 'Stop a server', responses: { 200: { description: 'Result', content: jsonBody(actionResultSchema) }, 404: ERROR_RESPONSES[404], 409: { description: 'The entry cannot act right now' } } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const result = await runtime.supervisor.stop(c.req.valid('param').id, requestOrigin(c, deps.auth))
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    .post(
      '/:id/restart',
      describeRoute({ tags: ['servers'], summary: 'Restart a server', description: 'Answers once the restart began; read the server for its `status` and `health`.', responses: { 200: { description: 'Result', content: jsonBody(actionResultSchema) }, 404: ERROR_RESPONSES[404], 409: { description: 'The entry cannot act right now' } } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const result = await runtime.supervisor.restart(c.req.valid('param').id, requestOrigin(c, deps.auth))
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    .post(
      '/:id/clear-logs',
      describeRoute({ tags: ['servers'], summary: 'Forget the buffered log lines', responses: { 200: { description: 'Cleared', content: jsonBody(okResponseSchema) } } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        // An id that never existed must not answer `{"ok":true}`.
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)
        runtime.supervisor.clearLogs(id)
        return c.json({ ok: true })
      },
    )

    /**
     * The escape hatch for `port x is already in use`: it re-lists the listeners itself, so only the
     * process holding the port now is killed — never a quoted pid, never one this panel supervises.
     */
    .post(
      '/:id/free-port',
      describeRoute({
        tags: ['servers'],
        summary: 'Ask whatever holds this server\'s port to stop',
        description: 'A holder this panel supervises is refused.',
        responses: {
          200: { description: 'What was signalled', content: jsonBody(freePortResultSchema) },
          404: ERROR_RESPONSES[404],
          409: { description: 'Nothing to free, or the holder is supervised by this panel' },
        },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        return c.json(await freeServerPort(runtime, id))
      },
    )

    .patch(
      '/:id',
      describeRoute({ tags: ['servers'], summary: 'Edit a server', description: 'Send only the fields to change. Pass `?dryRun=true` to validate and return `previewId` without saving, then pass it as `?ifPreview=` to reject a stale edit with 409 STALE_PREVIEW. `restart`, `health` and `stop` merge key by key; every other field, `env`, `args` and `deploy` included, is replaced whole. `null` clears `label`, `port`, `onDemand`, `bootstrap`, `deploy`, `dump` and `load`, and keys inside those three groups. The change is saved and never restarts a running server: `GET` the server, and restart it when `restartRequired` is `true`.', responses: { 200: { description: 'The server', content: jsonBody(serverWriteResponseSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404], 409: ERROR_RESPONSES[409] } }),
      validate('query', editQuery),
      validate('param', idParam),
      validate('json', serverPatchSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { ifPreview, dryRun } = c.req.valid('query')
        if (dryRun === true && ifPreview !== undefined)
          throw new DetailedError('dryRun cannot be combined with ifPreview', { statusCode: 400, code: 'INVALID_INPUT' })
        try {
          const result = runtime.store.editServer(c.req.valid('param').id, c.req.valid('json'), { dryRun: dryRun === true, ifPreview })
          return c.json(dryRun === true ? { ...result, dryRun: true } : result)
        }
        catch (error) {
          if (error instanceof ConfigError) {
            // Branch on the code, not the message.
            const status = error.code === 'UNKNOWN_SERVER' ? 404 : 400
            throw configFailure(error, status === 404 ? 'UNKNOWN_SERVER' : 'INVALID_SERVER', status)
          }
          throw error
        }
      },
    )

    /** Run this entry's deploy steps, then restart it. Waits by default; `?wait=false` answers `202`. */
    .post(
      '/:id/deploy',
      describeRoute({
        tags: ['servers'],
        summary: 'Run the deploy steps, then restart (waits for the outcome by default)',
        description: 'Waits for the steps, up to their own `timeoutMs`; `?wait=false` answers `202` instead, for a client with a shorter limit (Node\'s `fetch` gives up after 5 minutes). `ok: true` means the steps ran, and `restart` says what followed: `{ outcome: "started" | "refused" | "skipped", error?, startedAt? }`. Started is not healthy yet: read the server. With `deploy.undo` steps the answer also waits until the new process is up; if it is not, the undo steps run, it is restarted and the answer is `409 DEPLOY_UNHEALTHY`.',
        responses: {
          200: { description: 'The steps ran; `restart` says what became of the restart', content: jsonBody(deployResultSchema) },
          202: { description: 'Started, with `?wait=false`; the outcome is in the log and history', content: jsonBody(okResponseSchema) },
          400: { description: 'The entry has no deploy steps (`NO_DEPLOY`)', content: ERROR_RESPONSES[400].content },
          404: ERROR_RESPONSES[404],
          409: { description: 'A step failed (`DEPLOY_FAILED`: `detail` names it, with its last lines), the new version did not come up and was undone (`DEPLOY_UNHEALTHY`: the message says how the undo went, and `detail` names an undo step that failed), or a deploy is already running (`DEPLOY_RUNNING`)', content: ERROR_RESPONSES[409].content },
        },
      }),
      validate('query', deployQuery),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)

        if (c.req.valid('query').wait === false) {
          // Not awaited: the answer is "accepted", and the log and history carry the outcome.
          void runtime.supervisor.deploy(id, requestOrigin(c, deps.auth)).catch((error: unknown) => logger.error(`the deploy for ${id} failed`, error))
          return c.json({ ok: true }, 202)
        }

        return c.json(await deployAndWait(runtime, id, requestOrigin(c, deps.auth)))
      },
    )

    /**
     * A server's secret environment: write-only. The values live in the workspace's `.secrets.json`,
     * never in the config, so nothing is echoed back. A name the entry's `secretEnv` does not declare
     * is refused, so a stale value from a former entry of the same id never reaches a child.
     */
    .put(
      '/:id/secrets',
      describeRoute({
        tags: ['servers'],
        summary: 'Set or clear a server\'s secret environment values (write-only)',
        description: 'The values go to the workspace secrets file (0600); nothing is echoed back. A name the entry\'s `secretEnv` does not declare is refused; `declare: true` adds it in the same step. The view reports `secretEnvSet` (names only).',
        responses: { 200: { description: 'Written', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', serverSecretsSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        writeServerSecrets(runtime, c.req.valid('param').id, c.req.valid('json'))
        return c.json({ ok: true })
      },
    )

    .post(
      '/:id/snooze',
      describeRoute({
        tags: ['servers'],
        summary: 'Silence a server\'s alerts for a while',
        description: 'Trouble that still stands when the snooze ends is told then. Set pauseRecovery to also defer crash retries and health restarts. Asking again replaces both settings.',
        responses: { 200: { description: 'Silenced', content: jsonBody(snoozedResponse) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', snoozeSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)
        const until = Date.now() + c.req.valid('json').minutes * 60_000
        runtime.notifications.snooze(id, until, c.req.valid('json').pauseRecovery)
        return c.json({ ok: true, until })
      },
    )

    .delete(
      '/:id/snooze',
      describeRoute({
        tags: ['servers'],
        summary: 'Let a server\'s alerts through again',
        responses: { 200: { description: 'Heard again', content: jsonBody(okResponseSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)
        runtime.notifications.resume(id)
        return c.json({ ok: true })
      },
    )

    .put(
      '/:id/deploy-hook',
      describeRoute({
        tags: ['servers'],
        summary: 'Set up a push webhook that deploys this server, or replace its secret',
        description: 'Paste `path`, behind an address the Git host can reach, and `secret` into the repository\'s webhook settings. The secret is in this answer only; asking again replaces it, and the old one stops working.',
        responses: { 200: { description: 'The webhook', content: jsonBody(deployHookSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        const config = runtime.store.getServer(id)
        if (!config)
          throw unknownHere(c, id)
        if (config.deploy == null)
          throw new DetailedError(`server "${id}" has no deploy steps`, { statusCode: 400, code: 'NO_DEPLOY' })
        const secret = `hhk_${randomBytes(32).toString('base64url')}`
        runtime.secrets.setDeployHook(id, secret)
        return c.json({ path: `/_hook/deploy/${encodeURIComponent(runtime.id)}/${encodeURIComponent(id)}`, secret })
      },
    )

    .delete(
      '/:id/deploy-hook',
      describeRoute({
        tags: ['servers'],
        summary: 'End this server\'s push webhook',
        responses: { 200: { description: 'Ended', content: jsonBody(okResponseSchema) }, 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownHere(c, id)
        runtime.secrets.setDeployHook(id, null)
        return c.json({ ok: true })
      },
    )

    .delete(
      '/:id',
      describeRoute({
        tags: ['servers'],
        summary: 'Stop and remove a server',
        description: 'The entry is removed only once its process is stopped; a stop that fails answers `409` with the lifecycle result, and the entry stays.',
        responses: {
          200: { description: 'Removed', content: jsonBody(okResponseSchema) },
          404: ERROR_RESPONSES[404],
          409: { description: 'The stop failed (`code` names why, as for `POST /stop`), or the config file was edited on disk (`CONFIG_CHANGED_ON_DISK`)', content: jsonBody(actionResultSchema) },
        },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        const { id } = c.req.valid('param')
        const stopped = await runtime.supervisor.stop(id, requestOrigin(c, deps.auth))
        // An entry the supervisor does not know (never synced) has nothing to stop; the store decides 404.
        if (!stopped.ok && statusForAction(stopped) !== 404)
          return c.json(actionAnswer(stopped), 409)
        try {
          runtime.store.removeServer(id)
        }
        catch (error) {
          if (error instanceof ConfigError)
            throw error.code === 'UNKNOWN_SERVER' ? unknownServerError(id) : configFailure(error, 'INVALID_SERVER')
          throw error
        }
        return c.json({ ok: true })
      },
    )
}
