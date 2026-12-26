import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { ProxyConfig, ProxyPatch, ProxyRoute, ProxyRoutePatch } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { applyPatch, PROXY_MERGE_KEYS } from '#src/config/patch'
import { configFailure } from '#src/helpers/error'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { routesTag } from '#src/helpers/routes-tag'
import { validate } from '#src/helpers/validator'
import { workspaceLimit } from '#src/helpers/workspace'
import { checkProxyExposure } from '#src/services/exposure'
import { narrowProxyFor } from '#src/services/state'
import {
  proxyCertificateUploadSchema,
  proxyConfigSchema,
  proxyEngineInstallSchema,
  proxyPatchSchema,
  proxyRouteChangeSchema,
  proxyRoutePatchSchema,
  proxyRouteSchema,
  proxyViewSchema,
} from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'
import { lazy } from '#src/shared/lazy'
import { routeKey } from '#src/shared/proxy-form'
import { validateProxyConfig } from '#src/shared/proxy-validate'

const patchQuery = lazy(() => type({ 'ifRoutes?': 'string' }).onUndeclaredKey('reject'))
const certificateParam = lazy(() => type({ id: '/^[a-z0-9][a-z0-9_-]*$/' }))

/** The patch, merged into the live config as the store will, so what is validated is what is committed. */
function candidateConfig(current: ProxyConfig, patch: Record<string, unknown>): ProxyConfig {
  const merged: Record<string, unknown> = { ...current }
  applyPatch(merged, patch, PROXY_MERGE_KEYS)
  const parsed = proxyConfigSchema(merged)
  if (parsed instanceof type.errors)
    throw new DetailedError(parsed.summary, { statusCode: 400, code: 'INVALID_PROXY' })
  return parsed
}

/**
 * Rows from a client that does not know `access` leave it out, and saving them as sent would open a guarded
 * app. So a stored rule stays until it is `null`.
 */
function keepAccess(current: ProxyRoute[], sent: NonNullable<ProxyPatch['routes']>): ProxyRoutePatch[] {
  return sent.map(({ access, ...route }) => {
    if (access !== undefined)
      return access === null ? route : { ...route, access }
    const stored = current.find(entry => entry.id === route.id) ?? current.find(entry => routeKey(entry) === routeKey({ host: route.host, path: route.path ?? '' }))
    return stored?.access === undefined ? route : { ...route, access: stored.access }
  })
}

/** Key-order-independent equality for two stored routes. */
function sameRoute(a: unknown, b: ProxyRoute): boolean {
  const parsed = proxyRouteSchema(a)
  if (parsed instanceof type.errors)
    return false
  const canonical = (route: Record<string, unknown>): string => JSON.stringify(Object.keys(route).sort().map(key => [key, route[key]]))
  return canonical(parsed) === canonical(b)
}

/**
 * The route table a workspace-limited account's patch stands for. It owns the rows naming one of its
 * workspaces; any other row — another workspace's, or a `panel`/`external` one naming none — is kept
 * exactly where it is. Its own rows fill its rows' places in the order it sent them, and extra rows
 * go at the end. A row it cannot own may come back only unchanged (the narrowed view lists the
 * workspace-less ones), so a limited credential can neither rewrite nor publish the panel.
 */
function limitedRoutes(current: ProxyRoute[], sent: NonNullable<ProxyPatch['routes']>, limit: string[]): NonNullable<ProxyPatch['routes']> {
  const owns = (workspace: string | undefined): boolean => workspace !== undefined && workspace.length > 0 && limit.includes(workspace)
  const foreign = sent.filter(route => !owns(route.workspace)
    && !current.some(stored => stored.id === route.id && !owns(stored.workspace) && sameRoute(route, stored)))
  if (foreign.length > 0) {
    throw new DetailedError(
      `this account is limited to ${limit.join(', ')} — ${foreign.map(route => `"${route.id}"`).join(', ')} would act on a route outside it`,
      { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: limit } },
    )
  }
  const queue = sent.filter(route => owns(route.workspace))
  const merged: NonNullable<ProxyPatch['routes']> = []
  for (const stored of current) {
    if (!owns(stored.workspace))
      merged.push(stored)
    else if (queue.length > 0)
      merged.push(queue.shift()!)
  }
  merged.push(...queue)
  return merged
}

/**
 * The reverse proxy is panel-wide: one engine, one route table, one set of ports. Routes name the
 * workspace of the entry they point at.
 */
export function createProxyRoute(deps: AppDeps) {
  const proxy = () => deps.proxy
  /** The view, narrowed to what the credential may act on — writes answer it too. */
  const answer = (c: Context, applyError: string | null = null, status: 200 | 201 = 200) => {
    const view = narrowProxyFor(proxy().view(), workspaceLimit(c))
    return c.json(applyError === null ? view : { ...view, applyError }, status)
  }

  const inWorkspace = <T extends ProxyRoutePatch>(route: T): T =>
    (route.target ?? 'server') === 'server' && !route.workspace ? { ...route, workspace: deps.panel.defaultId() } : route

  /** Everything that has to hold before a change is written to disk. */
  const guard = (candidate: ProxyConfig): void => {
    const checked = validateProxyConfig(candidate, (ref, workspaceId) => proxy().checkDnsAccount(ref, workspaceId))
    // The engine drops an unroutable route rather than refusing the table, so a save is where it is refused.
    const problems = checked.length > 0 || !candidate.enabled ? checked : proxy().routeProblems(candidate)
    if (problems.length > 0)
      throw new DetailedError(`invalid reverse proxy configuration: ${problems.join('; ')}`, { statusCode: 400, code: 'INVALID_PROXY', detail: problems })

    const exposure = checkProxyExposure(candidate, deps.panel.settings.control.auth.enabled, deps.auth.passwordSet, deps.auth.usingDefaultPassword, [deps.controlServer.endpoint.port, deps.panel.settings.control.port])
    if (exposure !== null)
      throw new DetailedError(exposure, { statusCode: 400, code: 'PROXY_EXPOSURE_BLOCKED' })
  }

  /** A settings edit takes effect at once: apply to a running engine, start or stop otherwise. */
  const reconcile = async (): Promise<void> => {
    const config = proxy().config
    try {
      if (!config.enabled) {
        // Switching it off has to end the engine.
        await proxy().stop()
        return
      }
      if (proxy().status().state === 'running')
        await proxy().apply()
      else
        await proxy().start()
    }
    catch (error) {
      // The client gets the failure; the page gets it too, on the next frame.
      proxy().recordError(errorMessage(error))
      throw error
    }
  }

  /** Checks and saves a patch, then applies it. Answers why the engine did not apply it, or `null`. */
  const save = async (c: Context, sent: ProxyPatch): Promise<string | null> => {
    // A workspace limit confines the rows of the route table, not the engine's own knobs.
    const limit = workspaceLimit(c)
    const routes = sent.routes === undefined ? undefined : keepAccess(proxy().config.routes, sent.routes)
    const patch = routes === undefined ? sent : { ...sent, routes: limit === null ? routes : limitedRoutes(proxy().config.routes, routes, limit) }
    guard(candidateConfig(proxy().config, patch))

    try {
      proxy().update(patch)
    }
    catch (error) {
      throw configFailure(error, 'INVALID_PROXY')
    }

    // Saved is saved: an engine that then fails to apply is reported in the answer, not as a failed
    // write a client would retry.
    return await reconcile().then(() => null, (error: unknown) => errorMessage(error))
  }

  /** The table as this account sees it, which is what it may send back. */
  const visibleRoutes = (c: Context): ProxyRoute[] => narrowProxyFor(proxy().view(), workspaceLimit(c)).config.routes

  const storedRoute = (c: Context, id: string): ProxyRoute => {
    const route = visibleRoutes(c).find(entry => entry.id === id)
    if (route === undefined)
      throw new DetailedError(`unknown route "${id}"`, { statusCode: 404, code: 'PROXY_ROUTE_UNKNOWN' })
    return route
  }

  return appFactory.createApp()
    .get(
      '/proxy',
      describeRoute({
        tags: ['proxy'],
        summary: 'Reverse proxy policy, engine and resolved routes',
        description: 'An account with a `workspaces` limit sees only its own workspaces\' routes and DNS accounts.',
        responses: { 200: { description: 'The proxy view', content: jsonBody(proxyViewSchema) } },
      }),
      // Every row names its workspace, so a limit narrows the route table and the DNS-account picker.
      c => answer(c),
    )

    .patch(
      '/proxy',
      describeRoute({
        tags: ['proxy'],
        summary: 'Change the reverse proxy settings or its route table',
        description: 'A `200` means saved. Applying it to the engine follows; an engine that does not apply it is named in the answer\'s `applyError` (and `status.lastError`), and the saved settings stay. A workspace-limited account replaces only the routes of its workspaces, in their places; it may send back a route naming no workspace only unchanged. `routes` replaces the table, so to change one route without losing another client\'s, pass `?ifRoutes=`: the first 32 hex digits of the SHA-256 of `config.routes` as you read it, as compact JSON. When the table has changed since, nothing is saved (`409 ROUTES_CHANGED`). A route sent without `access` keeps the stored one; `null` opens it.',
        responses: { 200: { description: 'Saved; `applyError` is set when the engine did not apply it', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'A workspace-limited account named a route it cannot own (`TOKEN_SCOPE`)' }, 409: ERROR_RESPONSES[409] },
      }),
      validate('query', patchQuery),
      validate('json', proxyPatchSchema),
      async (c) => {
        const { ifRoutes } = c.req.valid('query')
        if (ifRoutes !== undefined && ifRoutes !== routesTag(visibleRoutes(c)))
          throw new DetailedError('the routes changed since they were read — read them again', { statusCode: 409, code: 'ROUTES_CHANGED' })
        return answer(c, await save(c, c.req.valid('json')))
      },
    )

    .post(
      '/proxy/engine',
      describeRoute({
        tags: ['proxy'],
        summary: 'Install or update the proxy engine',
        description: 'An engine that installed but did not apply the configuration answers `200` with `applyError`.',
        responses: { 200: { description: 'Installed', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      validate('json', proxyEngineInstallSchema),
      async (c) => {
        await proxy().install(c.req.valid('json').version)
        const applyError = await reconcile().then(() => null, (error: unknown) => errorMessage(error))
        return answer(c, applyError)
      },
    )

    .post(
      '/proxy/start',
      describeRoute({
        tags: ['proxy'],
        summary: 'Start the proxy engine',
        responses: { 200: { description: 'Started', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      async (c) => {
        await proxy().start()
        return answer(c)
      },
    )

    .post(
      '/proxy/stop',
      describeRoute({
        tags: ['proxy'],
        summary: 'Stop the proxy engine',
        responses: { 200: { description: 'Stopped', content: jsonBody(proxyViewSchema) } },
      }),
      async (c) => {
        await proxy().stop()
        return answer(c)
      },
    )

    .post(
      '/proxy/routes',
      describeRoute({
        tags: ['proxy'],
        summary: 'Add one proxy route',
        description: 'Leaves every other route alone, so no `ifRoutes` is needed. A `target: "server"` route without a `workspace` takes the default one.',
        responses: { 201: { description: 'Added; `applyError` is set when the engine did not apply it', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'A workspace-limited account named a route it cannot own (`TOKEN_SCOPE`)' }, 409: ERROR_RESPONSES[409] },
      }),
      validate('json', proxyRoutePatchSchema),
      async (c) => {
        const route = inWorkspace(c.req.valid('json'))
        const routes = visibleRoutes(c)
        if (routes.some(stored => stored.id === route.id))
          throw new DetailedError(`route "${route.id}" already exists`, { statusCode: 409, code: 'PROXY_ROUTE_EXISTS' })
        return answer(c, await save(c, { routes: [...routes, route] }), 201)
      },
    )

    .patch(
      '/proxy/routes/:id',
      describeRoute({
        tags: ['proxy'],
        summary: 'Change one proxy route',
        description: 'Only the fields sent change. A new `target` clears the fields of the old one, and a route that points somewhere else verifies its upstream certificate again unless `upstreamSkipVerify` is sent.',
        responses: { 200: { description: 'Saved; `applyError` is set when the engine did not apply it', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400], 403: { description: 'A workspace-limited account named a route it cannot own (`TOKEN_SCOPE`)' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', certificateParam),
      validate('json', proxyRouteChangeSchema),
      async (c) => {
        const { id } = c.req.valid('param')
        const change = c.req.valid('json')
        const stored = storedRoute(c, id)
        const retargeted = change.target !== undefined && change.target !== stored.target
        const edited = inWorkspace({ ...stored, ...(retargeted ? { workspace: '', server: '', url: '' } : {}), ...change })
        const moved = (['target', 'workspace', 'server', 'url'] as const).some(key => edited[key] !== stored[key])
        if (moved && change.upstreamSkipVerify === undefined)
          delete edited.upstreamSkipVerify
        return answer(c, await save(c, { routes: visibleRoutes(c).map(route => route.id === id ? edited : route) }))
      },
    )

    .delete(
      '/proxy/routes/:id',
      describeRoute({
        tags: ['proxy'],
        summary: 'Remove one proxy route',
        responses: { 200: { description: 'Removed; `applyError` is set when the engine did not apply it', content: jsonBody(proxyViewSchema) }, 403: { description: 'A workspace-limited account named a route it cannot own (`TOKEN_SCOPE`)' }, 404: ERROR_RESPONSES[404] },
      }),
      validate('param', certificateParam),
      async (c) => {
        const { id } = c.req.valid('param')
        const { workspace } = storedRoute(c, id)
        const limit = workspaceLimit(c)
        // It sees routes that name no workspace, and a table without one reads as "unchanged".
        if (limit !== null && !limit.includes(workspace))
          throw new DetailedError(`this account is limited to ${limit.join(', ')} — "${id}" is outside it`, { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: limit } })
        return answer(c, await save(c, { routes: visibleRoutes(c).filter(route => route.id !== id) }))
      },
    )

    .post(
      '/proxy/routes/:id/retry-certificate',
      describeRoute({
        tags: ['proxy'],
        summary: 'Make the engine ask the CA again for one route',
        responses: {
          200: { description: 'Retried', content: jsonBody(proxyViewSchema) },
          400: ERROR_RESPONSES[400],
          404: ERROR_RESPONSES[404],
        },
      }),
      validate('param', certificateParam),
      async (c) => {
        await proxy().retryCertificate(c.req.valid('param').id)
        return answer(c)
      },
    )

    .post(
      '/proxy/apply',
      describeRoute({
        tags: ['proxy'],
        summary: 'Regenerate and reload the engine configuration',
        responses: { 200: { description: 'Applied', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      async (c) => {
        await proxy().apply()
        return answer(c)
      },
    )

    .post(
      '/proxy/revert',
      describeRoute({
        tags: ['proxy'],
        summary: 'Go back to the engine configuration that applied before the last one',
        responses: { 200: { description: 'Reverted', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      async (c) => {
        await proxy().revert()
        return answer(c)
      },
    )

    .put(
      '/proxy/certificates/:id',
      describeRoute({
        tags: ['proxy'],
        summary: 'Store a certificate pair that routes with `tls: "manual"` serve',
        responses: { 200: { description: 'Stored', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      validate('param', certificateParam),
      validate('json', proxyCertificateUploadSchema),
      async (c) => {
        const { id } = c.req.valid('param')
        const body = c.req.valid('json')
        const saved = proxy().saveCertificate(id, body.label, body.certificate, body.privateKey)
        if (!saved.ok)
          throw new DetailedError(saved.error ?? 'the certificate pair was rejected', { statusCode: 400, code: 'INVALID_CERTIFICATE' })

        if (proxy().status().state === 'running')
          await proxy().apply()
        return answer(c)
      },
    )

    .delete(
      '/proxy/certificates/:id',
      describeRoute({
        tags: ['proxy'],
        summary: 'Remove an uploaded certificate pair',
        responses: { 200: { description: 'Removed', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      validate('param', certificateParam),
      async (c) => {
        proxy().clearCertificate(c.req.valid('param').id)
        if (proxy().status().state === 'running')
          await proxy().apply()
        return answer(c)
      },
    )
}
