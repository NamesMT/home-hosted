/** A host that swallows packets must not use up the whole wait on one attempt. */
const ATTEMPT_TIMEOUT_MS = 2_000

/**
 * Whether a panel answers at `url` now. From a page on another origin the browser hides the answer
 * (`no-cors`), so there any answer counts.
 */
export async function endpointAnswers(url: string): Promise<boolean> {
  const page = (globalThis as { location?: { origin: string } }).location?.origin
  const crossOrigin = page !== undefined && new URL(url).origin !== page
  try {
    const response = await fetch(`${url}/api/auth/session`, {
      cache: 'no-store',
      signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      ...(crossOrigin ? { mode: 'no-cors' } : {}),
    })
    return response.ok || response.type === 'opaque'
  }
  catch {
    return false
  }
}

/** Waits for a just-moved endpoint to answer, so a redirect does not race the rebind. */
export async function waitForEndpoint(url: string, timeoutMs = 8000): Promise<boolean> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (await endpointAnswers(url))
      return true
    if (Date.now() > deadline)
      return false
    await new Promise(resolve => setTimeout(resolve, 250))
  }
}
