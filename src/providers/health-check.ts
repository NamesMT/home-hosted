import type { HttpCheckConfig } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import http from 'node:http'
import https from 'node:https'
import { probePort } from '#src/providers/port'
import { errorMessage } from '#src/shared/error-message'

export interface HealthProbeResult {
  healthy: boolean
  ms: number
  detail: string
}

export async function probeTcp(host: string, port: number, timeoutMs: number): Promise<HealthProbeResult> {
  const started = Date.now()
  const accepting = await probePort(host, port, timeoutMs)
  const ms = Date.now() - started
  return { healthy: accepting, ms, detail: accepting ? 'port accepted a connection' : 'port did not accept a connection' }
}

export interface HttpProbeOptions extends Pick<HttpCheckConfig, 'scheme' | 'allowInvalidCert' | 'path' | 'method' | 'expectBody' | 'expectStatusBelow'> {
  /** `null` counts as "not set", so a value saved by the UI can be cleared again. */
  expectStatus?: number | null
  timeoutMs: number
}

/**
 * How much of a response body a probe reads. Also a safety cap: `http.request`'s `timeout` is idle-only,
 * so an endless stream grew a string until V8 threw inside the data handler and killed the panel.
 */
const MAX_BODY_BYTES = 1_000_000

/**
 * One request/response, capped at `timeoutMs` and `MAX_BODY_BYTES`. Not `fetch`: it cannot accept a
 * self-signed or local-CA certificate, the normal case for a home backend.
 */
function request(
  url: URL,
  method: 'GET' | 'HEAD',
  allowInvalidCert: boolean,
  timeoutMs: number,
): Promise<{ status: number, body: string, truncated: boolean }> {
  return new Promise((resolve, reject) => {
    const secure = url.protocol === 'https:'
    let req: http.ClientRequest
    // Every path settles through these, so the deadline is always cleared and a second settlement is dropped.
    let settled = false
    let deadline: NodeJS.Timeout
    const finish = (value: { status: number, body: string, truncated: boolean }): void => {
      if (settled)
        return
      settled = true
      clearTimeout(deadline)
      resolve(value)
    }
    const fail = (error: unknown): void => {
      if (settled)
        return
      settled = true
      clearTimeout(deadline)
      reject(error instanceof Error ? error : new Error(String(error)))
    }

    /**
     * The whole exchange, not just the socket: the request's `timeout` is idle-only, so a dripping
     * server would hang the awaited probe and the supervisor's tick.
     */
    deadline = setTimeout(() => {
      fail(new Error(`no complete response within ${timeoutMs}ms`))
      req.destroy()
    }, timeoutMs)
    deadline.unref()

    req = (secure ? https : http).request({
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method,
      ...(secure && allowInvalidCert ? { rejectUnauthorized: false } : {}),
      timeout: timeoutMs,
    }, (response) => {
      let body = ''
      let bytes = 0
      let truncated = false
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        if (truncated)
          return
        bytes += Buffer.byteLength(chunk)
        if (bytes > MAX_BODY_BYTES) {
          // The assertion runs against this prefix, and the detail says so.
          truncated = true
          body += chunk.slice(0, Math.max(0, MAX_BODY_BYTES - (bytes - Buffer.byteLength(chunk))))
          response.destroy()
          finish({ status: response.statusCode ?? 0, body, truncated })
          return
        }
        body += chunk
      })
      response.once('end', () => {
        if (!truncated)
          finish({ status: response.statusCode ?? 0, body, truncated })
      })
      response.once('error', (error) => {
        if (!truncated)
          fail(error)
      })
    })

    req.once('error', error => fail(error))
    req.once('timeout', () => {
      fail(new Error(`no response within ${timeoutMs}ms`))
      req.destroy()
    })
    req.end()
  })
}

/** Fetches the configured path and asserts the response, so "listening" is not mistaken for "working". */
export async function probeHttp(host: string, port: number, options: HttpProbeOptions): Promise<HealthProbeResult> {
  const started = Date.now()

  try {
    // Inside the `try`: an unparsable host must be a failed probe, not a throw into the tick.
    const url = new URL(`${options.scheme}://${host}:${port}${options.path.startsWith('/') ? options.path : `/${options.path}`}`)
    const response = await request(url, options.method, options.allowInvalidCert, options.timeoutMs)
    const ms = Date.now() - started

    const expected = options.expectStatus ?? null
    if (expected !== null && response.status !== expected) {
      return { healthy: false, ms, detail: `expected status ${expected}, got ${response.status}` }
    }
    if (expected === null && response.status >= options.expectStatusBelow) {
      return { healthy: false, ms, detail: `status ${response.status} is >= ${options.expectStatusBelow}` }
    }

    // A `HEAD` cannot carry a body: the skipped assertion is said in the detail.
    const bodySkipped = options.expectBody.length > 0 && options.method === 'HEAD'
    if (options.expectBody.length > 0 && !bodySkipped) {
      if (!response.body.includes(options.expectBody)) {
        const scope = response.truncated ? ` (only the first ${MAX_BODY_BYTES} bytes were read)` : ''
        return { healthy: false, ms, detail: `body does not contain ${JSON.stringify(options.expectBody)}${scope}` }
      }
    }

    if (bodySkipped)
      return { healthy: true, ms, detail: `HTTP ${response.status} (a HEAD carries no body, so the body check was skipped)` }

    return { healthy: true, ms, detail: `HTTP ${response.status}` }
  }
  catch (error) {
    const ms = Date.now() - started
    const reason = errorMessage(error)
    return { healthy: false, ms, detail: `request failed: ${reason}` }
  }
}

export async function probeHealth(options: {
  mode: 'port' | 'http'
  hosts: string[]
  port: number
  timeoutMs: number
  http: Pick<HttpCheckConfig, 'scheme' | 'allowInvalidCert' | 'path' | 'method' | 'expectBody' | 'expectStatusBelow'> & { expectStatus?: number | null }
}): Promise<HealthProbeResult> {
  let last: HealthProbeResult = { healthy: false, ms: 0, detail: 'not probed' }

  // Loopback first, so a server bound to one address is still probed where it listens.
  for (const host of options.hosts) {
    const result = options.mode === 'http'
      ? await probeHttp(host, options.port, { ...options.http, timeoutMs: options.timeoutMs })
      : await probeTcp(host, options.port, options.timeoutMs)
    if (result.healthy)
      return result
    last = result
  }

  return last
}
