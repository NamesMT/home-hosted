import type { Context } from 'hono'
import type { AppDeps } from '#src/app'
import type { MetaView } from '#src/shared/contracts'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { appFactory } from '#src/helpers/factory'
import { jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { appVersion } from '#src/helpers/version'
import { isLimited, workspaceLimit } from '#src/helpers/workspace'
import { requestIdentity } from '#src/middleware/auth'
import { narrowStateFor } from '#src/services/state'
import { appStateSchema, metaViewSchema, SSE_EVENT_NAMES } from '#src/shared/contracts'
import { ERROR_CODES } from '#src/shared/error-codes'
import { lazy } from '#src/shared/lazy'
import { credentialOf, credentialRefusals } from '#src/shared/meta'

/** Panel-wide: `?workspace=` stays declared but refused, so the message can say so and the spec agrees. */
const stateQuery = lazy(() => type({ 'workspace?': type.unit(false).describe('panel-wide: drop ?workspace= and read every workspace from this one snapshot') }).onUndeclaredKey('reject'))

/**
 * `GET /api/meta`: what this panel is, who is asking, and what that credential may not do. Derived
 * per request, so a settings save shows on the next call.
 */
function metaOf(deps: AppDeps, c: Context): MetaView {
  const identity = requestIdentity(c, deps.auth)
  const credential = credentialOf(identity)
  return {
    version: appVersion(),
    apiVersion: 1,
    credential,
    actor: credential.kind === 'token' ? 'agent' : 'user',
    refused: credentialRefusals(credential.kind),
    features: {
      proxy: deps.panel.settings.proxy.enabled,
      // Panel-wide: any one workspace with DDNS enabled turns the feature on.
      ddns: deps.panel.workspaces().some(workspace => workspace.store.ddns.enabled),
      // Configured, not merely supported: the bridge does nothing until `host.tempCommand` names one.
      temperature: deps.panel.settings.host.tempCommand.trim().length > 0,
    },
    /** The catalogue's own keys, so a client is never handed a code the panel does not know. */
    errorCodes: Object.keys(ERROR_CODES),
    events: [...SSE_EVENT_NAMES],
  }
}

export function createStateRoute(deps: AppDeps) {
  return appFactory.createApp()
    .get(
      '/state',
      describeRoute({
        tags: ['panel'],
        summary: 'Full snapshot of the panel',
        description: 'Settings, every workspace and server, host vitals. An account with a `workspaces` limit gets only its own workspaces.',
        responses: { 200: { description: 'The snapshot', content: jsonBody(appStateSchema) } },
        // Documentation only: `stateQuery` refuses the key, and the spec names it so a client that reads
        // the route list learns the snapshot is panel-wide instead of guessing at a narrowing.
        parameters: [{ name: 'workspace', in: 'query', required: false, schema: { type: 'string', deprecated: true, description: 'Refused: the snapshot is panel-wide.' } }],
      }),
      validate('query', stateQuery),
      (c) => {
        // A workspace-limited credential gets only its own workspaces (`narrowStateFor`).
        return c.json(narrowStateFor(deps.panel.getState(), workspaceLimit(c), isLimited(c)))
      },
    )

    .get(
      '/meta',
      describeRoute({
        tags: ['panel'],
        summary: 'What this panel is, which credential answered, and what it may not do',
        description: 'Answers in one request what a client otherwise probes for one by one: the release and API version, the credential in use, the actions that credential is refused, which optional subsystems are switched on, every error code, and the SSE event names.',
        responses: {
          200: {
            description: 'The panel and this credential',
            // A getter: `jsonBody` builds the schema, and a module-level call would undo `lazy`.
            get content() {
              return jsonBody(metaViewSchema)
            },
          },
        },
      }),
      validate('query', stateQuery),
      c => c.json(metaOf(deps, c)),
    )
}
