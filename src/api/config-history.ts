/**
 * What changed in the config files, and undoing one change. `/config-history` is one workspace's,
 * `/settings/history` the panel-wide settings'.
 */
import type { Context } from 'hono'
import type { AppSelf } from '#src/api/mcp'
import type { AppDeps } from '#src/app'
import type { ConfigChangeLog, ConfigChangeRecord, ConfigDiff } from '#src/config/change-log'
import type { AuthIdentity } from '#src/services/auth'
import type { UndoCall } from '#src/services/config-undo'
import type { WorkspaceRuntime } from '#src/services/panel'
import type { ConfigChange, ConfigFileKind, ConfigUndone, ServerConfig } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { asChangeOf, splitReordered, undoDiffs } from '#src/config/change-log'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { workspaceOf, workspaceQuerySchema } from '#src/helpers/workspace'
import { guardIdentity, INTERNAL_IDENTITY, INTERNAL_ORIGIN, requestOrigin } from '#src/middleware/auth'
import { undoCalls, undoSteps } from '#src/services/config-undo'
import { configHistorySchema, configUndoneSchema } from '#src/shared/contracts'
import { secretLookingEnv } from '#src/shared/env-secrets'
import { lazy } from '#src/shared/lazy'
import { maskSecretArgs, maskSecretText, SECRET_MASK } from '#src/shared/secret-text'
import { isRecord } from '#src/shared/shape'

const changeParam = lazy(() => type({ id: 'string >= 1' }))

/** Where a log's changes live now: each file's current content, by kind. */
type Files = Partial<Record<ConfigFileKind, () => Record<string, unknown>>>

/** The live config shows such a value; a history would go on showing it after it was moved out. */
function masked(value: unknown, path: readonly string[] = []): unknown {
  const name = path.at(-1)
  // A webhook's: one often carries a bearer token.
  if (name === 'headers' && typeof value === 'string' && value !== '')
    return SECRET_MASK
  if (typeof value === 'string' && name !== undefined && ['env', 'dataEnvs'].includes(path.at(-2)!) && secretLookingEnv({ [name]: value }).length > 0)
    return SECRET_MASK
  // A chat webhook's address is its credential.
  if (typeof value === 'string' && name === 'url' && path.includes('destinations'))
    return value === '' ? value : `${URL.canParse(value) ? `${new URL(value).origin}/` : ''}${SECRET_MASK}`
  if (typeof value === 'string')
    return maskSecretText(value)
  if (Array.isArray(value))
    return value.every(entry => typeof entry === 'string') ? maskSecretArgs(value) : value.map(entry => masked(entry, name === 'destinations' ? path : []))
  return isRecord(value) ? Object.fromEntries(Object.entries(value).map(([key, inner]) => [key, masked(inner, [...path, key])])) : value
}

function list(log: ConfigChangeLog, files: Files): ConfigChange[] {
  const now = Object.fromEntries(Object.entries(files).map(([kind, content]) => [kind, content()]))
  return log.all().filter(record => now[record.file] !== undefined).reverse().map(({ diffs, ...record }) => {
    const effective = splitReordered(diffs)
    return {
      ...record,
      ...(diffs.some(diff => diff.path.length === 1 && ['servers', 'jobs'].includes(diff.path[0]!))
        ? { affectedPaths: effective.map(diff => diff.path.join('.')) }
        : {}),
      changes: diffs.map(diff => ({
        path: diff.path.join('.'),
        ...('before' in diff ? { before: masked(diff.before, diff.path) } : {}),
        ...('after' in diff ? { after: masked(diff.after, diff.path) } : {}),
      })),
      changedSince: undoDiffs(now[record.file], effective).conflicts.map(path => path.join('.')),
    }
  })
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
    // For the address the panel moves to. A bearer client's would be refused: the inner call shows no bearer header.
    const origin = identity.method === 'token' ? undefined : c.req.header('origin')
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

    const names = (diffs: readonly ConfigDiff[]): string => diffs.map(diff => diff.path.join('.')).join(', ')
    /** Against the content of this moment: a call can wait for a server to stop, and others save meanwhile. */
    const callsFor = (diffs: ConfigDiff[]): UndoCall[] => {
      const current = content()
      const { next, conflicts } = undoDiffs(current, diffs)
      if (conflicts.length > 0) {
        const paths = conflicts.map(path => path.join('.'))
        throw new DetailedError(`${paths.join(', ')} changed again since — undo the later change first, or edit it yourself`, { statusCode: 409, code: 'CHANGED_SINCE', detail: { paths } })
      }
      return undoCalls(record.file, current, next as Record<string, unknown>)
    }

    const diffs = splitReordered(record.diffs)
    callsFor(diffs)
    const steps = undoSteps(record.file, diffs)
    // An order of entries, a key this release does not know, or a value that is the default anyway: no route sets those.
    const idle = diffs.filter(diff => callsFor([diff]).length === 0)
    const useful = steps.filter(step => callsFor(step).length > 0)
    if (useful.length === 0)
      throw new DetailedError(`undoing ${names(record.diffs)} would change nothing the panel does: it is the default anyway, an order of entries, or a key this release does not use — edit the file to change it`, { statusCode: 409, code: 'NOTHING_TO_UNDO' })

    const undone: ConfigUndone = { ok: true, warnings: idle.length === 0 ? [] : [`left as it is, because it makes no difference to the panel: ${names(idle)}`] }
    const reordered = record.diffs.filter(diff => !diffs.includes(diff))
    if (reordered.length > 0)
      undone.warnings.push(`the order was not put back: ${names(reordered)}`)
    const done: ConfigDiff[] = []
    await asChangeOf(requestOrigin(c, deps.auth), async () => {
      for (const step of useful) {
        try {
          for (const next of callsFor(step)) {
            const answer = await call(c, next, runtime?.id)
            if (typeof answer.applyError === 'string')
              undone.warnings.push(`saved, but the reverse proxy did not apply it: ${answer.applyError}`)
            if (answer.rebinding === true)
              undone.move = { rebinding: true, targetUrl: answer.targetUrl as string | null, control: { url: (answer.control as { url: string }).url } }
          }
          done.push(...step)
        }
        catch (error) {
          // What was undone before a refusal stays, and is listed as changes of its own.
          if (done.length > 0 && error instanceof Error)
            error.message = `${error.message} (already taken back: ${names(done)})`
          throw error
        }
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
      409: { description: 'The same setting changed again since (`CHANGED_SINCE`; `detail.paths`), or it set nothing the panel uses (`NOTHING_TO_UNDO`)' },
    },
  }
  const undoDescription = 'Takes back only what that change set; later changes to anything else stay. It runs the matching routes as you, so their scopes and refusals apply. Undoing an added server stops and removes it; secret values are never kept, so a brought-back entry needs them set again, and it goes to the end of the list. The undo is a change of its own, which can be undone.'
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
