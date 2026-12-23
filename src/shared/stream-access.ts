import type { SessionView } from './contracts'
import { AuthRequiredError, LocalOnlyError } from './api-client'

/**
 * What the shell does about the live stream. A value rather than two flags: with authentication off
 * `authRequired` *and* `authenticated` stay false from the first paint, so a watcher on those flags
 * alone never runs and the stream never opens.
 */
export type StreamDecision = 'wait' | 'connect' | 'login'

export function streamDecision(session: SessionView | null): StreamDecision {
  if (session === null)
    return 'wait'
  return session.authRequired && !session.authenticated ? 'login' : 'connect'
}

/**
 * What a UI does once the browser has given up on an event stream (`EventSource` never reports the
 * status): signed out goes to login, a 401 signing in cannot fix (`LocalOnlyError`) stops, else retry.
 */
export type StreamRecovery = { action: 'retry' } | { action: 'login' } | { action: 'refused', message: string }

export async function streamRecovery(fetchSession: () => Promise<SessionView>, probe: () => Promise<unknown>): Promise<StreamRecovery> {
  let session: SessionView
  try {
    session = await fetchSession()
  }
  catch {
    // Unreachable: keep retrying.
    return { action: 'retry' }
  }
  if (session.authRequired && !session.authenticated)
    return { action: 'login' }
  try {
    await probe()
  }
  catch (error) {
    if (error instanceof AuthRequiredError)
      return { action: 'login' }
    if (error instanceof LocalOnlyError)
      return { action: 'refused', message: error.message }
  }
  return { action: 'retry' }
}
