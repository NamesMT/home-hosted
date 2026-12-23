import type { ProxyRoute } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { FALLBACK_NAME } from '#src/services/proxy-config'
import { routeHostKey } from '#src/shared/proxy-form'

/** The certificates the engine obtained and keeps in its own storage; dropping one makes it ask the CA again. */

/** Removes the engine's stored certificates for one name, and nothing else. */
export function forgetStoredCertificates(engineDir: string, name: string): void {
  // Caddy's storage keys are lower-case, whatever case the route was typed in.
  const host = routeHostKey(name)
  const root = path.join(engineDir, 'data', 'certificates')
  let issuers: string[]
  try {
    issuers = fs.readdirSync(root)
  }
  catch {
    // Nothing stored yet: the next attempt is already a fresh one.
    return
  }
  for (const issuer of issuers) {
    const dir = path.join(root, issuer, host)
    // A second belt: the host comes from the route table, not a request.
    if (!dir.startsWith(`${root}${path.sep}`))
      continue
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

/**
 * Certificates the engine holds for names it no longer serves, so a re-added route asks the CA again.
 * A disabled route keeps its pair.
 */
export function sweepUnroutedCertificates(engineDir: string, routes: readonly ProxyRoute[]): number {
  const managed = new Set(routes.filter(route => route.tls !== 'off').map(route => routeHostKey(route.host)))
  // The bare-IP fallback name is not a route, but the engine manages its certificate.
  managed.add(FALLBACK_NAME.toLowerCase())

  const root = path.join(engineDir, 'data', 'certificates')
  let issuers: string[]
  try {
    issuers = fs.readdirSync(root)
  }
  catch {
    return 0
  }

  let removed = 0
  for (const issuer of issuers) {
    const dir = path.join(root, issuer)
    let hosts: fs.Dirent[]
    try {
      hosts = fs.readdirSync(dir, { withFileTypes: true })
    }
    catch {
      continue
    }
    for (const host of hosts) {
      if (!host.isDirectory() || managed.has(host.name.toLowerCase()))
        continue
      fs.rmSync(path.join(dir, host.name), { recursive: true, force: true })
      removed += 1
    }
  }
  return removed
}
