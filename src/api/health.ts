import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import process from 'node:process'
import { describeRoute } from 'hono-openapi'
import { appFactory } from '#src/helpers/factory'
import { jsonBody } from '#src/helpers/openapi'
import { homeFingerprint } from '#src/helpers/paths'
import { secretEqual } from '#src/helpers/secret-compare'
import { isLoopbackRequest, requestIdentity } from '#src/middleware/auth'
import { healthResponseSchema } from '#src/shared/contracts'
import { needsAttention } from '#src/shared/server-attention'

/**
 * Liveness for external monitors, outside `/api`: 503 while any entry `needsAttention`. Server
 * details are only included for an authenticated caller.
 */
export function createHealthRoute(deps: AppDeps) {
  const home = homeFingerprint()
  return appFactory.createApp()
    .get(
      '/healthz',
      describeRoute({
        tags: ['panel'],
        summary: 'Liveness for monitors — no session required',
        responses: {
          200: {
            description: 'Serving',
            content: jsonBody(healthResponseSchema),
          },
          503: {
            description: 'An entry needs attention: crashed, blocked on its port, stopped by the panel, or running and unhealthy',
            // The same schema as the 200: a degraded panel answers the same document with `status: "degraded"`.
            content: jsonBody(healthResponseSchema),
          },
        },
      }),
      (c) => {
        const state = deps.panel.getState()
        // Every workspace's servers, so a crash anywhere degrades the panel.
        const servers = state.workspaces.flatMap(workspace => workspace.servers)
        // One predicate, shared with the UIs (`#src/shared/server-attention`).
        const broken = servers.filter(needsAttention)
        // Detail is for a signed-in browser, an API token, or the local channel's token (what `status`
        // holds); the status line stays public.
        const authenticated = requestIdentity(c, deps.auth).authenticated || localTokenValid(c, deps)

        return c.json({
          status: broken.length > 0 ? 'degraded' : 'ok',
          uptimeMs: Math.round(process.uptime() * 1000),
          ...(authenticated
            ? {
                servers: {
                  total: servers.length,
                  running: servers.filter(server => server.status === 'running').length,
                  crashed: servers.filter(server => server.status === 'crashed').length,
                  unhealthy: servers.filter(server => server.health === 'unhealthy').length,
                },
                hostAlerts: state.host.alerts,
              }
            : {}),
          // Which home this is, so a CLI without `run.json` can tell panels sharing a port apart.
          ...(isLoopbackRequest(c) ? { home } : {}),
        }, broken.length > 0 ? 503 : 200)
      },
    )
}

/**
 * Whether the caller presented the local channel's token, constant-time, from a loopback peer —
 * loopback alone is not enough, since any local user can reach the port.
 */
function localTokenValid(c: Context, deps: AppDeps): boolean {
  if (!isLoopbackRequest(c))
    return false
  const token = c.req.header('x-home-hosted-token')
  return token !== undefined && secretEqual(token, deps.runtimeToken)
}
