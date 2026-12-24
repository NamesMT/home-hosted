import type { Fixture } from './fixture'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterAll, describe, expect, it } from 'vitest'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []

async function fixture(): Promise<Fixture> {
  const created = await makeFixture({ views: [makeView('web')] })
  fixtures.push(created)
  return created
}

describe('the spec covers the routes the app mounts', () => {
  const shape = (path: string): string => path
    .replaceAll(/\{([A-Z_]\w*)\}/gi, '<$1>')
    .replaceAll(/:([A-Z_]\w*)/gi, '<$1>')

  it('documents every /api route and mounts every documented one', async () => {
    const created = await fixture()
    try {
      const response = await created.app.request('/openapi/spec.json')
      expect(response.status).toBe(200)
      const spec = await response.json() as { paths: Record<string, Record<string, unknown>> }
      const documented = new Set(Object.keys(spec.paths).map(shape))

      /** Read from the app's own route table, not the spec: this is the independent side of the comparison. */
      const root = new URL('../../', import.meta.url)
      const read = (relative: string): string => readFileSync(new URL(relative, root), 'utf8')
      const app = read('src/app.ts')
      // A module may export more than one factory (`mcp` mounts under `/api` and `/_hh`).
      const imports = new Map(
        [...app.matchAll(/import \{ ([\w, ]+) \} from '#src\/api\/([\w/$.-]+)'/g)]
          .flatMap(match => match[1]!.split(',').map(name => [name.trim(), match[2]!] as const)),
      )
      const mounts = new Map<string, string[]>()
      for (const match of app.matchAll(/\.route\('([^']+)',\s*(\w+)\(/g)) {
        const module = imports.get(match[2]!)
        if (module === undefined)
          continue
        const key = module.endsWith('/$.routes') ? module.slice(0, -9) : module
        mounts.set(key, [...(mounts.get(key) ?? []), match[1]!])
      }
      expect(mounts.size, 'the mount scan must find the /api factories').toBeGreaterThan(5)

      const mounted: string[] = []
      for (const file of readdirSync(new URL('src/api/', root), { recursive: true, withFileTypes: true })) {
        if (!file.isFile() || !file.name.endsWith('.ts'))
          continue
        /** `fileURLToPath`, not `new URL().pathname`: on Windows the latter is `/C:/...` and the scan finds 0 routes. */
        const relative = path
          .relative(fileURLToPath(new URL('src/api/', root)), path.join(file.parentPath, file.name))
          .replaceAll('\\', '/')
        const key = relative.replace(/\.ts$/, '').replace(/\/\$(\.routes)?$/, '').replace(/\$$/, '')
        const bare = key.endsWith('/$') ? key.slice(0, -2) : key
        const prefixes = mounts.get(key) ?? mounts.get(bare) ?? []
        if (prefixes.length === 0)
          continue
        const source = readFileSync(path.join(file.parentPath, file.name), 'utf8')
        // The calls are reflowed across lines, so the quote need not follow the verb on the same line.
        for (const match of source.matchAll(/\.(get|post|put|patch|delete)\(\s*'([^']+)'/g)) {
          for (const prefix of prefixes)
            mounted.push(prefix.replace(/\/$/, '') + (match[2]!.startsWith('/') ? match[2]! : `/${match[2]!}`))
        }
      }
      expect(mounted.length, 'the route scan must find the /api routes').toBeGreaterThan(30)

      const tidy = (route: string): string => (route.length > 1 && route.endsWith('/') ? route.slice(0, -1) : route)
      const documentedTidy = new Set([...documented].map(tidy))
      const undocumented = [...new Set(mounted.map(tidy))].filter(route => !documentedTidy.has(shape(route)))
      // Static wildcards and the private CLI and ACME channels stay out of the client API.
      const notApiSurface = (route: string): boolean =>
        route === '/*' || route === '/api/*' || route.startsWith('/_hh/') || route.startsWith('/_acme')
      expect(
        undocumented.filter(route => !notApiSurface(route)),
        'a route is served but absent from the spec',
      ).toEqual([])

      const mountedShapes = new Set(mounted.map(route => shape(tidy(route))))
      const unmounted = [...documentedTidy].filter(route => route.startsWith('/api/') && !mountedShapes.has(route))
      expect(unmounted, 'the spec documents a path the app does not mount').toEqual([])
    }
    finally {
      await created.cleanup()
    }
  })
})

afterAll(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

interface Content {
  schema?: unknown
}
interface Operation {
  parameters?: Array<{ in: string, name: string, schema?: unknown }>
  requestBody?: { content?: Record<string, Content> }
  responses: Record<string, { content?: Record<string, Content>, headers?: Record<string, unknown> }>
  security?: Array<Record<string, unknown>>
}
interface Spec {
  components?: { schemas?: Record<string, unknown>, securitySchemes?: Record<string, unknown> }
  paths: Record<string, Record<string, Operation>>
  security?: Array<Record<string, unknown>>
}

async function spec(): Promise<Spec> {
  const created = await fixture()
  return await (await created.app.request('/openapi/spec.json')).json() as Spec
}

function refs(value: unknown): string[] {
  const found: string[] = []
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk)
      return
    }
    if (node === null || typeof node !== 'object')
      return
    for (const [key, child] of Object.entries(node)) {
      if (key === '$ref' && typeof child === 'string')
        found.push(child)
      else
        walk(child)
    }
  }
  walk(value)
  return found
}

describe('the published spec is usable by a code generator', () => {
  it('names the shapes a client repeats', async () => {
    const doc = await spec()
    const names = Object.keys(doc.components?.schemas ?? {})
    for (const name of ['ServerView', 'AppState', 'ErrorEnvelope', 'ActionResult', 'SseMessage'])
      expect(names, `components.schemas must declare ${name}`).toContain(name)
  })

  it('references those components instead of inlining them again', async () => {
    const doc = await spec()
    const found = refs(doc.paths)
    expect(found, 'a ServerView must be a $ref').toContain('#/components/schemas/ServerView')
    expect(found, 'an error envelope must be a $ref').toContain('#/components/schemas/ErrorEnvelope')
    expect(found.filter(ref => ref === '#/components/schemas/ServerView').length).toBeGreaterThan(3)
  })

  it('declares the cookie session beside the bearer token', async () => {
    const doc = await spec()
    const schemes = doc.components?.securitySchemes ?? {}
    expect(Object.keys(schemes)).toEqual(expect.arrayContaining(['bearerAuth', 'sessionCookie']))
    expect(schemes.sessionCookie).toMatchObject({ in: 'cookie', name: 'hh_session' })
    expect(doc.security).toEqual(expect.arrayContaining([{ bearerAuth: [] }, { sessionCookie: [] }]))
  })

  it.each(['/api/events', '/api/servers/{id}/stream'])('describes %s as an event stream with discriminated frames', async (route) => {
    const doc = await spec()
    const response = doc.paths[route]!.get!.responses['200']!
    expect(Object.keys(response.content ?? {}), `${route} must declare its media type`).toContain('text/event-stream')
    const schema = response.content!['text/event-stream']!.schema as { oneOf?: unknown[], discriminator?: { propertyName: string } }
    expect(schema.oneOf, `${route} must describe the frames`).toBeInstanceOf(Array)
    expect(schema.oneOf!.length).toBeGreaterThan(1)
    expect(schema.discriminator?.propertyName).toBe('type')
  })

  it('declares the UI upload as a multipart file body', async () => {
    const doc = await spec()
    const body = doc.paths['/api/settings/ui']!.post!.requestBody
    expect(body, 'the upload route must document its body').toBeDefined()
    const multipart = body!.content?.['multipart/form-data'] as { schema?: { properties?: Record<string, unknown>, required?: string[] } }
    expect(multipart, 'the upload is multipart/form-data').toBeDefined()
    expect(multipart.schema?.properties).toHaveProperty('file')
    expect(multipart.schema?.required).toContain('file')
  })

  it.each([
    ['/api/metrics', 'text/plain'],
    ['/api/logs/{id}/download', 'application/x-ndjson'],
    ['/api/backups/{name}/download', 'application/zip'],
  ])('gives %s a content type', async (route, type) => {
    const doc = await spec()
    const content = doc.paths[route]!.get!.responses['200']!.content ?? {}
    expect(Object.keys(content), `${route} must name its media type`).toContain(type)
  })
})

/** OpenAPI has no "may grow" keyword, so a response enum carries `x-extensible-enum`; request enums stay closed. */
describe('response enums are extensible, request enums are not', () => {
  interface Marked { 'enum'?: unknown[], 'x-extensible-enum'?: unknown }

  function enumsUnder(value: unknown): Marked[] {
    const found: Marked[] = []
    const walk = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(walk)
        return
      }
      if (node === null || typeof node !== 'object')
        return
      const record = node as Record<string, unknown>
      if (Array.isArray(record.enum) && record.enum.every(entry => typeof entry === 'string'))
        found.push(record as Marked)
      Object.values(record).forEach(walk)
    }
    walk(value)
    return found
  }

  it('gives the defaults a request may leave out', async () => {
    const { paths } = await spec() as any
    const body = paths['/api/proxy/engine'].post.requestBody.content['application/json'].schema
    expect(JSON.stringify(body)).toContain('"default"')
  })

  it('widens the enums in a response', async () => {
    const doc = await spec()
    const serverView = (doc.components?.schemas as Record<string, unknown> | undefined)?.ServerView
    expect(serverView, 'ServerView must be a named component').toBeDefined()
    const marked = enumsUnder(serverView)
    expect(marked.length, 'the server view must carry an enum to guard').toBeGreaterThan(0)
    for (const node of marked) {
      expect(node['x-extensible-enum'], `enum ${JSON.stringify(node.enum)} must be extensible`).toEqual(node.enum)
    }
    const status = (serverView as { properties: { status: Marked } }).properties.status
    expect(status.enum).toContain('running')
    expect(status['x-extensible-enum']).toEqual(status.enum)
  })

  it('leaves a request body enum closed', async () => {
    const doc = await spec()
    const patch = doc.paths['/api/servers/{id}']!.patch!.requestBody
    const marked = enumsUnder(patch)
    expect(marked.length, 'a request schema must carry an enum to guard').toBeGreaterThan(0)
    for (const node of marked)
      expect(node['x-extensible-enum'], 'a request enum is genuinely closed').toBeUndefined()
  })
})

describe('the spec publishes each route\'s token scope', () => {
  it('marks the routes a token can reach', async () => {
    const doc = await spec() as unknown as { paths: Record<string, Record<string, { 'x-required-scope'?: string }>> }
    expect(doc.paths['/api/state']!.get!['x-required-scope']).toBe('read')
    expect(doc.paths['/api/servers/{id}/start']!.post!['x-required-scope']).toBe('lifecycle')
    expect(doc.paths['/api/servers/{id}']!.patch!['x-required-scope']).toBe('config')
    expect(doc.paths['/api/auth/accounts']!.post!['x-required-scope']).toBe('admin')
  })

  it('declares no scope on a public operation, which needs no credential', async () => {
    const doc = await spec() as unknown as { paths: Record<string, Record<string, { 'security'?: unknown[], 'x-required-scope'?: string }>> }
    for (const [route, method] of [['/api/auth/login', 'post'], ['/api/auth/session', 'get'], ['/api/auth/logout', 'post'], ['/healthz', 'get']] as const) {
      const operation = doc.paths[route]![method]!
      expect(operation.security, `${method} ${route} must be open`).toEqual([])
      expect(operation['x-required-scope'], `${method} ${route} needs no scope, so it must declare none`).toBeUndefined()
    }
  })

  it('does not publish the local control token or its routes', async () => {
    const doc = await spec()
    expect(doc.components?.securitySchemes).not.toHaveProperty('localToken')
    expect(JSON.stringify(doc)).not.toContain('x-home-hosted-token')
    expect(Object.keys(doc.paths).filter(route => route.startsWith('/_hh'))).toEqual([])
  })

  /** An SSE stream behind the compressor would buffer every frame; Hono's content-type filter excludes it. */
  it('compresses a large response when asked, and leaves a stream and a small body alone', async () => {
    const created = await fixture()
    try {
      const gzipped = await created.app.request('/openapi/spec.json', { headers: { 'accept-encoding': 'gzip' } })
      expect(gzipped.status).toBe(200)
      expect(gzipped.headers.get('content-encoding'), 'a large body must be compressed when the client asks').toBe('gzip')
      expect(gzipped.headers.get('vary'), 'a compressed response must vary on the header that chose it').toContain('Accept-Encoding')

      const plain = await created.app.request('/openapi/spec.json')
      expect(plain.headers.get('content-encoding')).toBeNull()

      const stream = await created.app.request('/api/events', { headers: { 'accept-encoding': 'gzip' } })
      expect(stream.headers.get('content-type')).toContain('text/event-stream')
      expect(stream.headers.get('content-encoding'), 'an SSE stream must not be compressed — it would buffer the frames').toBeNull()
      await stream.body?.cancel()

      /** The 1 kB threshold is Hono's and is not restated: no route here is reliably small enough to prove it. */
      expect(plain.headers.get('content-encoding'), 'a body must not be compressed unasked').toBeNull()
    }
    finally {
      await created.cleanup()
    }
  })
})

describe('what finishSpec and the routes document', () => {
  interface Operation { parameters?: Array<{ name: string, in: string, schema?: unknown }>, responses?: Record<string, { description?: string, content?: Record<string, { schema?: unknown }> }> }
  const operation = (doc: Spec, route: string, method: string): Operation =>
    (doc.paths[route] as Record<string, Operation> | undefined)?.[method] ?? {}

  it('documents the body ceilings on every operation that takes a body', async () => {
    const doc = await spec()
    for (const [route, method] of [['/api/servers', 'post'], ['/api/settings', 'patch'], ['/api/proxy', 'patch']] as const) {
      const responses = operation(doc, route, method).responses ?? {}
      expect(responses['413'], `${method} ${route}`).toBeDefined()
      expect(responses['411'], `${method} ${route}`).toBeDefined()
    }
  })

  it('documents 404 UNKNOWN_WORKSPACE where ?workspace= is taken', async () => {
    const doc = await spec()
    expect(operation(doc, '/api/servers', 'get').responses?.['404']?.description).toContain('UNKNOWN_WORKSPACE')
    // /api/state declares the key only to refuse it: the spec must never promise the 404 a real narrowing answers.
    expect(operation(doc, '/api/state', 'get').responses?.['404']?.description ?? '').not.toContain('UNKNOWN_WORKSPACE')
  })

  it('leaves a query parameter enum closed', async () => {
    const doc = await spec()
    const stream = operation(doc, '/api/logs/{id}', 'get').parameters?.find(parameter => parameter.name === 'stream')
    expect(JSON.stringify(stream)).toContain('stderr')
    expect(JSON.stringify(stream)).not.toContain('x-extensible-enum')
  })

  it('documents what the routes really take and answer', async () => {
    const doc = await spec()
    expect(operation(doc, '/api/proxy/routes/{id}/retry-certificate', 'post').parameters?.some(parameter => parameter.in === 'path' && parameter.name === 'id')).toBe(true)
    expect(JSON.stringify(operation(doc, '/api/notifications/destinations/{id}/token', 'put').responses?.['200'])).toContain('username')
    for (const [route, method] of [['/api/workspaces', 'post'], ['/api/workspaces/{id}', 'patch'], ['/api/workspaces/{id}', 'delete']] as const)
      expect(operation(doc, route, method).responses?.['409'], `${method} ${route}`).toBeDefined()
    expect(operation(doc, '/api/backups', 'post').responses?.['201']).toBeDefined()
  })
})
