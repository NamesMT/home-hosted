import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { ResolverReturnType } from 'hono-openapi'
import { loadVendor, resolver } from 'hono-openapi'
import { apiErrorSchema } from '#src/shared/contracts'

// The stock converter drops every `default` in some releases, and npm picks the release, not our lockfile.
loadVendor('arktype', { toJSONSchema: (schema, options) => (schema as unknown as { toJsonSchema: (options?: unknown) => never }).toJsonSchema(options) })

/** A JSON response body for `describeRoute`. Only ArkType (Standard Schema) schemas go in here. */
export function jsonBody(schema: StandardSchemaV1): { 'application/json': { schema: ResolverReturnType } } {
  return { 'application/json': { schema: resolver(schema as never) } }
}

/** A documented failure. `content` is a getter so the schema is not built on import. */
function errorResponse(description: string): { description: string, readonly content: ReturnType<typeof jsonBody> } {
  return {
    description,
    get content() {
      return jsonBody(apiErrorSchema)
    },
  }
}

/**
 * A `text/event-stream` response: the media type, plus a `oneOf` over the frame shapes with
 * `discriminator: type` so a generator emits a discriminated union. `x-sse-events` names the
 * `event:` labels, which OpenAPI has no way to express.
 */
export function sseResponse(description: string, events: readonly string[] = ['hello', 'state', 'server', 'log', 'ping']) {
  return {
    description,
    'content': {
      'text/event-stream': {
        schema: {
          oneOf: [
            { $ref: '#/components/schemas/SseStateFrame' },
            { $ref: '#/components/schemas/SseServerFrame' },
            { $ref: '#/components/schemas/SseLogFrame' },
            { $ref: '#/components/schemas/SsePingFrame' },
          ],
          discriminator: {
            propertyName: 'type',
            mapping: {
              hello: '#/components/schemas/SseStateFrame',
              state: '#/components/schemas/SseStateFrame',
              server: '#/components/schemas/SseServerFrame',
              log: '#/components/schemas/SseLogFrame',
              ping: '#/components/schemas/SsePingFrame',
            },
          },
        } as unknown as Record<string, unknown>,
      },
    },
    'x-sse-events': events,
  } as const
}

/** A `multipart/form-data` body carrying one required `file` part, for `requestBody`. */
export const multipartFileBody = {
  type: 'object',
  properties: {
    file: { type: 'string', format: 'binary', description: 'the archive to install' },
  },
  required: ['file'],
} as unknown as Record<string, unknown> & { type: 'object' }

export const ERROR_RESPONSES = {
  400: errorResponse('The request was rejected'),
  401: errorResponse('No valid session'),
  404: errorResponse('Unknown id'),
  409: errorResponse('The config file was edited on disk since the panel read it (`CONFIG_CHANGED_ON_DISK`); the panel reloads it — retry'),
  405: errorResponse('This method is not offered on this path'),
  413: errorResponse('The body is larger than this route accepts'),
} as const
