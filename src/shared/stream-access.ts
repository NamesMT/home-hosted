import type { SessionView } from './contracts'
import { AuthRequiredError, LocalOnlyError } from './api-client'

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
