import type { AppDeps } from '#src/app'
import process from 'node:process'
import { describeRoute } from 'hono-openapi'
import { appFactory } from '#src/helpers/factory'
import { jsonBody } from '#src/helpers/openapi'
import { homeFingerprint } from '#src/helpers/paths'
import { requestIdentity } from '#src/middleware/auth'
import { localControlRefusal } from '#src/middleware/local-control'
import { isOwnAddressRequest } from '#src/middleware/loopback'
import { opensAppsOnly } from '#src/shared/api-scopes'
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
        description: 'Per-server counts are added for a credential or the local `run.json` token, and `home`, a fingerprint of the state directory, for a caller on this machine.',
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
        const broken = servers.filter(needsAttention)
        // Detail is for a signed-in browser, a bearer credential, or the local channel's token (what `status`
        // holds); the status line stays public.
        const local = localControlRefusal(c, deps.runtimeToken) === null
        const { authenticated: isKnown, account } = requestIdentity(c, deps.auth)
        // An account that only opens apps learns nothing about the panel.
        const authenticated = local || (isKnown && (account === undefined || !opensAppsOnly(account)))

        return c.json({
          status: broken.length > 0 ? 'degraded' : 'ok',
          uptimeMs: Math.round(process.uptime() * 1000),
          ...(local ? { authRequired: deps.auth.isRequired(), defaultWorkspaceId: deps.panel.defaultId() } : {}),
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
          ...(isOwnAddressRequest(c) ? { home } : {}),
        }, broken.length > 0 ? 503 : 200)
      },
    )
}
