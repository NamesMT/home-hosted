import type { Context } from 'hono'
import fs from 'node:fs'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { Hono } from 'hono'

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
}

export interface StaticRouteOptions {
  /** Resolved per request, so a UI installed at runtime takes effect on refresh. */
  dir: string | (() => string)
  entry?: string
}

/**
 * Serves the built control UI and falls back to `index.html` for client routes, so a deep URL works
 * after a refresh. A missing file is a 404, never HTML.
 */
export function createStaticRoute(options: StaticRouteOptions): Hono {
  const route = new Hono()
  const entry = options.entry ?? 'index.html'
  const currentRoot = (): string => path.resolve(typeof options.dir === 'function' ? options.dir() : options.dir)

  route.get('*', async (c) => {
    const root = currentRoot()
    const pathname = safeDecode(new URL(c.req.url).pathname)
    if (pathname === null)
      return c.text('bad path', 400)

    // An unmatched `/api` path is a client mistake, never a UI route.
    if (isApiPath(pathname))
      throw noRoute(c)

    const file = resolveWithin(root, pathname)
    if (file === null)
      throw noRoute(c)
    const response = await serveFile(c, file, pathname)
    if (response !== null)
      return response

    if (!isClientRoute(pathname, c.req.header('accept')))
      throw noRoute(c)

    const indexFile = path.join(root, entry)
    if (fs.existsSync(indexFile)) {
      const response = await serveFile(c, indexFile, '/')
      if (response !== null)
        return response
    }

    return c.text('no UI is installed — build one and upload it under Settings → Interface', 503)
  })

  // Non-GET methods that got here matched no route: answer the API's envelope.
  route.all('*', (c) => {
    throw noRoute(c)
  })

  return route
}

/** A miss under `/api` names the route list: a guessed route name is the usual cause. */
export const ROUTE_INDEX_PATH = '/openapi/index.json'

function noRoute(c: Context): DetailedError {
  const pathname = new URL(c.req.url).pathname
  const isApi = pathname === '/api' || pathname.startsWith('/api/')
  return new DetailedError(
    isApi ? `no route for ${c.req.method} ${pathname} — ${ROUTE_INDEX_PATH} lists every route` : `no route for ${c.req.method} ${pathname}`,
    { statusCode: 404, code: 'NOT_FOUND', ...(isApi ? { detail: { routes: ROUTE_INDEX_PATH } } : {}) },
  )
}

/** The panel's own JSON surfaces: never a UI route, so a miss there is a 404, not `index.html`. */
const API_PREFIXES = ['/api', '/_hh', '/_acme', '/openapi']

function isApiPath(pathname: string): boolean {
  return API_PREFIXES.some(prefix => pathname === prefix || pathname.startsWith(`${prefix}/`))
}

function safeDecode(value: string): string | null {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return null
  }
}

/**
 * Whether a missing path may be answered with `index.html`: a page, not a file request, and never
 * anything under `/assets/`.
 */
function isClientRoute(pathname: string, accept: string | undefined): boolean {
  if (pathname.startsWith('/assets/'))
    return false
  return path.extname(pathname) === '' || (accept ?? '').includes('text/html')
}

/**
 * Whether a name under `/assets/` is content-hashed (Vite's `[name]-<hash>[ext]`, 8 base64url
 * characters) and so safe to cache for a year. Requiring a letter and an upper-case character or
 * digit keeps `logo-20240101.svg` out; a miss only costs a revalidation.
 */
const CHUNK_HASH = /-[\w-]{8}$/

function isHashedAsset(pathname: string): boolean {
  if (!pathname.startsWith('/assets/'))
    return false
  const base = pathname.slice(pathname.lastIndexOf('/') + 1)
  const stem = base.slice(0, base.length - path.extname(base).length)
  const matched = CHUNK_HASH.exec(stem)
  if (matched === null)
    return false
  const hash = matched[0].slice(1)
  return /[a-z]/i.test(hash) && /[A-Z0-9]/.test(hash)
}

function resolveWithin(root: string, pathname: string): string | null {
  const resolved = path.resolve(root, `.${pathname}`)
  if (resolved !== root && !resolved.startsWith(`${root}${path.sep}`))
    return null
  return resolved
}

async function serveFile(c: Context, file: string, pathname: string): Promise<Response | null> {
  let stats: fs.Stats
  try {
    stats = await fs.promises.stat(file)
  }
  catch {
    return null
  }
  if (!stats.isFile())
    return null

  const body = await fs.promises.readFile(file)
  const ext = path.extname(file).toLowerCase()
  const payload = body.buffer.slice(body.byteOffset, body.byteOffset + body.byteLength) as ArrayBuffer

  return c.body(payload, 200, {
    'Content-Type': CONTENT_TYPES[ext] ?? 'application/octet-stream',
    'Content-Length': String(stats.size),
    // Hashed names are immutable; everything else, the entry document above all, is revalidated.
    'Cache-Control': isHashedAsset(pathname) ? 'public, max-age=31536000, immutable' : 'no-cache',
  })
}
