import type { Finding } from '#src/cli/doctor/finding'
import type { NannyStatus } from '#src/providers/nanny'
import type { ProxyRouteView, ProxyStatus } from '#src/shared/contracts'
import { Resolver } from 'node:dns/promises'
import { passed, problem, safeText, unchecked, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { expiresSoon } from '#src/services/certificate-alerts'
import { formatDuration } from '#src/shared/ui-format'

export interface EngineFacts {
  installed: boolean
  panelRunning: boolean
  /** The running panel's view; absent with no panel. */
  status?: ProxyStatus
  /** With no panel: what became of the engine's supervisor. */
  nanny?: NannyStatus | null
}

export function engineFindings({ installed, panelRunning, status, nanny }: EngineFacts): Finding[] {
  if (!installed) {
    // `proxy install` goes through the panel.
    return [problem('proxy.engine', 'the reverse proxy is on, but its engine is not installed', { fix: panelRunning ? `${invocation()} proxy install` : `${invocation()} up, then ${invocation()} proxy install` })]
  }
  const restart = `${invocation()} proxy off, then ${invocation()} proxy on`
  if (status !== undefined) {
    if (status.state === 'running' && status.lastError !== null)
      return [problem('proxy.engine', 'the reverse proxy runs, but not with the saved settings', { detail: safeText(status.lastError), fix: 'correct what the error names on the Reverse Proxy page' })]
    if (status.state === 'running')
      return [passed('proxy.engine', 'the reverse proxy engine is running')]
    if (status.state === 'starting')
      return [warning('proxy.engine', 'the reverse proxy engine is still starting', { fix: `${invocation()} proxy status` })]
    return [problem('proxy.engine', 'the reverse proxy engine is not running', { ...(status.lastError === null ? {} : { detail: safeText(status.lastError) }), fix: `${restart} (\`${invocation()} proxy status\` shows its error)` })]
  }
  if (nanny === 'live')
    return [passed('proxy.engine', 'the reverse proxy engine is running without the panel')]
  if (nanny === 'unknown' || nanny === 'orphan')
    return [unchecked('proxy.engine', 'the reverse proxy engine', { detail: 'a recorded process exists but cannot be verified', fix: `${invocation()} up` })]
  return [problem('proxy.engine', 'the reverse proxy engine is not running', { fix: `${invocation()} up` })]
}

export function certificateFindings(
  served: ReadonlyMap<string, { notAfter: number, lifetimeMs: number, source: 'engine' | 'uploaded' | 'panel' } | null>,
  routes: readonly ProxyRouteView[],
  now: number,
): Finding[] {
  const findings: Finding[] = []
  for (const [host, certificate] of served) {
    if (certificate === null || !expiresSoon(certificate, now))
      continue
    const fix = certificate.source === 'uploaded'
      ? 'upload a renewed certificate on the Reverse Proxy page'
      : `check that ${host} points here and ports 80 and 443 (or the DNS-01 account) reach it; the Reverse Proxy page's engine log says why`
    findings.push(certificate.notAfter <= now
      ? problem('proxy.certificates', `the certificate of ${host} has expired`, { detail: `${formatDuration(now - certificate.notAfter)} ago`, fix })
      : warning('proxy.certificates', `the certificate of ${host} expires soon`, { detail: `in ${formatDuration(certificate.notAfter - now)}`, fix }))
  }
  for (const view of routes) {
    const state = view.certificate?.state
    if (!view.route.enabled || (state !== 'failed' && state !== 'fallback'))
      continue
    const report = state === 'failed' ? problem : warning
    findings.push(report('proxy.certificates', state === 'failed' ? `${view.route.host} has no usable certificate` : `${view.route.host} is served with the engine's own certificate`, {
      ...(view.certificate!.message === null ? {} : { detail: safeText(view.certificate!.message) }),
      fix: `${invocation()} proxy ls, and the Reverse Proxy page's engine log`,
    }))
  }
  return findings.length > 0 ? findings : [passed('proxy.certificates', 'no certificate is expired or about to')]
}

export type DnsAnswer
  = | { kind: 'addresses', addresses: string[] }
    | { kind: 'missing' }
    | { kind: 'unanswered' }

type DnsResolver = Pick<Resolver, 'resolve4' | 'resolve6' | 'cancel'>

/** The name servers' own answer, cut off at `timeoutMs`; unlike `lookup` it can be cancelled. */
export async function resolveHostname(host: string, timeoutMs = 3000, resolver: DnsResolver = new Resolver({ timeout: 1400, tries: 2 })): Promise<DnsAnswer> {
  const timer = setTimeout(() => resolver.cancel(), timeoutMs)
  try {
    const answers = await Promise.allSettled([resolver.resolve4(host), resolver.resolve6(host)])
    const addresses = answers.flatMap(answer => answer.status === 'fulfilled' ? answer.value : [])
    if (addresses.length > 0)
      return { kind: 'addresses', addresses }
    const none = answers.every(answer => answer.status === 'rejected' && ['ENOTFOUND', 'ENODATA'].includes((answer.reason as NodeJS.ErrnoException).code ?? ''))
    return none ? { kind: 'missing' } : { kind: 'unanswered' }
  }
  finally {
    clearTimeout(timer)
  }
}

/** One spelling per address: an IPv6 one has many, and an interface's carries a zone. */
function canonical(address: string): string {
  const bare = address.replace(/%.*$/, '').toLowerCase()
  return bare.includes(':') ? new URL(`http://[${bare}]/`).hostname.slice(1, -1) : bare
}

export function dnsFindings(
  answers: ReadonlyArray<{ host: string, answer: DnsAnswer }>,
  machine: readonly string[],
  /** As the panel's dynamic DNS detected them: nothing is asked of another service here. */
  publicAddresses: readonly string[],
): Finding[] {
  const local = new Set(machine.map(canonical))
  const known = new Set(publicAddresses.map(canonical))
  const findings = answers.flatMap(({ host, answer }): Finding[] => {
    if (answer.kind === 'unanswered')
      return [unchecked('proxy.dns', `whether ${host} resolves`, { detail: 'no name server answered in time' })]
    if (answer.kind === 'missing')
      return [problem('proxy.dns', `${host} does not resolve`, { fix: 'add an A or AAAA record for it at your DNS provider, or add the host to Dynamic DNS' })]
    const addresses = answer.addresses.map(canonical)
    if (addresses.some(address => local.has(address) || known.has(address)))
      return []
    const families = new Set([...known].map(address => address.includes(':')))
    const shown = addresses.join(', ')
    if (!addresses.some(address => families.has(address.includes(':'))))
      return [unchecked('proxy.dns', `whether ${host} points here`, { detail: `it resolves to ${shown}, not an address of this machine, and its public address is not known (dynamic DNS detects it)` })]
    return [warning('proxy.dns', `${host} does not point to this machine`, {
      detail: `it resolves to ${shown}; this machine's public address is ${[...known].join(', ')}`,
      fix: 'point its record here; a CDN or tunnel in front of it also explains this',
    })]
  })
  return findings.length > 0 ? findings : [passed('proxy.dns', answers.length === 0 ? 'no route has a public hostname' : 'every public hostname resolves to this machine')]
}
