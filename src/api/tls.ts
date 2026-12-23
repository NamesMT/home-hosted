import type { AppDeps } from '#src/app'
import { DetailedError } from '@namesmt/utils'
import { describeRoute } from 'hono-openapi'
import { afterResponse } from '#src/helpers/deferred'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { urlAfterMove } from '#src/helpers/moved-url'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { buildControlView } from '#src/services/state'
import { tlsReviewResponseSchema, tlsUploadSchema } from '#src/shared/contracts'

/**
 * Uploads the PEM pair used for https on the control panel. With TLS already on, the listener is
 * rebuilt, which kills this request's connection — so the swap is deferred.
 */
export function createTlsRoute(deps: AppDeps) {
  const review = (origin: string | undefined) => {
    const { endpoint } = deps.controlServer
    const rebinding = deps.panel.settings.control.tls.enabled
    return {
      control: buildControlView(deps.panel.settings, deps.auth, endpoint, deps.tls),
      rebinding,
      // The listener has not restarted yet, so its own protocol is the old one.
      targetUrl: rebinding ? urlAfterMove(origin, endpoint, { host: endpoint.host, port: endpoint.port, protocol: deps.tls.protocol(true) }) : endpoint.url,
    }
  }

  return appFactory.createApp()
    .post(
      '/settings/tls',
      describeRoute({
        tags: ['tls'],
        summary: 'Upload the certificate and key the panel should serve',
        responses: { 200: { description: 'Stored; the panel may be moving to https', content: jsonBody(tlsReviewResponseSchema) }, 400: ERROR_RESPONSES[400] },
      }),
      validate('json', tlsUploadSchema),
      (c) => {
        const body = c.req.valid('json')
        const saved = deps.tls.save(body.certificate, body.privateKey)
        if (!saved.ok)
          throw new DetailedError(saved.error ?? 'the certificate pair was rejected', { statusCode: 400, code: 'INVALID_CERTIFICATE' })

        if (deps.panel.settings.control.tls.enabled) {
          afterResponse(async () => {
            const result = await deps.controlServer.restart()
            if (!result.ok)
              logger.error(`could not reload TLS: ${result.error ?? 'unknown error'}`)
            else logger.info(`control panel listening on ${deps.controlServer.endpoint.url} (https)`)
          }, error => logger.error('tls reload failed', error))
        }

        return c.json(review(c.req.header('origin')))
      },
    )

    .delete(
      '/settings/tls',
      describeRoute({
        tags: ['tls'],
        summary: 'Remove the certificate pair',
        responses: { 200: { description: 'Removed', content: jsonBody(tlsReviewResponseSchema) } },
      }),
      (c) => {
        deps.tls.clear()
        if (deps.panel.settings.control.tls.enabled) {
          afterResponse(async () => {
            // `restart()` closes the listener first, so a failed bind leaves the panel listening nowhere.
            const result = await deps.controlServer.restart()
            if (!result.ok)
              logger.error(`could not reload TLS after removing the pair: ${result.error ?? 'unknown error'}`)
            else logger.info(`control panel reloaded — ${deps.controlServer.endpoint.protocol}`)
          }, error => logger.error('tls reload failed', error))
        }
        return c.json(review(c.req.header('origin')))
      },
    )
}
