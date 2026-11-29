import type { AppDeps } from '#src/app'
import type { StreamFrame } from '#src/helpers/event-stream'
import type { ServerConfig } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { ConfigError } from '#src/config/store'
import { actionAnswer, actionCode, statusForAction, unknownServerError } from '#src/helpers/action-result'
import { configFailure } from '#src/helpers/error'
import { resumePoint, serveEventStream } from '#src/helpers/event-stream'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { ERROR_RESPONSES, jsonBody, sseResponse } from '#src/helpers/openapi'
import { addServerEntry, serverWarnings } from '#src/helpers/server-create'
import { validate } from '#src/helpers/validator'
import { requireWorkspace, workspaceQuerySchema } from '#src/helpers/workspace'
import { requestActor } from '#src/middleware/auth'
import { serverKey } from '#src/services/events'
import { actionResultSchema, bufferedLogsResponseSchema, freePortResultSchema, logQuerySchema, okResponseSchema, serverCreateSchema, serverPatchSchema, serverSecretsSchema, serverViewSchema, serverWriteResponseSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { booleanParam, integerParam } from '#src/shared/query-params'

const idParam = lazy(() => type({ id: 'string >= 1' }))
const serverResponse = lazy(() => type({ server: serverViewSchema }))
const serversResponse = lazy(() => type({ servers: serverViewSchema.array() }))
/** A write answers the stored `ServerConfig`, not a view. */
// `serverSchema` rejects undeclared keys at every depth (it validates writes); an answer must not,
// or a generated client refuses the next field a newer panel adds.
const storedServerResponse = lazy(() => serverWriteResponseSchema)
/** `?wait=false` answers at once; omitted means wait for the outcome, which is what a script wants. */
const deployQuery = lazy(() => type({ 'wait?': booleanParam }).merge(workspaceQuerySchema))
const deployResultSchema = lazy(() => type({ ok: 'boolean' }))
const bufferedLogsQuery = lazy(() => logQuerySchema.merge(workspaceQuerySchema))
/** The stream route's query: the workspace, plus `?since=<seq>` for a `fetch`-based reader. */
const streamQuery = lazy(() => type({
  'since?': integerParam(0, 9_999_999_999_999),
}).merge(workspaceQuerySchema))
/** A create or `PUT` answer, with `warnings` when the entry cannot start (omitted when none). */
function withWarnings(answer: { server: ServerConfig }): { server: ServerConfig, warnings?: string[] } {
  const warnings = serverWarnings(answer.server)
  return warnings.length === 0 ? answer : { ...answer, warnings }
}
/** `stop-all`'s own query: the workspace (as the merge argument, to stay strict), plus `withPersistent`. */
const stopAllQuery = lazy(() => type({ 'withPersistent?': booleanParam }).merge(workspaceQuerySchema))

export function createServersRoute(deps: AppDeps) {
  return appFactory.createApp()
    .get(
      '/',
      describeRoute({
        tags: ['servers'],
        summary: 'Every supervised server in one workspace, with its live state',
        responses: { 200: { description: 'The servers', content: jsonBody(serversResponse) } },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        return c.json({ servers: runtime.supervisor.views() })
      },
    )

    .post(
      '/',
      describeRoute({
        tags: ['servers'],
        summary: 'Add a server to a workspace',
        responses: {
          201: { description: 'Created. An `autostart` entry is not started: autostart applies when the panel starts — start it with `POST /api/servers/{id}/start`', content: jsonBody(storedServerResponse) },
          400: ERROR_RESPONSES[400],
          409: { description: 'An entry with this id already exists (`SERVER_EXISTS`), or the config file was edited on disk since the panel read it (`CONFIG_CHANGED_ON_DISK`)', content: ERROR_RESPONSES[409].content },
        },
      }),
      validate('query', workspaceQuerySchema),
      validate('json', serverCreateSchema),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const server = addServerEntry(runtime.store, c.req.valid('json'))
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
        responses: {
          200: { description: 'Replaced', content: jsonBody(storedServerResponse) },
          201: { description: 'Created', content: jsonBody(storedServerResponse) },
          400: ERROR_RESPONSES[400],
          409: ERROR_RESPONSES[409],
        },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', serverCreateSchema),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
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
          if (error instanceof ConfigError)
            throw configFailure(error, 'INVALID_SERVER')
          throw error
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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const id = c.req.valid('param').id
        const result = await runtime.supervisor.stopOrphan(id)
        if (!result.ok) {
          // 404 when nothing is running under that id; 409 when a process refused to die.
          const survived = result.error?.includes('survived the stop') === true
          throw new DetailedError(result.error ?? `could not stop the orphaned process "${id}"`, {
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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        // The caller's actor, never `boot`: history says who brought these up.
        await runtime.supervisor.startAll({ actor: requestActor(c, deps.auth) })
        return c.json({ servers: runtime.supervisor.views() })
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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        await runtime.supervisor.stopAll({ withPersistent: c.req.valid('query').withPersistent ?? false })
        return c.json({ servers: runtime.supervisor.views() })
      },
    )

    .get(
      '/:id',
      describeRoute({ tags: ['servers'], summary: 'One server', responses: { 200: { description: 'The server', content: jsonBody(serverResponse) }, 404: ERROR_RESPONSES[404] } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        const server = runtime.supervisor.views().find(entry => entry.id === id)
        if (!server)
          throw unknownServerError(id)
        return c.json({ server })
      },
    )

    .get(
      '/:id/logs',
      describeRoute({ tags: ['servers'], summary: 'Buffered log lines from memory', responses: { 200: { description: 'Lines', content: jsonBody(bufferedLogsResponseSchema) }, 404: ERROR_RESPONSES[404] } }),
      validate('query', bufferedLogsQuery),
      validate('param', idParam),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)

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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)

        const since = resumePoint(c, c.req.valid('query').since)

        return serveEventStream(c, deps.auth, (send, resumeFrom) => {
          // Snapshots first, always; they are never replayed.
          const server = runtime.supervisor.views().find(entry => entry.id === id)
          send({ type: 'server', ts: Date.now(), workspaceId: runtime.id, serverId: id, server } as StreamFrame)
          // A fresh stream is seeded with buffered lines; a resume's replay already carries them.
          if (resumeFrom === null)
            send({ type: 'log', ts: Date.now(), workspaceId: runtime.id, serverId: id, lines: runtime.supervisor.logLines(id, 200) } as StreamFrame)

          if (resumeFrom === null)
            return deps.hub.subscribe(serverKey(runtime.id, id), send)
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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const result = await runtime.supervisor.start(c.req.valid('param').id, { actor: requestActor(c, deps.auth) })
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    .post(
      '/:id/stop',
      describeRoute({ tags: ['servers'], summary: 'Stop a server', responses: { 200: { description: 'Result', content: jsonBody(actionResultSchema) }, 404: ERROR_RESPONSES[404], 409: { description: 'The entry cannot act right now' } } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const result = await runtime.supervisor.stop(c.req.valid('param').id, { actor: requestActor(c, deps.auth) })
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    .post(
      '/:id/restart',
      describeRoute({ tags: ['servers'], summary: 'Restart a server', responses: { 200: { description: 'Result', content: jsonBody(actionResultSchema) }, 404: ERROR_RESPONSES[404], 409: { description: 'The entry cannot act right now' } } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const result = await runtime.supervisor.restart(c.req.valid('param').id, { actor: requestActor(c, deps.auth) })
        return c.json(actionAnswer(result), statusForAction(result))
      },
    )

    .post(
      '/:id/clear-logs',
      describeRoute({ tags: ['servers'], summary: 'Forget the buffered log lines', responses: { 200: { description: 'Cleared', content: jsonBody(okResponseSchema) } } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        // An id that never existed must not answer `{"ok":true}`.
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)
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
        responses: {
          200: { description: 'What was signalled', content: jsonBody(freePortResultSchema) },
          404: ERROR_RESPONSES[404],
          409: { description: 'Nothing to free, or the holder is supervised by this panel' },
        },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      async (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        const result = await runtime.supervisor.freePort(id)
        if (!result.ok) {
          // `UNKNOWN_SERVER` for a missing id; every other refusal is about the port.
          throw new DetailedError(result.error ?? `could not free the port for "${id}"`, {
            statusCode: statusForAction(result),
            code: actionCode(result) === 'UNKNOWN_SERVER' ? 'UNKNOWN_SERVER' : 'FREE_PORT_FAILED',
          })
        }
        return c.json(result)
      },
    )

    .patch(
      '/:id',
      describeRoute({ tags: ['servers'], summary: 'Edit a server', responses: { 200: { description: 'The server', content: jsonBody(storedServerResponse) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404], 409: ERROR_RESPONSES[409] } }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', serverPatchSchema),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        try {
          return c.json({ server: runtime.store.updateServer(c.req.valid('param').id, c.req.valid('json')) })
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
        responses: {
          200: { description: 'Deployed', content: jsonBody(deployResultSchema) },
          202: { description: 'Started, with `?wait=false`; the outcome is in the log and history', content: jsonBody(okResponseSchema) },
          400: { description: 'The entry has no deploy steps (`NO_DEPLOY`)', content: ERROR_RESPONSES[400].content },
          404: ERROR_RESPONSES[404],
          409: { description: 'A deploy is already running for this entry (`DEPLOY_RUNNING`)', content: ERROR_RESPONSES[409].content },
        },
      }),
      validate('query', deployQuery),
      validate('param', idParam),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        if (!runtime.store.getServer(id))
          throw unknownServerError(id)

        const waiting = c.req.valid('query').wait
        if (waiting === false) {
          // Not awaited: the answer is "accepted", and the log and history carry the outcome.
          void runtime.supervisor.deploy(id).catch((error: unknown) => logger.error(`the deploy for ${id} failed`, error))
          return c.json({ ok: true }, 202)
        }

        return (async () => {
          const result = await runtime.supervisor.deploy(id)
          if (result.ok)
            return c.json({ ok: true })
          // The three refusals name themselves, so a script branches on the code and not the English.
          const status = result.code === 'UNKNOWN_SERVER' ? 404 : result.code === 'NO_DEPLOY' ? 400 : 409
          throw new DetailedError(result.error ?? 'the deploy failed', { statusCode: status, code: result.code ?? 'DEPLOY_FAILED' })
        })()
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
        description: 'The values go to the workspace secrets file (0600); nothing is echoed back. Declare each name in the entry\'s `secretEnv` first — a name the entry does not declare is refused. The view reports `secretEnvSet` (names only).',
        responses: { 200: { description: 'Written', content: jsonBody(okResponseSchema) }, 400: ERROR_RESPONSES[400], 404: ERROR_RESPONSES[404] },
      }),
      validate('query', workspaceQuerySchema),
      validate('param', idParam),
      validate('json', serverSecretsSchema),
      (c) => {
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        const entry = runtime.store.getServer(id)
        if (!entry)
          throw unknownServerError(id)

        const body = c.req.valid('json')
        const declared = new Set(entry.secretEnv)
        const writing = Object.keys(body.set ?? {})
        const undeclared = writing.filter(name => !declared.has(name))
        if (undeclared.length > 0) {
          throw new DetailedError(
            `${undeclared.map(name => `"${name}"`).join(', ')} ${undeclared.length === 1 ? 'is' : 'are'} not declared in this server's secretEnv — add ${undeclared.length === 1 ? 'the name' : 'the names'} to the entry first`,
            { statusCode: 400, code: 'INVALID_INPUT', detail: [{ path: 'set', message: `declare ${undeclared.join(', ')} in secretEnv` }] },
          )
        }

        const clearing = body.unset ?? []
        if (clearing.length > 0)
          runtime.secrets.unsetServerEnv(id, clearing)
        if (writing.length > 0) {
          // A merge over what is stored: `unset` and `set` in one call is a replace a form can do.
          const next = { ...runtime.secrets.serverEnv(id) }
          for (const [name, value] of Object.entries(body.set ?? {}))
            next[name] = value
          runtime.secrets.setServerEnv(id, next)
        }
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
        const runtime = requireWorkspace(deps.panel.requireWorkspace.bind(deps.panel), c.req.valid('query').workspace)
        const { id } = c.req.valid('param')
        const stopped = await runtime.supervisor.stop(id, { actor: requestActor(c, deps.auth) })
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
