import type { WebhookTarget } from '#src/shared/contracts'
import process from 'node:process'
import { expandEnv } from '#src/helpers/env-file'
import { errorMessage } from '#src/shared/error-message'

export interface WebhookOutcome {
  ok: boolean
  error?: string
}

/**
 * The general outbound transport: one HTTP request per target. `format` and `headers` make it
 * fit different services (a JSON receiver vs ntfy with `format: text` and header fields), and
 * `${ENV}` expands in the URL and headers so a token stays out of `settings.json`.
 */

export interface NotificationEventBody {
  title: string
  message: string
  reason: string
  serverId: string
  label: string
  workspaceId?: string
}

export interface WebhookPayload {
  text: string
  content: string
  title: string
  message: string
  reason: string
  server: string | null
  label: string | null
  /** Absent for a test send; a server id is unique only inside its workspace. */
  workspaceId?: string
  at: number
}

/** The JSON body for one event. */
export function webhookPayload(event: NotificationEventBody, now = Date.now()): WebhookPayload {
  const text = `${event.title}\n${event.message}`
  return {
    text,
    // Slack reads `text`; Discord reads `content`. One body serves both.
    content: text,
    title: event.title,
    message: event.message,
    reason: event.reason,
    server: event.serverId.length > 0 ? event.serverId : null,
    label: event.label.length > 0 ? event.label : null,
    ...(event.workspaceId === undefined ? {} : { workspaceId: event.workspaceId }),
    at: now,
  }
}

/**
 * What `Headers` will refuse (a name with a space or non-ASCII, a value above `0xFF` such as an
 * emoji), decided here so the refusal quotes the line.
 */
function headerProblem(name: string, value: string): string | null {
  // RFC 9110 `token`: visible ASCII minus the separators. A colon cannot appear (it splits the
  // line), so this is the set `Headers` accepts with the space and the high bytes taken out.
  // eslint-disable-next-line regexp/prefer-w, regexp/use-ignore-case -- the set is `token`, not a word
  if (!/^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/.test(name))
    return `"${name}" is not a valid header name`
  for (const char of value) {
    if (char.codePointAt(0)! > 0xFF)
      return `the "${name}" value holds a character a header cannot carry (${char}) — headers are bytes, so encode it (ntfy reads \`=?UTF-8?B?…?=\`) or use format: json, which carries text in the body`
  }
  return null
}

/**
 * `Name: value` lines into a header map; only the first colon separates. `vars` expands `${ENV}` in
 * the values; an undefined name is left as written and listed in `unexpanded`.
 */
export function parseHeaders(
  text: string,
  vars: Record<string, string | undefined> = process.env,
): { headers: Record<string, string>, errors: string[], unexpanded: string[] } {
  const headers: Record<string, string> = {}
  const errors: string[] = []
  const unexpanded: string[] = []
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    if (trimmed.length === 0 || trimmed.startsWith('#'))
      continue
    const at = trimmed.indexOf(':')
    if (at <= 0) {
      errors.push(`"${trimmed}" is not a "Name: value" header`)
      continue
    }
    const name = trimmed.slice(0, at).trim()
    const value = expandEnv(trimmed.slice(at + 1).trim(), vars)
    // An unexpanded `${…}` is not validated as a byte string: the environment may still fill it.
    if (value.includes('${')) {
      unexpanded.push(name)
    }
    else {
      const problem = headerProblem(name, value)
      if (problem !== null) {
        errors.push(problem)
        continue
      }
    }
    headers[name] = value
  }
  return { headers, errors, unexpanded }
}

export function targetProblem(target: Pick<WebhookTarget, 'url' | 'headers'>, options: { requireUrl?: boolean } = {}): string | null {
  const url = target.url.trim()
  if (url.length === 0)
    return options.requireUrl === false ? null : 'no URL configured'

  let parsed: URL
  try {
    parsed = new URL(url)
  }
  catch {
    return 'the URL is not valid'
  }
  // A file: or javascript: target is not a receiver.
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return `the URL must be http or https, not ${parsed.protocol}`

  // An unexpanded `${NAME}` in a header is reported, or the literal would be sent as the credential.
  const { errors, unexpanded } = parseHeaders(target.headers)
  const problems = [...errors, ...(unexpanded.length > 0
    ? [`the ${unexpanded.map(name => `"${name}"`).join(', ')} header still holds an unexpanded placeholder — an environment variable in it is not set`]
    : [])]
  return problems.length > 0 ? problems.join('; ') : null
}

export async function sendWebhook(
  target: Pick<WebhookTarget, 'url' | 'method' | 'format' | 'headers'>,
  event: NotificationEventBody,
  fetchImpl?: typeof fetch,
): Promise<WebhookOutcome> {
  const problem = targetProblem(target)
  if (problem !== null)
    return { ok: false, error: problem }

  const { headers, errors } = parseHeaders(target.headers)
  if (errors.length > 0)
    return { ok: false, error: errors.join('; ') }

  const payload = webhookPayload(event)
  const asText = target.format === 'text'
  const body = asText ? payload.message : JSON.stringify(payload)

  // Every message quotes the URL as configured: the expanded one can hold a secret.
  const configured = target.url.trim()
  const url = expandEnv(configured, process.env)
  if (url.includes('${'))
    return { ok: false, error: `the URL still holds an unexpanded placeholder: ${configured}` }

  // A target's own `Content-Type:` replaces the default case-insensitively, keeping the person's
  // spelling; with both, `Headers` would comma-join them into a value no receiver parses.
  const sent: Record<string, string> = { 'content-type': asText ? 'text/plain; charset=utf-8' : 'application/json' }
  for (const [name, value] of Object.entries(headers)) {
    const key = name.toLowerCase()
    for (const existing of Object.keys(sent)) {
      if (existing.toLowerCase() === key)
        delete sent[existing]
    }
    sent[name] = value
  }

  try {
    const response = await (fetchImpl ?? fetch)(url, {
      method: target.method,
      headers: sent,
      body,
      signal: AbortSignal.timeout(10_000),
      // Never followed: a redirect would carry the credential headers to another origin, or to http.
      redirect: 'manual',
    })

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get('location')
      return { ok: false, error: `answered ${response.status}, a redirect${location === null ? '' : ` to ${location.slice(0, 200)}`} — not followed; set the URL to the final address` }
    }
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      const trimmed = detail.trim().slice(0, 200)
      return { ok: false, error: `answered ${response.status}${trimmed.length > 0 ? `: ${trimmed}` : ''}` }
    }
    return { ok: true }
  }
  catch (error) {
    return { ok: false, error: errorMessage(error).replaceAll(url, configured) }
  }
}
