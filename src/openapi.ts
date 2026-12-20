import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { Context } from 'hono'
import { Hono } from 'hono'
import { describeRoute, generateSpecs } from 'hono-openapi'
import { invocation } from '#src/cli/io'
import { appFactory } from '#src/helpers/factory'
import { ERROR_RESPONSES, jsonBody } from '#src/helpers/openapi'
import { appVersion } from '#src/helpers/version'
import { PUBLIC_API_PATHS } from '#src/middleware/auth'
import { tokenScopesFor } from '#src/middleware/token-scope'
import { openApiReferencePage } from '#src/openapi-reference'
import { actionResultSchema, apiErrorSchema, appStateSchema, serverViewSchema, sseLogFrameSchema, sseMessageSchema, ssePingFrameSchema, sseServerFrameSchema, sseStateFrameSchema } from '#src/shared/contracts'

/**
 * The document lives outside `/api`, where nothing is guarded by a session, and stays public as it was.
 * `/api/openapi/*` mirrors it as three public shims: an agent that expects the spec under `/api` finds
 * the document instead of a JSON 404, and the shim redirects rather than copying it.
 */
const PREFIX = '/openapi'

const SHIM_PREFIX = '/api/openapi'

/** Where a reader of the shim is sent: the document's own path, with the query string kept. */
function shimTo(c: Context, fileName: string): Response {
  const query = new URL(c.req.url).search
  return c.redirect(`${PREFIX}/${fileName}${query}`, 308)
}

/** Every error body is the one envelope, by reference: `ErrorEnvelope` is rendered from `apiErrorSchema`. */
const ERROR_BODY = { 'application/json': { schema: { $ref: '#/components/schemas/ErrorEnvelope' } } }

/**
 * The shapes a client needs by name. Derived from the contracts, never re-declared:
 * `liftNamedSchemas` replaces each byte-identical inline occurrence with a `$ref`.
 */
const NAMED_SCHEMA_SOURCES: Record<string, StandardSchemaV1> = {
  ServerView: serverViewSchema,
  AppState: appStateSchema,
  ErrorEnvelope: apiErrorSchema,
  ActionResult: actionResultSchema,
  // One entry per frame, so a generator can name each arm of the stream's `oneOf`.
  SseMessage: sseMessageSchema,
  SseStateFrame: sseStateFrameSchema,
  SseServerFrame: sseServerFrameSchema,
  SseLogFrame: sseLogFrameSchema,
  SsePingFrame: ssePingFrameSchema,
}

/** Each named schema rendered through a throwaway route, so it takes the exact conversion routes use. */
async function renderNamedSchemas(): Promise<Record<string, unknown>> {
  const rendered: Record<string, unknown> = {}
  for (const [name, schema] of Object.entries(NAMED_SCHEMA_SOURCES)) {
    // Through a real `describeRoute`: the resolver only runs when a route is described.
    const app = new Hono().get(
      '/component',
      describeRoute({ responses: { 200: { description: name, content: jsonBody(schema) } } }),
      c => c.json({}),
    )
    const spec = await generateSpecs(app, { documentation: { info: { title: 'component', version: '1' } } })
    const documented = spec as unknown as {
      paths?: Record<string, { get?: { responses?: Record<string, { content?: Record<string, { schema?: unknown }> }> } }>
    }
    rendered[name] = documented.paths?.['/component']?.get?.responses?.['200']?.content?.['application/json']?.schema
  }
  return rendered
}

/**
 * Replaces every inline occurrence of a named shape with a `$ref`. Deep equality, not a marker: a
 * schema that is only nearly `ServerView` stays inline.
 */
function liftNamedSchemas(spec: Record<string, unknown>, rendered: Record<string, unknown>): void {
  const refs = new Map<string, string>()
  for (const [name, schema] of Object.entries(rendered)) {
    if (schema !== undefined)
      refs.set(JSON.stringify(schema), `#/components/schemas/${name}`)
  }

  const components = (spec.components ??= {}) as Record<string, unknown>
  const schemas = (components.schemas ??= {}) as Record<string, unknown>
  for (const [name, schema] of Object.entries(rendered)) {
    if (schema !== undefined)
      schemas[name] = schema
  }

  const lift = (value: unknown): unknown => {
    if (Array.isArray(value))
      return value.map(lift)
    if (value === null || typeof value !== 'object')
      return value
    // Never rewrite a reference, nor the definitions inside `components`.
    if (typeof (value as { $ref?: unknown }).$ref === 'string')
      return value
    const target = refs.get(JSON.stringify(value))
    if (target !== undefined)
      return { $ref: target }
    const out: Record<string, unknown> = {}
    for (const [key, child] of Object.entries(value))
      out[key] = lift(child)
    return out
  }

  const paths = (spec.paths ?? {}) as Record<string, unknown>
  for (const [route, item] of Object.entries(paths))
    paths[route] = lift(item)
}

/**
 * The machine-readable contract, generated from the ArkType schemas the routes validate with.
 * `/openapi/ui` needs no session, so a UI author can read it before logging in.
 */
export function setupOpenAPI(app: Parameters<typeof generateSpecs>[0]) {
  // One document, one configuration. The index derives from it: a second `generateSpecs` call with
  // its own metadata shared this cache, so whichever route a client asked for first decided the
  // security schemes, tags and servers every later client saw.
  let spec: Record<string, unknown> | undefined
  // Shared, so two requests racing on a cold cache build one document rather than two.
  let building: Promise<Record<string, unknown>> | undefined
  const documentFor = (c: Context): Promise<Record<string, unknown>> => {
    if (spec !== undefined)
      return Promise.resolve(spec)
    building ??= (async () => {
      try {
        const generated = await generateSpecs(app, canonicalConfig(), c)
        spec = finishSpec(generated as unknown as Record<string, unknown>, await renderNamedSchemas())
        return spec
      }
      finally {
        // A failed build must not be cached: the next request has to be able to try again.
        building = undefined
      }
    })()
    return building
  }

  return appFactory.createApp()
    .get(
      `${PREFIX}/spec.json`,
      async (c) => {
        return c.json(await documentFor(c))
      },
    )
    // The path list alone, derived from that same document: `/api` first because a tool cuts the text,
    // then the rest, then `/_hh`, which a remote caller cannot use; alphabetical within each group.
    .get(`${PREFIX}/index.json`, async (c) => {
      const document = await documentFor(c) as { paths?: Record<string, Record<string, unknown>> }
      const rank = (path: string): number => (path.startsWith('/api/') ? 0 : path.startsWith('/_hh/') ? 2 : 1)
      const listed = Object.entries(document.paths ?? {})
        .map(([path, methods]) => ({ path, methods: Object.keys(methods).filter(method => method !== 'parameters').map(method => method.toUpperCase()).sort() }))
        .sort((left, right) => rank(left.path) - rank(right.path) || left.path.localeCompare(right.path))
      return c.json(Object.fromEntries(listed.map(entry => [entry.path, entry.methods])))
    })
    .get(
      `${PREFIX}/ui`,
      // Works offline; the CDN browser is an optional enhancement (see `src/openapi-reference.ts`).
      c => c.html(openApiReferencePage(`${PREFIX}/spec.json`)),
    )
    // The public shims under `/api`, for an agent that looks for the document there. A 308 keeps the
    // query string; a client that does not follow redirects sees an empty body, so this points a reader
    // at the real document rather than serving a second copy of it.
    .get(`${SHIM_PREFIX}/spec.json`, c => shimTo(c, 'spec.json'))
    .get(`${SHIM_PREFIX}/index.json`, c => shimTo(c, 'index.json'))
    .get(`${SHIM_PREFIX}/ui`, c => shimTo(c, 'ui'))
}

/** The document's description: one place, because the index and the spec must never disagree. */
function canonicalConfig(): Parameters<typeof generateSpecs>[1] {
  return {
    // The `400` as this API's own envelope (`ErrorEnvelope`, rendered from `apiErrorSchema`),
    // replacing hono-openapi's injected `{ success, error, data }` default.
    defaultValidationErrorResponse: {
      description: ERROR_RESPONSES[400].description,
      content: ERROR_BODY,
    },
    documentation: {
      info: {
        title: 'home-hosted',
        version: appVersion(),
        description: 'Control plane for the processes you host at home: servers, logs, vitals, backups and settings.',
      },
      tags: [
        { name: 'panel', description: 'Snapshot, health and the local shutdown channel' },
        { name: 'servers', description: 'The processes being supervised' },
        { name: 'jobs', description: 'Commands run on demand or on a schedule — their own file, store and runs' },
        { name: 'logs', description: 'Live and persisted logs' },
        { name: 'mcp', description: 'The Model Context Protocol server: the panel\'s tools for an AI client' },
        { name: 'workspaces', description: 'The ownership boundary: one scope per setup' },
        { name: 'backups', description: 'Archives of config, secrets, TLS and data paths' },
        { name: 'auth', description: 'Sessions and the panel accounts' },
        { name: 'notifications', description: 'Telegram delivery and webhook destinations' },
        { name: 'ddns', description: 'Dynamic DNS accounts and hostnames' },
        { name: 'proxy', description: 'The reverse proxy: engine, routes and certificates' },
        { name: 'tls', description: 'The panel certificate' },
      ],
      // Both credentials a `/api` route accepts: the bearer token and the UI's session cookie.
      components: {
        securitySchemes: {
          bearerAuth: {
            type: 'http',
            scheme: 'bearer',
            description: `\`<id>:<secret>\` for a panel account, from \`${invocation()} account create\`. It never expires until the secret is rotated or the account revoked.`,
          },
          sessionCookie: {
            type: 'apiKey',
            in: 'cookie',
            name: 'hh_session',
            description: 'The session cookie `POST /api/auth/login` sets — what the served UI sends. A cookie-authenticated write must be same-origin; the session-only routes need this rather than a token.',
          },
          localToken: {
            type: 'apiKey',
            in: 'header',
            name: 'x-home-hosted-token',
            description: 'The local control channel: the token in `run.json`, from a loopback caller only.',
          },
        },
      },
      security: [{ bearerAuth: [] }, { sessionCookie: [] }],
      servers: [{ url: '/', description: 'This panel' }],
    },
  }
}

/** Routes answered without any credential: the guard's own list, plus the liveness probe. */
const PUBLIC_OPERATIONS = new Set(['/healthz', ...PUBLIC_API_PATHS])

/**
 * Marks every closed string enum in a response as `x-extensible-enum`: response fields are additive
 * by contract, so a generated client must not refuse a value a newer panel sends.
 */
function markExtensibleEnums(node: unknown, insideRequest = false): void {
  if (Array.isArray(node)) {
    for (const child of node)
      markExtensibleEnums(child, insideRequest)
    return
  }
  if (node === null || typeof node !== 'object')
    return
  const record = node as Record<string, unknown>
  if (!insideRequest && Array.isArray(record.enum) && record.enum.every(value => typeof value === 'string'))
    record['x-extensible-enum'] = record.enum
  for (const [key, child] of Object.entries(record)) {
    // In a request body or a parameter the enum is genuinely closed.
    const request = key === 'requestBody' || key === 'parameters'
    markExtensibleEnums(child, insideRequest || request)
  }
}

/**
 * What the route table cannot say for itself: each group's credential, the guards' failures, a body
 * on every documented error, and the named components in `rendered`.
 */
export function finishSpec(spec: Record<string, unknown>, rendered: Record<string, unknown>): Record<string, unknown> {
  const paths = (spec.paths ?? {}) as Record<string, Record<string, Record<string, unknown>>>
  for (const route of Object.keys(paths)) {
    // The engine's DNS-01 channel is internal plumbing, not part of the API.
    if (route.startsWith('/_acme')) {
      delete paths[route]
      continue
    }
    for (const operation of Object.values(paths[route]!)) {
      const responses = (operation.responses ??= {}) as Record<string, Record<string, unknown>>
      if (PUBLIC_OPERATIONS.has(route))
        operation.security = []
      else if (route.startsWith('/_hh'))
        operation.security = [{ localToken: [] }]
      if (route.startsWith('/api') && !PUBLIC_OPERATIONS.has(route)) {
        responses['401'] ??= { description: 'No valid session or token (`AUTH_REQUIRED`)' }
        responses['403'] ??= { description: 'A cross-origin write, or an operation this credential may not perform' }
      }
      responses['421'] ??= { description: 'The `Host` header names a host this panel does not answer to (`HOST_NOT_ALLOWED`)' }
      // `createBodyLimitGuard` and every `createBodyCeiling` refuse before the body is read.
      if (route.startsWith('/api') && operation.requestBody !== undefined) {
        responses['411'] ??= { description: 'A chunked body without a `Content-Length` (`LENGTH_REQUIRED`)' }
        responses['413'] ??= { description: 'The body is larger than this route accepts (`PAYLOAD_TOO_LARGE`, or `UPLOAD_TOO_LARGE` for an upload)' }
      }
      /** A `const: false` parameter is a key the route refuses by name: a promise it never keeps. */
      const refused = (parameter: { schema?: unknown }): boolean => (parameter.schema as { const?: unknown } | undefined)?.const === false
      if (Array.isArray(operation.parameters)) {
        operation.parameters = (operation.parameters as Array<{ schema?: unknown }>).filter(parameter => !refused(parameter))
      }
      // A route that only refuses the key never resolves a workspace, so it can never answer
      // UNKNOWN_WORKSPACE: `/api/state` is panel-wide, and its refusal is a 400 that says so.
      const parameters = (operation.parameters ?? []) as Array<{ name?: string, in?: string, schema?: unknown }>
      const narrowing = parameters.some(parameter => parameter.in === 'query' && parameter.name === 'workspace')
      if (narrowing) {
        const existing = responses['404']
        if (existing === undefined)
          responses['404'] = { description: '`?workspace=` names no workspace (`UNKNOWN_WORKSPACE`)' }
        else if (typeof existing.description === 'string' && !existing.description.includes('UNKNOWN_WORKSPACE'))
          existing.description = `${existing.description}; or \`?workspace=\` names no workspace (\`UNKNOWN_WORKSPACE\`)`
      }
      for (const [status, response] of Object.entries(responses)) {
        if (Number(status) >= 400 && response.content === undefined)
          response.content = ERROR_BODY
      }
    }
  }
  // Each route's token scope from `src/middleware/token-scope.ts`, as `x-required-scope`.
  for (const [route, methods] of Object.entries(paths)) {
    // A public operation declares no scope, matching its `security: []`.
    if (PUBLIC_OPERATIONS.has(route))
      continue
    for (const [method, operation] of Object.entries(methods)) {
      const scope = tokenScopesFor(method.toUpperCase(), route.replace(/\{[^}]+\}/g, ':param'))
      if (scope !== null)
        (operation as Record<string, unknown>)['x-required-scope'] = scope
    }
  }

  if (rendered !== undefined)
    liftNamedSchemas(spec, rendered)
  // After the lift, so a component's enum is widened once rather than at each `$ref`.
  markExtensibleEnums(spec)
  return spec
}
