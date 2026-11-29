import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { ProxyConfig } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { applyPatch, PROXY_MERGE_KEYS } from '#src/config/patch'
import { ConfigError } from '#src/config/settings'
import { configFailure } from '#src/helpers/error'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { workspaceLimit } from '#src/helpers/workspace'
import { checkProxyExposure } from '#src/services/exposure'
import { narrowProxyFor } from '#src/services/state'
import {
  proxyCertificateUploadSchema,
  proxyConfigSchema,
  proxyEngineInstallSchema,
  proxyPatchSchema,
  proxyViewSchema,
} from '#src/shared/contracts'
import { errorMessage } from '#src/shared/error-message'
import { lazy } from '#src/shared/lazy'
import { validateProxyConfig } from '#src/shared/proxy-validate'

const certificateParam = lazy(() => type({ id: '/^[a-z0-9][a-z0-9_-]*$/' }))

/** The patch, applied to the live config the way the store would apply it. */
function candidateConfig(current: ProxyConfig, patch: Record<string, unknown>): ProxyConfig {
  const merged: Record<string, unknown> = { ...current }
  // The same merge the store will apply, so what is validated is what is committed.
  applyPatch(merged, patch, PROXY_MERGE_KEYS)
  const parsed = proxyConfigSchema(merged)
  if (parsed instanceof type.errors)
    throw new DetailedError(parsed.summary, { statusCode: 400, code: 'INVALID_PROXY' })
  return parsed
}

/**
 * The reverse proxy is panel-wide: one engine, one route table, one set of ports. Routes name the
 * workspace of the entry they point at.
 */
export function createProxyRoute(deps: AppDeps) {
  const proxy = () => deps.proxy
  /** The view, narrowed to what the credential may act on — writes answer it too. */
  const answer = (c: Context) => c.json(narrowProxyFor(proxy().view(), workspaceLimit(c)))

  /** Everything that has to hold before a change is written to disk. */
  const guard = (candidate: ProxyConfig): void => {
    const checked = validateProxyConfig(candidate, (ref, workspaceId) => proxy().checkDnsAccount(ref, workspaceId))
    // The engine drops an unroutable route rather than refusing the table, so a save is where it is refused.
    const problems = checked.length > 0 || !candidate.enabled ? checked : proxy().routeProblems(candidate)
    if (problems.length > 0)
      throw new DetailedError(`invalid reverse proxy configuration: ${problems.join('; ')}`, { statusCode: 400, code: 'INVALID_PROXY', detail: problems })

    const exposure = checkProxyExposure(candidate, deps.panel.settings.control.auth.enabled, deps.auth.passwordSet, deps.auth.usingDefaultPassword, [deps.controlServer.endpoint.port, deps.panel.settings.control.port], deps.auth.passwordTooShort)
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

  return appFactory.createApp()
    .get(
      '/proxy',
      describeRoute({
        tags: ['proxy'],
        summary: 'Reverse proxy policy, engine and resolved routes',
        responses: { 200: { description: 'The proxy view', content: jsonBody(proxyViewSchema) } },
      }),
      // Every row names its workspace, so a limit narrows the route table and the DNS-account picker.
      answer,
    )

    .patch(
      '/proxy',
      describeRoute({
        tags: ['proxy'],
        summary: 'Change the reverse proxy settings or its route table',
        responses: { 200: { description: 'Saved and applied', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400], 409: ERROR_RESPONSES[409] },
      }),
      validate('json', proxyPatchSchema),
      async (c) => {
        const limit = workspaceLimit(c)
        /**
         * A workspace limit confines the rows of the route table, not the engine's own knobs. A patch
         * replaces the list, so rows outside the limit are kept in place, and a row naming a workspace
         * outside the limit is refused.
         */
        let patch = c.req.valid('json')
        if (limit !== null && patch.routes !== undefined) {
          const outside = patch.routes.filter(route => route.workspace !== undefined && route.workspace.length > 0 && !limit.includes(route.workspace))
          if (outside.length > 0) {
            throw new DetailedError(
              `this account is limited to ${limit.join(', ')} — ${outside.map(route => `"${route.id}"`).join(', ')} would act on a workspace it does not name`,
              { statusCode: 403, code: 'TOKEN_SCOPE', detail: { workspaces: limit } },
            )
          }
          // Carry over every row this account cannot write, or the replacement would delete it.
          const kept = proxy().config.routes.filter(route => route.workspace.length > 0 && !limit.includes(route.workspace))
          patch = { ...patch, routes: [...kept, ...patch.routes] }
        }
        const candidate = candidateConfig(proxy().config, patch)
        guard(candidate)

        try {
          proxy().update(patch)
        }
        catch (error) {
          if (error instanceof ConfigError)
            throw configFailure(error, 'INVALID_PROXY')
          throw error
        }

        await reconcile()
        return answer(c)
      },
    )

    .post(
      '/proxy/engine',
      describeRoute({
        tags: ['proxy'],
        summary: 'Install or update the proxy engine',
        responses: { 200: { description: 'Installed', content: jsonBody(proxyViewSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      validate('json', proxyEngineInstallSchema),
      async (c) => {
        await proxy().install(c.req.valid('json').version)
        await reconcile()
        return answer(c)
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
      async (c) => {
        await proxy().retryCertificate(c.req.param('id'))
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
