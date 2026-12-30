import type { AppDeps } from '#src/app'
import type { WorkspaceRuntime } from '#src/services/panel'
import type { DdnsConfig } from '#src/shared/contracts'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { configTag } from '#src/helpers/config-tag'
import { configFailure } from '#src/helpers/error'
import { appFactory } from '#src/helpers/factory'
import { logger } from '#src/helpers/logger'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { workspaceOf, workspaceQuerySchema } from '#src/helpers/workspace'
import { ddnsProvider, ddnsProviderInfos, validateDdnsConfig } from '#src/providers/ddns'
import { ddnsConfigSchema, ddnsCredentialsSchema, ddnsViewSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'

const guardDescription = 'Pass `?ifConfig=` with the first 32 hex digits of SHA-256 of the compact JSON config from GET /api/ddns to refuse a changed configuration (409 DDNS_CHANGED).'
const writeQuery = lazy(() => type({ 'ifConfig?': 'string' }).merge(workspaceQuerySchema))

function checkConfig(config: DdnsConfig, expected?: string) {
  if (expected !== undefined && configTag(config) !== expected)
    throw new DetailedError('DDNS settings changed. Read them again before retrying.', { statusCode: 409, code: 'DDNS_CHANGED' })
}

const accountParam = lazy(() => type({ id: '/^[a-z0-9][a-z0-9_-]*$/' }))

/**
 * Dynamic DNS is written as one whole block: its accounts and hostnames are lists, and a key-by-key
 * merge would leave a removed one behind. Credentials never come back; the view says which exist.
 */
export function createDdnsRoute(deps: AppDeps) {
  const view = (runtime: WorkspaceRuntime) => {
    const config = runtime.store.ddns
    return {
      config,
      status: runtime.ddns.view,
      providers: ddnsProviderInfos(),
      // A stored secret counts before its account is saved (the draft flow); once declared, the provider
      // must match.
      credentials: runtime.secrets.ddnsAccountIds.filter((id) => {
        const account = config.accounts.find(entry => entry.id === id)
        return account === undefined || runtime.secrets.getDdnsCredentials(id, account.provider) !== null
      }),
    }
  }

  return appFactory.createApp()
    .get(
      '/ddns',
      describeRoute({
        tags: ['ddns'],
        summary: 'Dynamic DNS policy, live state and the providers this build knows',
        responses: { 200: { description: 'The DDNS view', content: jsonBody(ddnsViewSchema) } },
      }),
      validate('query', workspaceQuerySchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        return c.json(view(runtime))
      },
    )

    .put(
      '/ddns',
      describeRoute({
        tags: ['ddns'],
        summary: 'Replace the dynamic DNS block',
        description: guardDescription,
        responses: { 200: { description: 'Saved', content: jsonBody(ddnsViewSchema) }, 400: ERROR_RESPONSES[400], 409: ERROR_RESPONSES[409] },
      }),
      validate('query', writeQuery),
      validate('json', ddnsConfigSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        checkConfig(runtime.store.ddns, c.req.valid('query').ifConfig)
        const config: DdnsConfig = c.req.valid('json')
        const problems = validateDdnsConfig(config)
        if (problems.length > 0)
          throw new DetailedError(`invalid DDNS configuration: ${problems.join('; ')}`, { statusCode: 400, code: 'INVALID_DDNS', detail: problems })

        try {
          runtime.store.updateDdns(config)
        }
        catch (error) {
          throw configFailure(error, 'INVALID_DDNS')
        }

        // A removed account takes its stored secret with it.
        const pruned = runtime.secrets.pruneDdnsCredentials(config.accounts.map(account => account.id))
        if (pruned > 0)
          logger.info(`ddns: dropped stored credentials for ${pruned} account(s) the config no longer declares`)

        // A config edit is a reason to look again now, not on the next interval.
        runtime.ddns.refresh()
        return c.json(view(runtime))
      },
    )

    .put(
      '/ddns/credentials/:id',
      describeRoute({
        tags: ['ddns'],
        summary: 'Store the credentials of one DDNS account',
        description: guardDescription,
        responses: { 200: { description: 'Stored', content: jsonBody(ddnsViewSchema) }, 400: ERROR_RESPONSES[400], 409: ERROR_RESPONSES[409] },
      }),
      validate('query', writeQuery),
      validate('param', accountParam),
      validate('json', ddnsCredentialsSchema),
      (c) => {
        const runtime = workspaceOf(c, deps)
        checkConfig(runtime.store.ddns, c.req.valid('query').ifConfig)
        const { id } = c.req.valid('param')
        const { provider: providerId, credentials } = c.req.valid('json')

        // The account itself may still be an unsaved draft; only its provider is needed.
        const provider = ddnsProvider(providerId)
        if (provider === null)
          throw new DetailedError(`unknown DDNS provider "${providerId}"`, { statusCode: 400, code: 'UNKNOWN_DDNS_PROVIDER' })

        const problem = provider.validate(credentials)
        if (problem !== null)
          throw new DetailedError(`${provider.label}: ${problem}`, { statusCode: 400, code: 'INVALID_DDNS_CREDENTIALS' })

        runtime.secrets.setDdnsCredentials(id, providerId, credentials)
        runtime.ddns.refresh({ account: id })
        return c.json(view(runtime))
      },
    )

    .delete(
      '/ddns/credentials/:id',
      describeRoute({
        tags: ['ddns'],
        summary: 'Forget the credentials of one DDNS account',
        description: guardDescription,
        responses: { 200: { description: 'Removed', content: jsonBody(ddnsViewSchema) }, 409: ERROR_RESPONSES[409] },
      }),
      validate('query', writeQuery),
      validate('param', accountParam),
      (c) => {
        const runtime = workspaceOf(c, deps)
        checkConfig(runtime.store.ddns, c.req.valid('query').ifConfig)
        const { id } = c.req.valid('param')
        runtime.secrets.clearDdnsCredentials(id)
        runtime.ddns.refresh({ account: id })
        return c.json(view(runtime))
      },
    )

    .post(
      '/ddns/check',
      describeRoute({
        tags: ['ddns'],
        summary: 'Run a dynamic DNS pass now',
        description: guardDescription,
        responses: { 200: { description: 'The pass, with its result', content: jsonBody(ddnsViewSchema) }, 409: ERROR_RESPONSES[409] },
      }),
      validate('query', writeQuery),
      async (c) => {
        const runtime = workspaceOf(c, deps)
        checkConfig(runtime.store.ddns, c.req.valid('query').ifConfig)
        await runtime.ddns.run({ force: true })
        return c.json(view(runtime))
      },
    )
}
