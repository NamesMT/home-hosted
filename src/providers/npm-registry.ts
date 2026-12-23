import type { UpgradeNote } from '#src/helpers/update-notice'
import { Buffer } from 'node:buffer'
import { isReleaseVersion, isVersion, parseUpgradeNotes } from '#src/helpers/update-notice'
import { isRecord } from '#src/shared/shape'

/** One version's manifest, a few KB; the full package document grows with every release. */
export const LATEST_MANIFEST_URL = 'https://registry.npmjs.org/home-hosted/latest'
const TIMEOUT_MS = 10_000
const MAX_BYTES = 256 * 1024

/** The messages are ours: the state frame shows them, so nothing the server sent goes in. */
class RegistryError extends Error {}

export interface LatestRelease {
  /** `null` when the registry's `latest` is a prerelease: nothing to offer. */
  version: string | null
  notes: UpgradeNote[]
}

export interface LatestReleaseOptions {
  signal: AbortSignal
  /** A test's stub registry. */
  url?: string
  timeoutMs?: number
}

/** Asks the registry which release is `latest`. Sends nothing about this machine or panel. */
export async function fetchLatestRelease(options: LatestReleaseOptions): Promise<LatestRelease> {
  const timeoutMs = options.timeoutMs ?? TIMEOUT_MS
  let body: unknown
  try {
    const response = await fetch(options.url ?? LATEST_MANIFEST_URL, {
      headers: { accept: 'application/json' },
      redirect: 'error',
      // Covers the body too, so a trickled answer cannot outlive it.
      signal: AbortSignal.any([options.signal, AbortSignal.timeout(timeoutMs)]),
    })
    if (!response.ok) {
      await response.body?.cancel()
      throw new RegistryError(`the npm registry answered HTTP ${response.status}`)
    }
    body = parseJson(await readLimited(response))
  }
  catch (error) {
    if (error instanceof RegistryError)
      throw error
    if (error instanceof Error && error.name === 'TimeoutError')
      throw new RegistryError(`the npm registry did not answer within ${timeoutMs / 1000}s`)
    const code = ((error as Error).cause as NodeJS.ErrnoException | undefined)?.code
    throw new RegistryError(`could not reach the npm registry${typeof code === 'string' ? ` (${code})` : ''}`)
  }

  if (!isRecord(body) || body.name !== 'home-hosted' || !isVersion(body.version))
    throw new RegistryError('the npm registry sent an answer this panel cannot read')
  return {
    version: isReleaseVersion(body.version) ? body.version : null,
    notes: parseUpgradeNotes(body.upgradeNotes),
  }
}

/** Counted after decompression, so a small compressed answer cannot expand past the limit. */
async function readLimited(response: Response): Promise<string> {
  const chunks: Uint8Array[] = []
  let received = 0
  for await (const chunk of response.body ?? []) {
    received += chunk.length
    if (received > MAX_BYTES)
      throw new RegistryError(`the npm registry sent more than ${MAX_BYTES / 1024} KB`)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks).toString('utf8')
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text)
  }
  catch {
    throw new RegistryError('the npm registry sent an answer this panel cannot read')
  }
}
