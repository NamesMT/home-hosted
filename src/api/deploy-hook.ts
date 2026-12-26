import type { AppDeps } from '#src/app'
import crypto from 'node:crypto'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { appFactory } from '#src/helpers/factory'
import { isSignedBy, readDelivery } from '#src/helpers/git-push'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { createBodyCeiling } from '#src/middleware/body-limit'
import { DeployHooks } from '#src/services/deploy-hooks'
import { deployHookAnswerSchema, workspaceIdSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'

/** A push of thousands of commits is a few megabytes. */
const MAX_DELIVERY_BYTES = 5 * 1024 * 1024

const NO_SECRET = crypto.randomBytes(32).toString('hex')

const hookParam = lazy(() => type({ workspace: workspaceIdSchema, id: 'string >= 1' }))

/**
 * `POST /_hook/deploy/:workspace/:id`: a Git host says something was pushed. Outside `/api`, because the
 * host has no account here: each delivery is signed with this server's own secret, which can do nothing
 * else. Every refusal is the same answer, so a stranger learns nothing about what is declared.
 */
export function createDeployHookRoute(deps: AppDeps) {
  const hooks = new DeployHooks()
  return appFactory.createApp()
    .post(
      '/deploy/:workspace/:id',
      describeRoute({
        tags: ['servers'],
        summary: 'Deploy a server because its repository was pushed to (signed by the Git host)',
        description: 'For a webhook of GitHub, a host that signs as it does (`X-Hub-Signature-256`), Gogs or GitLab, signed with the secret from `PUT /api/servers/:id/deploy-hook`. Answers before the deploy ends; the server\'s log and history say how it went.',
        responses: { 200: { description: 'Genuine, but nothing to deploy; `ignored` says why', content: jsonBody(deployHookAnswerSchema) }, 202: { description: 'The deploy was started, or follows the one running', content: jsonBody(deployHookAnswerSchema) }, 400: ERROR_RESPONSES[400], 401: { description: 'No such webhook, or a wrong signature' }, 413: ERROR_RESPONSES[413] },
      }),
      validate('param', hookParam),
      createBodyCeiling(MAX_DELIVERY_BYTES, 'the delivery is larger than 5 MB', 'PAYLOAD_TOO_LARGE'),
      async (c) => {
        const { workspace, id } = c.req.valid('param')
        const refused = (): DetailedError => new DetailedError('no webhook here takes this signature', { statusCode: 401, code: 'HOOK_REFUSED' })
        const runtime = deps.panel.workspace(workspace)
        const secret = runtime?.secrets.deployHook(id) ?? null
        // Read and checked with no webhook too: an earlier refusal would tell which servers have one.
        const body = new Uint8Array(await c.req.arrayBuffer().catch(() => {
          throw new DetailedError('the delivery did not arrive whole', { statusCode: 400, code: 'BODY_INCOMPLETE' })
        }))
        const isSigned = isSignedBy(secret ?? NO_SECRET, name => c.req.header(name), body)
        if (runtime === undefined || secret === null)
          throw refused()
        // Read again: it may have been replaced while the body arrived.
        const isGenuine = isSigned && runtime.secrets.deployHook(id) === secret
        const config = runtime.store.getServer(id)
        if (config == null || !isGenuine) {
          if (config != null)
            runtime.supervisor.noteRefusedHook(id)
          throw refused()
        }
        if (config.deploy == null)
          throw new DetailedError(`server "${id}" has no deploy steps`, { statusCode: 400, code: 'NO_DEPLOY' })

        const delivery = readDelivery(name => c.req.header(name), body, config.deploy.hookBranch || undefined)
        if (!delivery.push) {
          runtime.supervisor.noteHook(id, `a push webhook was ignored: ${delivery.ignored}`)
          return c.json({ ok: true, ignored: delivery.ignored })
        }
        deps.audit?.append({ actor: 'agent', via: 'hook', action: 'POST /_hook/deploy/:workspace/:id', workspace, id, outcome: 'ok', status: 202 })
        return c.json({ ok: true, ...hooks.ask(runtime, id) }, 202)
      },
    )
}
