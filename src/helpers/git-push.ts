import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { secretEqual } from '#src/helpers/secret-compare'
import { isRecord } from '#src/shared/shape'

/** What a Git host's webhook says, and whether it is that host: GitHub, the hosts that sign as it does, Gogs and GitLab. Pure. */

type HeaderReader = (name: string) => string | undefined

/** Signed with the secret over the exact bytes sent. GitLab sends the secret itself instead. */
export function isSignedBy(secret: string, header: HeaderReader, body: Uint8Array): boolean {
  if (secret.length === 0)
    return false
  const digest = crypto.createHmac('sha256', secret).update(body).digest('hex')
  const signature = header('x-hub-signature-256')?.replace(/^sha256=/, '')
    ?? header('x-gogs-signature')
  if (signature !== undefined)
    return secretEqual(signature.toLowerCase(), digest)
  const token = header('x-gitlab-token')
  return token !== undefined && secretEqual(token, secret)
}

/** `ignored` says why a genuine delivery deploys nothing. */
export type GitDelivery = { push: true, branch?: string } | { push: false, ignored: string }

/**
 * Reads a delivery whose signature was checked. One with neither an event name nor a `ref` is a script's
 * own signed request, and deploys. `wanted` absent means the repository's default branch.
 */
export function readDelivery(header: HeaderReader, body: Uint8Array, wanted?: string): GitDelivery {
  const event = header('x-github-event') ?? header('x-gogs-event') ?? header('x-gitlab-event')
  if (event !== undefined && !['push', 'push hook'].includes(event.toLowerCase()))
    return { push: false, ignored: event.toLowerCase() === 'ping' ? 'ping' : 'not a push' }
  const payload = readPayload(header('content-type') ?? '', body)
  const ref = payload?.ref
  if (typeof ref !== 'string')
    return event === undefined ? { push: true } : { push: false, ignored: 'the push names no branch' }
  if (!ref.startsWith('refs/heads/'))
    return { push: false, ignored: 'not a branch' }
  if (payload!.deleted === true || (typeof payload!.after === 'string' && /^0+$/.test(payload!.after)))
    return { push: false, ignored: 'the branch was deleted' }
  const branch = ref.slice('refs/heads/'.length)
  const main = defaultBranch(payload!)
  if (wanted === undefined && main === undefined)
    return { push: false, ignored: 'the push does not say which branch is the default one — set deploy.hookBranch' }
  if (branch !== (wanted ?? main))
    return { push: false, ignored: `a push to another branch than ${wanted ?? main}` }
  return { push: true, branch }
}

function defaultBranch(payload: Record<string, unknown>): string | undefined {
  for (const key of ['repository', 'project']) {
    const from = payload[key]
    if (isRecord(from) && typeof from.default_branch === 'string' && from.default_branch.length > 0)
      return from.default_branch
  }
  return undefined
}

/** GitHub sends JSON inside a form unless told otherwise. */
function readPayload(contentType: string, body: Uint8Array): Record<string, unknown> | null {
  const text = Buffer.from(body).toString('utf8')
  try {
    const parsed: unknown = JSON.parse(contentType.startsWith('application/x-www-form-urlencoded') ? new URLSearchParams(text).get('payload') ?? '' : text)
    return isRecord(parsed) ? parsed : null
  }
  catch {
    return null
  }
}
