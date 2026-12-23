import type { ProxyConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { writeFileAtomic } from '#src/helpers/atomic'
import { inspectNanny, readNannyState } from '#src/providers/nanny'
import { isPortFree, listPortHolders } from '#src/providers/port'
import { boundPorts } from '#src/services/proxy-config'
import { engineStatePath, PROXY_ID } from '#src/services/proxy-engine-process'
import { lazy } from '#src/shared/lazy'

/** The ports the engine bound, and whether it may bind the ones a configuration asks for. */

/**
 * The ports the engine actually bound. `null` means the document did not listen there, which is not
 * the same as configured: treating it as bound admits a stranger standing on that port.
 */
const appliedRecordSchema = lazy(() => type({
  httpPort: '1 <= number.integer <= 65535 | null',
  httpsPort: '1 <= number.integer <= 65535 | null',
  at: 'number',
}).onUndeclaredKey('reject'))

export function appliedRecordPath(stateDir: string): string {
  return path.join(stateDir, 'applied.json')
}

/** The ports the engine last bound — `null` for a configured port the document did not bind. */
export function readApplied(stateDir: string): { httpPort: number | null, httpsPort: number | null } | null {
  try {
    const parsed = appliedRecordSchema(JSON.parse(fs.readFileSync(appliedRecordPath(stateDir), 'utf8')))
    return parsed instanceof type.errors ? null : { httpPort: parsed.httpPort, httpsPort: parsed.httpsPort }
  }
  catch {
    return null
  }
}

function appliedPorts(stateDir: string): number[] {
  const applied = readApplied(stateDir)
  return applied === null ? [] : [applied.httpPort, applied.httpsPort].filter(port => port !== null)
}

/**
 * Records the ports the document actually binds; a configured port it does not bind is `null`. The
 * port preflight trusts this record, so a wrong number admits a stranger.
 */
export function recordApplied(stateDir: string, config: ProxyConfig, rendered: Record<string, unknown>): void {
  const bound = boundPorts(rendered)
  const httpPort = bound.includes(config.httpPort) ? config.httpPort : null
  const httpsPort = bound.includes(config.httpsPort) ? config.httpsPort : null
  writeFileAtomic(appliedRecordPath(stateDir), `${JSON.stringify({ httpPort, httpsPort, at: Date.now() })}\n`, { mode: 0o600 })
}

/**
 * May the engine bind these ports? A capped engine is non-dumpable, so `listPortHolders` cannot see
 * it: an unattributable holder is ours only when the engine is live and its applied record binds that
 * port. An attributable pid that is not the engine is always foreign.
 */
export async function assertPortsFree(stateDir: string, ...ports: number[]): Promise<void> {
  const state = readNannyState(engineStatePath(stateDir))
  const status = state === null ? 'gone' : await inspectNanny(state, PROXY_ID, { statePath: engineStatePath(stateDir) })
  // An orphan is an engine that outlived its nanny: it still holds its ports.
  const live = status === 'live' || status === 'orphan'
  // The applied record, not `engineRoutes()`: a stopped upstream would empty that set.
  const binds = appliedPorts(stateDir)
  const enginePids = state === null ? [] : [state.nannyPid, state.childPid].filter((pid): pid is number => pid !== null)

  for (const port of ports) {
    if (await isPortFree(port))
      continue
    const holders = await listPortHolders(port)
    if (holders.some(pid => enginePids.includes(pid)))
      continue
    // Unattributable: ours only if the engine is live *and* binds the port. A foreign pid never is.
    if (holders.length === 0 && live && binds.includes(port))
      continue
    throw new DetailedError(
      `port ${port} is already in use${describeHolders(stateDir, port, holders)} — stop what holds it, or set another port in the reverse proxy settings`,
      { statusCode: 409, code: 'PROXY_PORT_IN_USE', detail: { port, holders } },
    )
  }
}

/** Who holds a busy port. An empty holder list means uninspectable (a capped engine, a docker proxy), never idle. */
function describeHolders(stateDir: string, port: number, holders: number[]): string {
  if (holders.length > 0)
    return ` (pid ${holders.join(', ')})`
  const state = readNannyState(engineStatePath(stateDir))
  // The engine's own ports were accepted earlier, so this is not the engine.
  if (state !== null) {
    const bound = appliedPorts(stateDir)
    return bound.length === 0
      ? ' — the listener cannot be identified by this user (a process carrying cap_net_bind_service is non-dumpable), and the engine has no applied ports to match it against'
      : ` — the listener cannot be identified by this user (a process carrying cap_net_bind_service is non-dumpable), and the panel's engine binds :${bound.join('/')}, not this port`
  }
  return ' — the socket cannot be inspected by this user, so the holder cannot be named'
}
