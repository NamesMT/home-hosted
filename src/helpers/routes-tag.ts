import { createHash } from 'node:crypto'

/** Names one state of the route table, for `PATCH /api/proxy?ifRoutes=`: a hash of the list as the API shows it. */
export function routesTag(routes: readonly object[]): string {
  return createHash('sha256').update(JSON.stringify(routes)).digest('hex').slice(0, 32)
}
