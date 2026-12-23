import type { ControlEndpoint } from '#src/services/control-server'
import type { Bind } from '#src/shared/contracts'
import { bindHost, displayHost } from '#src/helpers/bind'

export interface NextListener {
  host: Bind
  port: number
  protocol: 'http' | 'https'
}

/**
 * Where a page open at `origin` finds the panel once its listener has moved. The name it already uses is
 * kept while the new bind still answers there: a move to `lan` must not send a browser on this machine to
 * some other interface, where it is signed out and may not be able to go.
 */
export function urlAfterMove(origin: string | undefined, live: Readonly<ControlEndpoint>, next: NextListener): string {
  const fallback = `${next.protocol}://${displayHost(next.host)}:${next.port}`
  if (origin === undefined || !URL.canParse(origin))
    return fallback
  const page = new URL(origin)
  const port = page.port.length > 0 ? Number(page.port) : page.protocol === 'https:' ? 443 : 80
  // Not what the panel listens on: a proxy or a tunnel is in between, and its address does not move.
  if (port !== live.port || page.protocol !== `${live.protocol}:`)
    return page.origin
  return next.host === live.host || answersAt(page.hostname, bindHost(next.host)) ? `${next.protocol}://${page.hostname}:${next.port}` : fallback
}

function answersAt(hostname: string, bound: string): boolean {
  if (bound === '0.0.0.0' || bound === hostname)
    return true
  return bound === '127.0.0.1' && hostname === 'localhost'
}
