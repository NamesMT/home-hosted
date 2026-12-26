/**
 * The API scope names, apart from `#src/config/secrets.ts` (which re-exports them) so `src/cli.ts` can
 * read them without importing a state module before `--home` applies.
 */

/**
 * What a credential may do.
 *
 * - `read` — the readings: state, metrics, config and the live feed — every `GET` except an archive;
 * - `logs` — what the servers and jobs print (`GET …/logs`, `…/log`), which carries whatever they log;
 * - `lifecycle` — start, stop, restart, deploy, free-port, clear-logs, and running or stopping jobs.
 *   Start, stop, restart and deploy can be limited to named servers (`servers` on a credential), which is what an agent diagnosing needs;
 * - `config` — server, workspace and settings writes, and backups;
 * - `proxy` — the reverse proxy: the engine, its routes and its certificates;
 * - `apps` — open the apps a proxy route guards with a sign-in, and nothing in the panel;
 * - `admin` — everything, including tokens, the password, UI install and restoring secrets.
 */
export const API_TOKEN_SCOPES = ['read', 'logs', 'lifecycle', 'config', 'proxy', 'apps', 'admin'] as const
export type ApiTokenScope = typeof API_TOKEN_SCOPES[number]

/** Scopes with no per-workspace meaning: granting either grants the whole panel whatever `workspaces` says. */
export const PANEL_WIDE_SCOPES = ['proxy', 'admin'] as const satisfies readonly ApiTokenScope[]

/** An account that opens apps and has no way into the panel. */
export function opensAppsOnly({ scopes }: { scopes: readonly ApiTokenScope[] }): boolean {
  return scopes.every(scope => scope === 'apps')
}

/** The same cumulative permissions apply at MCP discovery and on the underlying API route. */
export function tokenAllows(held: readonly ApiTokenScope[], needed: ApiTokenScope): boolean {
  return held.includes('admin') || held.includes(needed)
    || (needed === 'logs' && held.includes('read'))
    || ((needed === 'read' || needed === 'logs') && (held.includes('config') || held.includes('lifecycle')))
}

/** Scopes an account holds on top of its own until `until` (ms since the epoch). */
export interface TemporaryScopes {
  scopes: ApiTokenScope[]
  until: number
}

/** The longest a temporary grant may last: past a week it is a permanent one nobody reviews. */
export const TEMPORARY_ACCESS_MAX_MINUTES = 7 * 24 * 60

/**
 * The account as it stands now: `scopes` is everything it may do, and `temporary` names only what it
 * would not hold otherwise. Absent once the grant ended or when it adds nothing.
 */
export function withTemporaryScopes<T extends { scopes: ApiTokenScope[], temporary?: TemporaryScopes }>(account: T, now = Date.now()): T {
  const { temporary, ...own } = account
  if (temporary === undefined)
    return account
  const added = temporary.until <= now ? [] : temporary.scopes.filter(scope => !own.scopes.includes(scope) && !own.scopes.includes('admin'))
  return (added.length === 0 ? own : { ...own, scopes: [...own.scopes, ...added], temporary: { scopes: added, until: temporary.until } }) as T
}

/** The header the stdio bridge narrows its scopes with (`home-hosted mcp --scope read`). */
export const MCP_SCOPE_HEADER = 'x-home-hosted-mcp-scope'
