import type { McpApi, McpTool } from '#src/mcp/tools'
/**
 * A tools-only Model Context Protocol server, by hand: JSON-RPC 2.0 messages in, answers out, with no
 * transport and no state. The HTTP route and the stdio bridge both feed it.
 *
 * It serves both eras of the protocol, because clients upgrade at their own pace:
 * - 2026-07-28: stateless. Every request carries `_meta["io.modelcontextprotocol/protocolVersion"]`,
 *   `server/discover` replaces the handshake, and results carry `resultType` and cache hints.
 * - 2024-11-05 … 2025-11-25: an `initialize` handshake negotiates the version, and `ping` exists.
 * Answers carry the modern fields either way; an older client ignores keys it does not know.
 */
import type { ApiTokenScope } from '#src/shared/api-scopes'
import { type } from 'arktype'
import { MCP_INSTRUCTIONS, MCP_TOOLS, McpApiError } from '#src/mcp/tools'

/** The header the stdio bridge narrows its scopes with (`home-hosted mcp --scope read`). */
export const MCP_SCOPE_HEADER = 'x-home-hosted-mcp-scope'

export const MODERN_VERSIONS = ['2026-07-28'] as const
export const LEGACY_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'] as const
export const SUPPORTED_VERSIONS: readonly string[] = [...MODERN_VERSIONS, ...LEGACY_VERSIONS]

const META_VERSION = 'io.modelcontextprotocol/protocolVersion'
const META_SERVER_INFO = 'io.modelcontextprotocol/serverInfo'

export const JSONRPC = {
  PARSE_ERROR: -32700,
  INVALID_REQUEST: -32600,
  METHOD_NOT_FOUND: -32601,
  INVALID_PARAMS: -32602,
  INTERNAL_ERROR: -32603,
  HEADER_MISMATCH: -32020,
  UNSUPPORTED_VERSION: -32022,
} as const

export type JsonRpcId = string | number | null

export interface JsonRpcMessage {
  jsonrpc?: string
  id?: JsonRpcId
  method?: string
  params?: Record<string, unknown>
}

export interface JsonRpcResponse {
  jsonrpc: '2.0'
  id: JsonRpcId
  result?: Record<string, unknown>
  error?: { code: number, message: string, data?: unknown }
}

export interface McpContext {
  /** The panel's release, for `serverInfo`. */
  version: string
  /** The caller's scopes, or `null` for every scope: `tools/list` hides what it cannot use. */
  scopes: readonly ApiTokenScope[] | null
  /** How a tool reaches the API. */
  api: McpApi
  /**
   * Told about every dispatched `tools/call`, once, with what it named and how it ended. The panel
   * writes its call log from this; the protocol layer knows the validated arguments, the transport
   * does not.
   */
  observe?: (call: McpCallObservation) => void
}

export interface McpCallObservation {
  tool: string
  /** The workspace and id the call named, as validated. */
  workspace?: string
  id?: string
  outcome: 'ok' | 'error' | 'refused'
  code?: string
  durationMs: number
}

/** Whether `held` covers `needed` — the same rule the API's scope guard applies. */
function allows(held: readonly ApiTokenScope[] | null, needed: ApiTokenScope): boolean {
  if (held === null || held.includes('admin') || held.includes(needed))
    return true
  return needed === 'read' && (held.includes('config') || held.includes('lifecycle'))
}

function visibleTools(context: McpContext): McpTool[] {
  return MCP_TOOLS.filter(tool => allows(context.scopes, tool.scope))
}

/** The version a request speaks: its `_meta` (modern), or `null` (legacy, negotiated by `initialize`). */
export function requestedVersion(message: JsonRpcMessage): string | null {
  const meta = message.params?._meta
  const value = meta !== null && typeof meta === 'object' ? (meta as Record<string, unknown>)[META_VERSION] : undefined
  return typeof value === 'string' ? value : null
}

/** Whether a message is a request (it has an id), as opposed to a notification or a response. */
export function isRequest(message: JsonRpcMessage): boolean {
  return typeof message.method === 'string' && message.id !== undefined && message.id !== null
}

function failure(id: JsonRpcId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message, ...(data === undefined ? {} : { data }) } }
}

function success(id: JsonRpcId, result: Record<string, unknown>, context: McpContext): JsonRpcResponse {
  return {
    jsonrpc: '2.0',
    id,
    result: { resultType: 'complete', ...result, _meta: { [META_SERVER_INFO]: serverInfo(context) } },
  }
}

function serverInfo(context: McpContext): Record<string, string> {
  return { name: 'home-hosted', title: 'home-hosted', version: context.version }
}

/**
 * Answer one message. Returns `null` for a notification or a response, which get no answer.
 * Never throws: a tool's failure is a result with `isError`, a protocol failure is a JSON-RPC error.
 */
export async function handleMcpMessage(raw: unknown, context: McpContext): Promise<JsonRpcResponse | null> {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw))
    return failure(null, JSONRPC.INVALID_REQUEST, 'a JSON-RPC message is an object')
  const message = raw as JsonRpcMessage
  if (typeof message.method !== 'string')
    return null // a response to a request this server never sends, or noise
  if (!isRequest(message))
    return null // notifications/initialized, notifications/cancelled, …
  const id = message.id as JsonRpcId

  const version = requestedVersion(message)
  if (version !== null && !SUPPORTED_VERSIONS.includes(version))
    return failure(id, JSONRPC.UNSUPPORTED_VERSION, 'Unsupported protocol version', { supported: SUPPORTED_VERSIONS, requested: version })

  try {
    switch (message.method) {
      case 'initialize': {
        const asked = typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : ''
        const protocolVersion = (LEGACY_VERSIONS as readonly string[]).includes(asked) ? asked : LEGACY_VERSIONS[0]
        return success(id, {
          protocolVersion,
          capabilities: { tools: { listChanged: false } },
          serverInfo: serverInfo(context),
          instructions: MCP_INSTRUCTIONS,
        }, context)
      }
      case 'server/discover':
        return success(id, {
          supportedVersions: SUPPORTED_VERSIONS,
          capabilities: { tools: {} },
          serverInfo: serverInfo(context),
          instructions: MCP_INSTRUCTIONS,
          ttlMs: 3_600_000,
          cacheScope: 'public',
        }, context)
      case 'ping':
        return success(id, {}, context)
      case 'tools/list':
        return success(id, {
          tools: visibleTools(context).map(tool => ({
            name: tool.name,
            title: tool.title,
            description: tool.description,
            inputSchema: jsonSchemaOf(tool),
            annotations: { title: tool.title, ...tool.annotations },
          })),
          ttlMs: 300_000,
          // The list depends on the credential's scopes.
          cacheScope: 'private',
        }, context)
      case 'tools/call':
        return success(id, await callTool(message.params ?? {}, context), context)
      default:
        return failure(id, JSONRPC.METHOD_NOT_FOUND, `unknown method ${message.method}`)
    }
  }
  catch (error) {
    if (error instanceof McpProtocolError)
      return failure(id, error.code, error.message)
    return failure(id, JSONRPC.INTERNAL_ERROR, error instanceof Error ? error.message : String(error))
  }
}

class McpProtocolError extends Error {
  constructor(readonly code: number, message: string) {
    super(message)
  }
}

const schemaCache = new Map<string, unknown>()

/** The JSON Schema of a tool's input, without the draft marker some clients reject. */
function jsonSchemaOf(tool: McpTool): unknown {
  let schema = schemaCache.get(tool.name)
  if (schema === undefined) {
    const { $schema: _draft, ...rest } = tool.input.toJsonSchema() as Record<string, unknown>
    schema = rest
    schemaCache.set(tool.name, schema)
  }
  return schema
}

async function callTool(params: Record<string, unknown>, context: McpContext): Promise<Record<string, unknown>> {
  const name = params.name
  const tool = typeof name === 'string' ? MCP_TOOLS.find(candidate => candidate.name === name) : undefined
  if (tool === undefined)
    throw new McpProtocolError(JSONRPC.INVALID_PARAMS, `unknown tool ${String(name)}`)

  const started = Date.now()
  /** One record per dispatched call, whatever the outcome: a refusal is the interesting line. */
  function record(call: Omit<McpCallObservation, 'tool' | 'durationMs'> & { workspace?: string, id?: string }): void {
    // Observation is a side channel: a recorder that throws must not change what the tool answered.
    try {
      context.observe?.({
        tool: tool!.name,
        ...call,
        ...(call.workspace === undefined ? {} : { workspace: call.workspace }),
        ...(call.id === undefined ? {} : { id: call.id }),
        durationMs: Date.now() - started,
      })
    }
    catch {
    }
  }

  if (!allows(context.scopes, tool.scope)) {
    record({ outcome: 'refused', code: 'TOKEN_SCOPE' })
    return toolError(`this credential cannot use ${tool.name}: it needs the \`${tool.scope}\` scope`)
  }

  // Bad arguments are a tool result, not a protocol error, so the model can read it and retry.
  const args = tool.input(params.arguments ?? {})
  if (args instanceof type.errors) {
    record({ outcome: 'refused', code: 'INVALID_INPUT' })
    return toolError(`invalid arguments for ${tool.name}: ${args.summary}`)
  }

  const named = args as Record<string, unknown>
  const target = { workspace: typeof named.workspace === 'string' ? named.workspace : undefined, id: typeof named.id === 'string' ? named.id : undefined }
  try {
    const result = await tool.run(named, context.api)
    record({ outcome: result.isError === true ? 'error' : 'ok', ...target })
    return {
      content: [{ type: 'text', text: result.text }],
      ...(result.structured === undefined ? {} : { structuredContent: result.structured }),
      isError: result.isError === true,
    }
  }
  catch (error) {
    if (error instanceof McpApiError) {
      record({ outcome: 'refused', code: error.code, ...target })
      return toolError(`${error.message}${error.code === undefined ? '' : ` (${error.code})`}`)
    }
    record({ outcome: 'refused', ...target })
    throw error
  }
}

function toolError(text: string): Record<string, unknown> {
  return { content: [{ type: 'text', text }], isError: true }
}

/** The HTTP status for an answer, by the 2026-07-28 transport's rules; older clients read 200s. */
export function httpStatusFor(response: JsonRpcResponse | null, modern: boolean): number {
  if (response === null)
    return 202
  const code = response.error?.code
  if (code === undefined || !modern)
    return code === JSONRPC.UNSUPPORTED_VERSION || code === JSONRPC.HEADER_MISMATCH ? 400 : 200
  if (code === JSONRPC.METHOD_NOT_FOUND)
    return 404
  if (code === JSONRPC.UNSUPPORTED_VERSION || code === JSONRPC.HEADER_MISMATCH || code === JSONRPC.INVALID_PARAMS || code === JSONRPC.INVALID_REQUEST)
    return 400
  return 200
}

/**
 * The 2026-07-28 transport's header checks: `MCP-Protocol-Version` and `Mcp-Method` must agree with
 * the body, and `Mcp-Name` with a tool call's name. A header that is absent is not checked — an older
 * client sends none of them. Returns the mismatch, or `null`.
 */
export function headerMismatch(message: JsonRpcMessage, header: (name: string) => string | undefined): string | null {
  const version = header('mcp-protocol-version')
  const bodyVersion = requestedVersion(message)
  if (version !== undefined && bodyVersion !== null && decodeHeader(version) !== bodyVersion)
    return `MCP-Protocol-Version ${version} does not match the body's ${bodyVersion}`
  const method = header('mcp-method')
  if (method !== undefined && decodeHeader(method) !== message.method)
    return `Mcp-Method ${method} does not match the body's ${String(message.method)}`
  const name = header('mcp-name')
  const bodyName = message.params?.name ?? message.params?.uri
  if (name !== undefined && typeof bodyName === 'string' && decodeHeader(name) !== bodyName)
    return `Mcp-Name does not match the body's ${bodyName}`
  return null
}

/** A non-ASCII header value travels as `=?base64?<b64>?=`. */
function decodeHeader(value: string): string {
  const match = /^=\?base64\?([A-Za-z0-9+/=]*)\?=$/.exec(value.trim())
  if (match === null)
    return value.trim()
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(match[1]!), char => char.charCodeAt(0)))
  }
  catch {
    return value.trim()
  }
}

export function mismatchResponse(message: JsonRpcMessage, reason: string): JsonRpcResponse {
  return failure(message.id ?? null, JSONRPC.HEADER_MISMATCH, reason)
}

export function parseErrorResponse(): JsonRpcResponse {
  return failure(null, JSONRPC.PARSE_ERROR, 'parse error: the body is not JSON')
}
