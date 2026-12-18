/**
 * What a credential may act on. Two narrowings, both optional and independent of `scopes`:
 *
 * - `workspaces` — the workspaces the credential may use at all; absent means every one.
 * - `servers` — inside those workspaces, the only server ids it may start, stop or restart. Absent
 *   (`null`) means every server. Present, it applies to every credential acting on a server: a
 *   credential with no names may diagnose but not touch a process.
 *
 * A narrowing only ever subtracts. It is checked by the API, on the route a tool or the CLI calls, so a
 * tool can do nothing its caller's credential could not do over HTTP either.
 */
export interface CredentialGrant {
  /** `undefined`: every workspace this panel has. */
  workspaces: readonly string[] | undefined
  /** `undefined`: every server. `[]`: none. */
  servers: readonly string[] | undefined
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
  return 'this credential may start, stop or restart only the servers it names, so it cannot start or stop every server at once — name each one (`home-hosted account edit <id> --servers ""` lifts the grant)'
}

/** The sentence a refused start, stop or restart answers with: what it may act on, and what to change. */
export function serverGrantMessage(named: readonly string[]): string {
  if (named.length === 0)
    return 'this credential may start, stop or restart no server: it was granted none — add server ids to its grant (`home-hosted account edit <id> --servers <ids>`)'
  const allow = '(`home-hosted account edit <id> --servers <ids>`)'
  return `this credential may start, stop or restart only ${nameList(named)} — add this id to its grant if you mean it ${allow}`
}
