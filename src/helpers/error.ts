import type { ErrorHandler as HonoErrorHandler } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import { DetailedError } from '@namesmt/utils'
import { HTTPException } from 'hono/http-exception'
import { ConfigError } from '#src/config/settings'
import { logger } from '#src/helpers/logger'

/** The one error envelope this API speaks: `{ message, code, detail? }`. Fail with a `DetailedError`. */
export interface ApiErrorBody {
  message: string
  code: string
  detail?: unknown
}

/**
 * What to throw for a failed store write. A `ConfigError` becomes `code`, or `409
 * CONFIG_CHANGED_ON_DISK` when the file was edited since the panel read it (a retry succeeds);
 * anything else comes back unchanged.
 */
export function configFailure(error: unknown, code: string, statusCode = 400): unknown {
  if (!(error instanceof ConfigError))
    return error
  if (error.code === 'CONFIG_CHANGED_ON_DISK' || error.code === 'STALE_PREVIEW')
    return new DetailedError(error.message, { statusCode: 409, code: error.code })
  return new DetailedError(error.message, { statusCode, code })
}

const ROUTE_INDEX_PATH = '/openapi/index.json'

/** A miss under `/api` names the route list: a guessed route name is the usual cause. */
export function noRoute(method: string, pathname: string): DetailedError {
  const isApi = pathname === '/api' || pathname.startsWith('/api/')
  return new DetailedError(
    isApi ? `no route for ${method} ${pathname} — ${ROUTE_INDEX_PATH} lists every route` : `no route for ${method} ${pathname}`,
    { statusCode: 404, code: 'NOT_FOUND', ...(isApi ? { detail: { routes: ROUTE_INDEX_PATH } } : {}) },
  )
}

export const errorHandler: HonoErrorHandler = (raw, c) => {
  const error: unknown = raw instanceof ConfigError && raw.code === 'CONFIG_CHANGED_ON_DISK' ? configFailure(raw, raw.code) : raw
  const body = toErrorBody(error)
  const status = statusOf(error)

  if (status >= 500)
    logger.error(`${c.req.method} ${new URL(c.req.url).pathname} failed:`, error)
  else
    logger.debug(`${c.req.method} ${new URL(c.req.url).pathname} → ${status} ${body.message}`)

  return c.json(body, status)
}

export function toErrorBody(error: unknown): ApiErrorBody {
  // Hono's own 400s (malformed JSON, an unparsable form) are client input.
  if (error instanceof HTTPException)
    return { message: error.message, code: error.status === 400 ? 'INVALID_INPUT' : 'HTTP_EXCEPTION' }

  // A name check, not `instanceof`: the error may come from another module instance.
  if (isDetailedError(error)) {
    return {
      message: error.message,
      code: error.code ?? 'DETAILED_ERROR',
      ...(error.detail === undefined ? {} : { detail: error.detail }),
    }
  }

  if (error instanceof Error)
    return { message: error.message, code: error.name === 'Error' ? 'INTERNAL_ERROR' : error.name.toUpperCase() }

  return { message: String(error), code: 'INTERNAL_ERROR' }
}

function isDetailedError(error: unknown): error is DetailedError {
  return error instanceof Error && error.name === 'DetailedError' && 'statusCode' in error
}

function statusOf(error: unknown): ContentfulStatusCode {
  const candidate = (error as { statusCode?: unknown, status?: unknown })?.statusCode ?? (error as { status?: unknown })?.status
  const status = typeof candidate === 'number' ? candidate : 500
  return status >= 400 && status <= 599 ? (status as ContentfulStatusCode) : 500
}
