/**
 * What changed in the config files, and undoing one change. `/config-history` is one workspace's,
 * `/settings/history` the panel-wide settings'.
 */
import type { Context } from 'hono'
import type { AppSelf } from '#src/api/mcp'
import type { AppDeps } from '#src/app'
import type { ConfigChangeLog, ConfigChangeRecord } from '#src/config/change-log'
import type { AuthIdentity } from '#src/services/auth'
import type { UndoCall } from '#src/services/config-undo'
import type { WorkspaceRuntime } from '#src/services/panel'
import type { ConfigChange, ConfigFileKind, ConfigUndone, ServerConfig } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { asChangeOf, undoDiffs } from '#src/config/change-log'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { workspaceOf, workspaceQuerySchema } from '#src/helpers/workspace'
import { guardIdentity, INTERNAL_IDENTITY, INTERNAL_ORIGIN, requestOrigin } from '#src/middleware/auth'
import { undoCalls } from '#src/services/config-undo'
import { configHistorySchema, configUndoneSchema } from '#src/shared/contracts'
import { secretLookingEnv } from '#src/shared/env-secrets'
import { lazy } from '#src/shared/lazy'
import { isRecord } from '#src/shared/shape'

const changeParam = lazy(() => type({ id: 'string >= 1' }))

/** Where a log's changes live now: each file's current content, by kind. */
type Files = Partial<Record<ConfigFileKind, () => Record<string, unknown>>>

const MASK = '••••••'

/** The live config shows such a value; a history would go on showing it after it was moved out. */
function masked(value: unknown, path: readonly string[] = []): unknown {
  const name = path.at(-1)
  if (typeof value === 'string' && name !== undefined && path.at(-2) === 'env' && secretLookingEnv({ [name]: value }).length > 0)
    return MASK
  if (Array.isArray(value))
    return value.map(entry => masked(entry, []))
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, masked(inner, [...path, key])])) : value
}

function list(log: ConfigChangeLog, files: Files): ConfigChange[] {
  const now = Object.fromEntries(Object.entries(files).map(([kind, content]) => [kind, content()]))
  return log.all().filter(record => now[record.file] !== undefined).reverse().map(({ diffs, ...record }) => ({
    ...record,
    changes: diffs.map(diff => ({
      path: diff.path.join('.'),
      ...('before' in diff ? { before: masked(diff.before, diff.path) } : {}),
      ...('after' in diff ? { after: masked(diff.after, diff.path) } : {}),
    })),
    changedSince: undoDiffs(now[record.file], diffs).conflicts.map(path => path.join('.')),
  }))
}

export function createConfigHistoryRoute(deps: AppDeps, self: AppSelf) {
  /** One of the panel's own routes, as this caller. */
  const call = async (c: Context, { method, path, body }: UndoCall, workspace: string | undefined): Promise<Record<string, unknown>> => {
    // Without a credential the guard let this machine in; the inner request has no peer address to show that.
    const outer = guardIdentity(c)
    const identity: AuthIdentity = outer?.authenticated === true ? outer : { authenticated: true, method: null, session: null }
    const url = new URL(path, c.req.url)
    if (workspace !== undefined)
      url.searchParams.set('workspace', workspace)
    const origin = c.req.header('origin')
    const response = await self.request!(url.href, {
      method,
      headers: { 'host': c.req.header('host') ?? url.host, 'content-type': 'application/json', ...(origin === undefined ? {} : { origin }) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }, { [INTERNAL_IDENTITY]: identity, [INTERNAL_ORIGIN]: requestOrigin(c, deps.auth) })
    const answer = await response.json() as Record<string, unknown>
    if (!response.ok)
      throw new DetailedError(String(answer.message ?? answer.error), { statusCode: response.status, code: String(answer.code), detail: answer.detail })
    return answer
  }

  const undo = async (c: Context, log: ConfigChangeLog, files: Files, runtime?: WorkspaceRuntime): Promise<ConfigUndone> => {
    const id = (c.req.valid as (target: 'param') => { id: string })('param').id
    const record: ConfigChangeRecord | undefined = log.all().find(entry => entry.id === id)
    const content = record === undefined ? undefined : files[record.file]
    if (record === undefined || content === undefined)
      throw new DetailedError(`no config change has the id "${id}" — only the last 200 are kept`, { statusCode: 404, code: 'UNKNOWN_CHANGE' })

    const current = content()
    const { next, conflicts } = undoDiffs(current, record.diffs)
    if (conflicts.length > 0) {
      const paths = conflicts.map(path => path.join('.'))
      throw new DetailedError(`${paths.join(', ')} changed again since — undo the later change first, or edit it yourself`, { statusCode: 409, code: 'CHANGED_SINCE', detail: { paths } })
    }

    const undone: ConfigUndone = { ok: true, warnings: [] }
    const done: UndoCall[] = []
    await asChangeOf(requestOrigin(c, deps.auth), async () => {
      for (const step of undoCalls(record.file, current, next as Record<string, unknown>)) {
        let answer: Record<string, unknown>
        try {
          answer = await call(c, step, runtime?.id)
        }
        catch (error) {
          // A change over several entries stops at the first refusal; what was undone is listed as its own change.
          if (done.length > 0 && error instanceof Error)
            error.message = `${error.message} (undone before that: ${done.map(({ path }) => path.replace('/api/', '')).join(', ')})`
          throw error
        }
        done.push(step)
        if (typeof answer.applyError === 'string')
          undone.warnings.push(`saved, but the reverse proxy did not apply it: ${answer.applyError}`)
        if (answer.rebinding === true)
          undone.move = { rebinding: true, targetUrl: answer.targetUrl as string | null, control: { url: (answer.control as { url: string }).url } }
      }
    }, record.id)
    if (runtime !== undefined)
      undone.warnings.push(...missingSecrets(runtime, record))
    return undone
  }

  const docs = {
    list: {
      200: { description: 'The changes, newest first', get content() { return jsonBody(configHistorySchema) } },
    },
    undo: {
      200: { description: 'Undone', get content() { return jsonBody(configUndoneSchema) } },
      400: ERROR_RESPONSES[400],
      404: { description: 'No such change (`UNKNOWN_CHANGE`)' },
      409: { description: 'The same setting changed again since (`CHANGED_SINCE`; `detail.paths`)' },
    },
  }
  const undoDescription = 'Takes back only what that change set; later changes to anything else stay. It runs the matching routes as you, so their scopes and refusals apply. Undoing an added server stops and removes it; secret values are never kept, so a brought-back entry needs them set again. The undo is a change of its own, which can be undone.'
  const workspaceFiles = (runtime: WorkspaceRuntime): Files => ({
    servers: () => runtime.store.raw.servers,
    settings: () => runtime.store.raw.settings,
    jobs: () => runtime.jobs.config.document,
  })
  const panelFiles: Files = { panel: () => deps.panel.settings.rawConfig }

  return appFactory.createApp()
    .get('/config-history', describeRoute({
      tags: ['workspaces'],
      summary: 'What changed in one workspace\'s servers, jobs and settings, newest first',
      description: 'The last 200 changes, hand edits made while the panel runs included. `changedSince` names what was edited again, which an undo would discard.',
      responses: docs.list,
    }), validate('query', workspaceQuerySchema), (c) => {
      const runtime = workspaceOf(c, deps)
      return c.json({ changes: list(runtime.store.changeLog, workspaceFiles(runtime)) })
    })
    .post('/config-history/:id/undo', describeRoute({
      tags: ['workspaces'],
      summary: 'Undo one change to a workspace\'s servers, jobs or settings',
      description: undoDescription,
      responses: docs.undo,
    }), validate('query', workspaceQuerySchema), validate('param', changeParam), async (c) => {
      const runtime = workspaceOf(c, deps)
      return c.json(await undo(c, runtime.store.changeLog, workspaceFiles(runtime), runtime))
    })
    .get('/settings/history', describeRoute({
      tags: ['panel'],
      summary: 'What changed in the panel-wide settings and the reverse proxy, newest first',
      responses: docs.list,
    }), c => c.json({ changes: list(deps.panel.settings.changeLog, panelFiles) }))
    .post('/settings/history/:id/undo', describeRoute({
      tags: ['panel'],
      summary: 'Undo one change to the panel-wide settings or the reverse proxy',
      description: undoDescription,
      responses: docs.undo,
    }), validate('param', changeParam), async c => c.json(await undo(c, deps.panel.settings.changeLog, panelFiles)))
}

/** Removing an entry deleted its secret values, and bringing it back cannot return them. */
function missingSecrets(runtime: WorkspaceRuntime, record: ConfigChangeRecord): string[] {
  const back = record.diffs.filter(diff => diff.path.length === 2 && diff.before !== undefined && diff.after === undefined).map(diff => diff.before as ServerConfig)
  return back.flatMap((entry) => {
    const stored = record.file === 'jobs' ? Object.keys(runtime.secrets.jobEnv(entry.id)) : runtime.secrets.serverEnvNames(entry.id)
    const missing = (entry.secretEnv ?? []).filter(name => !stored.includes(name))
    return missing.length === 0 ? [] : [`set the secret values of ${entry.id} again: ${missing.join(', ')}`]
  })
}
