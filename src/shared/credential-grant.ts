/**
 * What a credential may act on. Two narrowings, both optional and independent of `scopes`:
 *
 * - `workspaces` — the workspaces the credential may use at all; absent means every one.
 * - `servers` — the servers it may start, stop, restart and deploy, and whose logs and recorded usage it
 *   may read: a log can hold a login token. A list blocks bulk starts and stops, and every job's log. It
 *   does not restrict live state, running jobs, configuration changes or standalone port releases.
 *
 * A narrowing only subtracts. HTTP MCP tools re-enter the same API guard as direct requests.
 */
export interface CredentialGrant {
  /** `undefined`: every workspace this panel has. */
  workspaces?: readonly string[]
  /** `undefined`: every server. `[]`: none. */
  servers?: readonly string[]
}

/** Whether the grant may act on `serverId` in `workspaceId`; both are read from the request, never from the body. */
export function grantAllowsServer(grant: CredentialGrant, workspaceId: string, serverId: string): boolean {
  if (grant.workspaces !== undefined && !grant.workspaces.includes(workspaceId))
    return false
  return grant.servers === undefined || grant.servers.includes(serverId)
}

/** `a, b and c` — for a refusal a person reads and a model must act on. */
export function nameList(names: readonly string[]): string {
  if (names.length <= 1)
    return names[0] ?? ''
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`
}

/**
 * Why a bulk action is refused to a narrowed credential: `start-all` and `stop-all` name every server
 * in a workspace at once, so a grant that names servers cannot honestly cover them.
 */
export function bulkGrantMessage(): string {
  return 'this credential has a server limit — request each permitted server individually instead of starting or stopping all servers'
}

/** A refusal names the boundary, not a command to remove it on a possibly different panel. */
export function serverGrantMessage(named: readonly string[]): string {
  const allowed = named.length === 0 ? 'no server' : `only ${nameList(named)}`
  return `this credential may start, stop, restart, deploy or read the logs of ${allowed}`
}

/** A job is no server, so a server limit names none, and a job's output is as private as a server's. */
export function jobLogGrantMessage(): string {
  return 'this credential has a server limit, so it may not read what a job printed'
}
