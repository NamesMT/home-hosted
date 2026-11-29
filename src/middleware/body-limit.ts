import type { MiddlewareHandler } from 'hono'
import { DetailedError } from '@namesmt/utils'

/** The panel-wide ceiling on a JSON request body, in bytes. File uploads are exempt and set their own. */
export const MAX_JSON_BODY_BYTES = 1024 * 1024

/** Refuses an oversized body before it is read. Runs after the auth guards, so identity is checked first. */
export function createBodyLimitGuard(): MiddlewareHandler {
  return async (c, next) => {
    // An upload route declares its own ceiling; matched by path because this runs before route middleware.
    const pathname = new URL(c.req.url, 'http://localhost').pathname
    if (carriesAnUpload(c.req.method, pathname))
      return next()

    // A chunked body cannot be size-checked without reading it (`hono/body-limit` breaks on srvx), so it is refused.
    if (c.req.header('transfer-encoding') !== undefined) {
      throw new DetailedError(
        'a request body must declare its length — a chunked body cannot be size-checked',
        { statusCode: 411, code: 'LENGTH_REQUIRED' },
      )
    }

    const declared = c.req.header('content-length')
    if (declared === undefined)
      return next()

    const length = Number.parseInt(declared, 10)
    if (Number.isFinite(length) && length > MAX_JSON_BODY_BYTES) {
      throw new DetailedError(
        `the request body is larger than ${Math.round(MAX_JSON_BODY_BYTES / 1024)} KB`,
        { statusCode: 413, code: 'PAYLOAD_TOO_LARGE' },
      )
    }
    return next()
  }
}

/** The two routes whose body is a file rather than JSON, each with its own larger limit. */
function carriesAnUpload(method: string, pathname: string): boolean {
  if (method !== 'POST')
    return false
  return pathname === '/api/backups/restore' || pathname === '/api/settings/ui'
}

/**
 * The same ceiling for a route that carries a file. Counts the stream through a `TransformStream`
 * instead of `hono/body-limit`, whose request re-wrap fails on srvx with a 500.
 */
export function createBodyCeiling(
  maxBytes: number,
  message = `the upload is larger than ${Math.round(maxBytes / 1024 / 1024)}MB`,
  code = 'UPLOAD_TOO_LARGE',
): MiddlewareHandler {
  return async (c, next) => {
    const declared = c.req.header('content-length')
    if (declared !== undefined) {
      const length = Number.parseInt(declared, 10)
      if (Number.isFinite(length) && length > maxBytes) {
        throw new DetailedError(message, { statusCode: 413, code })
      }
      return next()
    }

    const body = c.req.raw.body
    if (body === null)
      return next()

    // Not `tee()`: a second consumer would stall `parseBody()`.
    let size = 0
    let aborted = false
    const counter = new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        size += chunk.byteLength
        if (size > maxBytes) {
          // A stream error would surface as a bare 500, so the flag lets the middleware answer 413 below.
          aborted = true
          controller.error(new Error('the upload exceeded its ceiling'))
          return
        }
        controller.enqueue(chunk)
      },
    })

    c.req.raw = new Request(c.req.raw.url, {
      method: c.req.raw.method,
      headers: c.req.raw.headers,
      body: body.pipeThrough(counter),
      duplex: 'half',
    } as RequestInit)

    const refuse = (): never => {
      throw new DetailedError(message, { statusCode: 413, code })
    }

    try {
      await next()
    }
    catch (error) {
      if (aborted)
        refuse()
      throw error
    }
    // A handler that returned without consuming the stream still crossed the ceiling.
    if (aborted)
      refuse()
  }
}
