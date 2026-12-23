import type { ChallengeAccount } from '#src/services/acme-challenge'
import type { ProxyUpstreamRoute } from '#src/services/proxy-config'
import type { ProxyConfig, ProxyDnsAccountView, ProxyRoute } from '#src/shared/contracts'
import type { DnsAccountCheck } from '#src/shared/proxy-validate'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'
import { ddnsProvider } from '#src/providers/ddns'
import { normalizeHost } from '#src/providers/ddns/types'
import { splitHost } from '#src/providers/ddns/zone'
import { lazy } from '#src/shared/lazy'
import { isPublicHost, routeHostKey } from '#src/shared/proxy-form'

/** DNS-01: which Dynamic DNS account answers a challenge, and what the engine is told about it. */

/** Basic credentials the engine uses to reach the panel's loopback-only DNS-01 endpoint; 0600. */
const challengeAuthSchema = lazy(() => type({
  username: 'string >= 1',
  password: 'string >= 1',
}).onUndeclaredKey('reject'))
export type ChallengeAuth = typeof challengeAuthSchema.infer

export function challengeAuth(file: string): ChallengeAuth {
  try {
    const parsed = challengeAuthSchema(JSON.parse(fs.readFileSync(file, 'utf8')))
    if (!(parsed instanceof type.errors))
      return parsed
  }
  catch {
    // Absent or unreadable: a fresh pair below is the answer either way.
  }
  const auth: ChallengeAuth = {
    username: 'hh',
    password: randomBytes(24).toString('base64url'),
  }
  ensureStateDir(path.dirname(file), 0o700)
  writeFileAtomic(file, `${JSON.stringify(auth, null, 2)}\n`, { mode: 0o600 })
  return auth
}

/**
 * The engine policies DNS-01 needs: one per account, since a policy carries one challenge provider.
 * Names no account answers are left out and keep the port challenges.
 */
export function groupDns01Policies(
  routes: readonly ProxyUpstreamRoute[],
  accountFor: (host: string) => { workspaceId: string, accountId: string, provider: string } | null,
): Array<{ account: string, provider: string, subjects: string[] }> {
  const byAccount = new Map<string, { provider: string, subjects: string[] }>()
  for (const route of routes) {
    // Only names a CA could issue for; the rest belong to the engine's own CA.
    if (route.tls !== 'auto' || !isPublicHost(route.host))
      continue
    const account = accountFor(route.host)
    if (account === null)
      continue
    const key = `${account.workspaceId}/${account.accountId}`
    const existing = byAccount.get(key)
    if (existing === undefined)
      byAccount.set(key, { provider: account.provider, subjects: [route.host] })
    else if (!existing.subjects.includes(route.host))
      existing.subjects.push(route.host)
  }
  return [...byAccount.entries()].map(([account, group]) => ({ account, provider: group.provider, subjects: group.subjects }))
}

/** A bare id is the route's own workspace; `<workspace>/<id>` crosses into another one. */
function parseAccountRef(named: string, workspaceId: string): { owner: string, accountId: string } {
  if (!named.includes('/'))
    return { owner: workspaceId, accountId: named }
  const [owner = '', accountId = ''] = named.split('/', 2)
  return { owner, accountId }
}

export class DnsAccounts {
  constructor(private readonly options: {
    config: () => ProxyConfig
    /** `null` means no account claims the name, so the challenge is refused rather than guessed at. */
    resolveDnsAccount?: (workspaceId: string, accountId: string) => { provider: string, credentials: Record<string, string> | null } | null
    listDnsAccounts?: () => ProxyDnsAccountView[]
    defaultWorkspaceId?: () => string
  }) {}

  private get config(): ProxyConfig {
    return this.options.config()
  }

  private workspaceOf(route: ProxyRoute): string {
    if (route.workspace.length > 0)
      return route.workspace
    return this.options.defaultWorkspaceId?.() ?? ''
  }

  private dnsAccountRef(route: ProxyRoute | undefined): { owner: string, accountId: string, provider: string } | null {
    if (route === undefined)
      return null
    const named = route.dnsAccount.trim()
    if (named.length === 0)
      return null
    const workspaceId = this.workspaceOf(route)
    if (workspaceId.length === 0)
      return null
    const { owner, accountId } = parseAccountRef(named, workspaceId)
    const resolved = this.options.resolveDnsAccount?.(owner, accountId)
    if (resolved === undefined || resolved === null)
      return null
    return { owner, accountId, provider: resolved.provider }
  }

  private routeForHost(host: string): ProxyRoute | undefined {
    return this.config.routes.find(route => route.enabled && routeHostKey(route.host) === host)
  }

  /**
   * An explicit `dnsAccount` wins; an empty one falls back to the only account any route names, never
   * to a guess among several, because writing the wrong zone fails silently.
   */
  challengeAccount(fqdn: string): ChallengeAccount | null {
    const host = fqdn.startsWith('_acme-challenge.')
      ? fqdn.slice('_acme-challenge.'.length)
      : fqdn
    return this.resolveAccount(normalizeHost(host))
  }

  resolveAccount(host: string): ChallengeAccount | null {
    // Off means nothing answers: this lookup is the last gate before a record is written.
    if (!this.config.dns01.enabled)
      return null
    // A local-only name uses the engine's own CA and must never reach a provider.
    if (!isPublicHost(host))
      return null
    if (this.options.resolveDnsAccount === undefined)
      return null
    const route = this.routeForHost(host)
    if (route === undefined)
      return null

    const named = this.dnsAccountRef(route)
    if (named !== null)
      return this.accountOf(named.owner, named.accountId)

    // One account named anywhere answers for names in its zones; several is ambiguous.
    const declared = new Map<string, { owner: string, accountId: string }>()
    for (const entry of this.config.routes) {
      if (!entry.enabled)
        continue
      const ref = this.dnsAccountRef(entry)
      if (ref !== null)
        declared.set(`${ref.owner}/${ref.accountId}`, { owner: ref.owner, accountId: ref.accountId })
    }
    if (declared.size === 1) {
      const only = [...declared.values()][0]!
      return this.accountZonesCover(only.owner, only.accountId, host) ? this.accountOf(only.owner, only.accountId) : null
    }
    if (declared.size > 1)
      return null

    // No route names one: the panel's only usable account is what "Automatic" means.
    const usable = (this.options.listDnsAccounts?.() ?? []).filter(entry => entry.writesTxt && entry.hasCredentials)
    if (usable.length !== 1)
      return null
    const only = usable[0]!
    return this.accountZonesCover(only.workspace, only.account, host) ? this.accountOf(only.workspace, only.account) : null
  }

  /**
   * True when `host` sits in a zone the account is known to hold: one of its Dynamic DNS hostnames'
   * zones, or the zone of a route that names it explicitly.
   */
  private accountZonesCover(owner: string, accountId: string, host: string): boolean {
    const listed = (this.options.listDnsAccounts?.() ?? []).find(entry => entry.workspace === owner && entry.account === accountId)
    const zones = new Set(listed?.zones ?? [])
    for (const route of this.config.routes) {
      const ref = route.enabled ? this.dnsAccountRef(route) : null
      if (ref !== null && ref.owner === owner && ref.accountId === accountId)
        zones.add(splitHost(route.host).zone)
    }
    return [...zones].some(zone => host === zone || host.endsWith(`.${zone}`))
  }

  private accountOf(workspaceId: string, accountId: string): ChallengeAccount | null {
    const found = this.options.resolveDnsAccount?.(workspaceId, accountId)
    if (found === undefined || found === null || found.credentials === null)
      return null
    return { workspaceId, accountId, provider: found.provider, credentials: found.credentials }
  }

  /** What a route's `dnsAccount` refers to, for the save-time check. */
  checkDnsAccount(reference: string, workspaceId = ''): DnsAccountCheck | null {
    const named = reference.trim()
    if (named.length === 0)
      return null
    const { owner, accountId } = parseAccountRef(named, workspaceId.length > 0 ? workspaceId : this.options.defaultWorkspaceId?.() ?? '')
    const found = this.options.resolveDnsAccount?.(owner, accountId)
    if (found === undefined || found === null)
      return null
    return {
      provider: found.provider,
      writesTxt: ddnsProvider(found.provider)?.challenge !== undefined,
      hasCredentials: found.credentials !== null,
    }
  }
}
