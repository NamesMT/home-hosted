import type { ControlView, SettingsPatch } from '@shared/contracts'
import { endpointAnswers, waitForEndpoint } from '@shared/endpoint'

/** What the settings and TLS routes say about the listener. */
export interface ListenerMove {
  rebinding: boolean
  targetUrl: string | null
  control: { url: string }
}

/** `leaving`: the browser is already on its way to the new address. */
export type MoveOutcome = 'reconnected' | 'leaving' | 'failed'

/** The answer precedes the move, so asking at once would find the listener that is about to close. */
const SETTLE_MS = 400
const POLL_MS = 250

const pause = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

/** The origin this page has to be at after the move, or `null` when nothing moves. */
export function moveTarget(move: ListenerMove): string | null {
  return move.rebinding ? new URL(move.targetUrl ?? move.control.url).origin : null
}

/** Whether the panel listens the way it was asked to: one that cannot goes back, and so do its settings. */
export function moveKept(asked: SettingsPatch['control'], now: ControlView): boolean {
  return (asked?.host ?? now.host) === now.host
    && (asked?.port ?? now.port) === now.port
    && (asked?.tls?.enabled ?? now.tls.enabled) === now.tls.enabled
    && (asked?.auth?.trustProxy ?? now.auth.trustProxy) === now.auth.trustProxy
}

/** Waits for the panel at `target`, and takes this page there when that is another address. */
export async function followMove(target: string, timeoutMs = 10_000): Promise<MoveOutcome> {
  const { origin, protocol, pathname, search, hash } = window.location
  await pause(SETTLE_MS)
  if (target === origin)
    return await waitForEndpoint(target, timeoutMs) ? 'reconnected' : 'failed'

  // A script cannot reach https behind a certificate the browser does not trust yet, nor http from an
  // https page. A person can, so there it is enough that the panel has left this address.
  const blind = target.startsWith('https:') || protocol === 'https:'
  const deadline = Date.now() + timeoutMs
  let gone = 0
  while (Date.now() < deadline) {
    const arrived = await endpointAnswers(target)
    if (!arrived && blind)
      gone = await endpointAnswers(origin) ? 0 : gone + 1
    if (arrived || gone >= 3) {
      window.location.replace(`${target}${pathname}${search}${hash}`)
      return 'leaving'
    }
    await pause(POLL_MS)
  }
  return 'failed'
}
