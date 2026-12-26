import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import { secretEqual } from '#src/helpers/secret-compare'
import { isRecord } from '#src/shared/shape'

/** What a Git host's webhook says, and whether it is that host: GitHub, the hosts that sign as it does, Gogs and GitLab. Pure. */

type HeaderReader = (name: string) => string | undefined

/**
 * Signed with the secret over the exact bytes sent; some hosts sign the JSON inside a form instead of the form.
 * GitLab sends the secret itself.
 */
export function isSignedBy(secret: string, header: HeaderReader, body: Uint8Array): boolean {
  if (secret.length === 0)
    return false
  const isSignatureOf = (signature: string, signed: Uint8Array | string): boolean =>
    secretEqual(signature.toLowerCase(), crypto.createHmac('sha256', secret).update(signed).digest('hex'))
  const signature = header('x-hub-signature-256')?.replace(/^sha256=/, '')
    ?? header('x-gogs-signature')
  if (signature !== undefined)
    return isSignatureOf(signature, body) || (isForm(header) && isSignatureOf(signature, payloadText(header, body)))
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
  const payload = readPayload(header, body)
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

function isForm(header: HeaderReader): boolean {
  return header('content-type')?.toLowerCase().startsWith('application/x-www-form-urlencoded') === true
}

/** GitHub sends JSON inside a form unless told otherwise. */
function payloadText(header: HeaderReader, body: Uint8Array): string {
  const text = Buffer.from(body).toString('utf8')
  return isForm(header) ? new URLSearchParams(text).get('payload') ?? '' : text
}

function readPayload(header: HeaderReader, body: Uint8Array): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(payloadText(header, body))
    return isRecord(parsed) ? parsed : null
  }
  catch {
    return null
  }
}
