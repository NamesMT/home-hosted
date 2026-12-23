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
 * - `admin` — everything, including tokens, the password, UI install and restoring secrets.
 */
export const API_TOKEN_SCOPES = ['read', 'logs', 'lifecycle', 'config', 'proxy', 'admin'] as const
export type ApiTokenScope = typeof API_TOKEN_SCOPES[number]

/** Scopes with no per-workspace meaning: granting either grants the whole panel whatever `workspaces` says. */
export const PANEL_WIDE_SCOPES = ['proxy', 'admin'] as const satisfies readonly ApiTokenScope[]

/** The same cumulative permissions apply at MCP discovery and on the underlying API route. */
export function tokenAllows(held: readonly ApiTokenScope[], needed: ApiTokenScope): boolean {
  return held.includes('admin') || held.includes(needed)
    || (needed === 'logs' && held.includes('read'))
    || ((needed === 'read' || needed === 'logs') && (held.includes('config') || held.includes('lifecycle')))
}

/** The header the stdio bridge narrows its scopes with (`home-hosted mcp --scope read`). */
export const MCP_SCOPE_HEADER = 'x-home-hosted-mcp-scope'
