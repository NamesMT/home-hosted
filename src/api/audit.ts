import type { AppDeps } from '#src/app'
import { type } from 'arktype'
import { describeRoute } from 'hono-openapi'
import { appFactory } from '#src/helpers/factory'
import { jsonBody } from '#src/helpers/openapi'
import { validate } from '#src/helpers/validator'
import { auditListSchema } from '#src/shared/contracts'
import { lazy } from '#src/shared/lazy'
import { integerParam } from '#src/shared/query-params'

const auditQuery = lazy(() => type({ 'limit?': integerParam(1, 1000) }).onUndeclaredKey('reject'))

/** `GET /api/audit`: who changed what. Panel-wide, so it needs `admin` and refuses a workspace limit. */
export function createAuditRoute(deps: Pick<AppDeps, 'audit'>) {
  return appFactory.createApp()
    .get('/audit', describeRoute({
      tags: ['panel'],
      summary: 'Every change asked for over the API, the CLI and MCP, newest first',
      description: '`limit` is 1 to 1000, 200 by default. An account with a `workspaces` limit is refused. `account` is the account that was authenticated. `client` is what the caller calls itself, which anyone can set. Values are never recorded, only the names of changed fields.',
      responses: { 200: { description: 'The newest entries, 200 unless `limit` says otherwise', content: jsonBody(auditListSchema) } },
    }), validate('query', auditQuery), c => c.json({ entries: deps.audit?.recent(c.req.valid('query').limit ?? 200) ?? [] }))
}
