/**
 * `mcp` — the MCP server over stdio, for an AI tool on this machine that launches its servers as a
 * subprocess (Claude Code, Claude Desktop, Cursor, Codex, …).
 *
 * A bridge, not a second server: each newline-delimited JSON-RPC message goes to the running panel's
 * `/_hh/mcp` (run.json token, loopback), which answers it with the same handler `POST /api/mcp` uses.
 * `run.json` is read per message, so a panel restarted mid-session is found again. While the panel is
 * down the bridge answers locally — discovery and `tools/list` still work, and a tool call explains how
 * to start the panel — so the client does not mark the server broken.
 *
 * stdout carries only protocol messages; anything else goes to stderr.
 */
import type { Readable, Writable } from 'node:stream'
import type { JsonRpcResponse } from '#src/mcp/protocol'
import type { ApiTokenScope } from '#src/shared/api-scopes'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import readline from 'node:readline'
import { defineCommand } from 'citty'
import { fail, invocation, printJson } from '#src/cli/io'
import { API_TOKEN_SCOPES } from '#src/shared/api-scopes'

export const mcpArgs = {
  'scope': { type: 'string', description: `narrow what the tools may do: comma-separated, any of ${API_TOKEN_SCOPES.join(', ')} (default: all)` },
  'print-config': { type: 'boolean', description: 'print the entry an MCP client config needs, and exit', default: false },
} as const

/** `--scope` as a list, or `null` for every scope. */
export function mcpScopes(raw: string | undefined): ApiTokenScope[] | null | { error: string } {
  if (raw === undefined || raw.trim().length === 0)
    return null
  const asked = [...new Set(raw.split(',').map(scope => scope.trim()).filter(scope => scope.length > 0))]
  const unknown = asked.filter(scope => !(API_TOKEN_SCOPES as readonly string[]).includes(scope))
  if (unknown.length > 0)
    return { error: `unknown scope ${unknown.join(', ')} — expected any of ${API_TOKEN_SCOPES.join(', ')}` }
  return asked as ApiTokenScope[]
}

/**
 * How a client should launch this bridge: this Node and this package by absolute path, because a
 * client spawns servers with its own PATH (and on Windows without a shell, so no `hh.cmd`).
 */
export function mcpLaunch(input: { execPath: string, packageRoot: string, home: string, defaultHome: string, scopes: readonly string[] | null }): { command: string, args: string[] } {
  return {
    command: input.execPath,
    args: [
      path.join(input.packageRoot, 'bin', 'home-hosted.mjs'),
      ...(path.resolve(input.home) === path.resolve(input.defaultHome) ? [] : ['--home', input.home]),
      'mcp',
      ...(input.scopes === null ? [] : ['--scope', input.scopes.join(',')]),
    ],
  }
}

/** Everything the bridge touches, injected so a test drives it with streams and a fake panel. */
export interface BridgeDeps {
  input: Readable
  output: Writable
  scopes: ApiTokenScope[] | null
  version: string
  /** Forward one message; `null` when no panel answered. */
  forward: (message: unknown) => Promise<{ status: number, body: unknown } | null>
  /** What a tool call says while the panel is down. */
  downMessage: string
}

/** Serve until stdin closes. Messages are handled concurrently: a start may take minutes. */
export async function runBridge(deps: BridgeDeps): Promise<void> {
  const { handleMcpMessage, parseErrorResponse } = await import('#src/mcp/protocol')
  const { McpApiError } = await import('#src/mcp/tools')
  const write = (response: JsonRpcResponse | unknown): void => {
    deps.output.write(`${JSON.stringify(response)}\n`)
  }
  const offline = {
    version: deps.version,
    scopes: deps.scopes,
    api: { request: async (): Promise<never> => { throw new McpApiError(deps.downMessage, 503, 'PANEL_NOT_RUNNING') } },
  }

  const pending = new Set<Promise<void>>()
  const lines = readline.createInterface({ input: deps.input, crlfDelay: Infinity })
  for await (const line of lines) {
    if (line.trim().length === 0)
      continue
    let message: unknown
    try {
      message = JSON.parse(line)
    }
    catch {
      write(parseErrorResponse())
      continue
    }
    const job = (async () => {
      const answer = await deps.forward(message).catch(() => null)
      if (answer === null) {
        const local = await handleMcpMessage(message, offline)
        if (local !== null)
          write(local)
        return
      }
      if (answer.status === 202)
        return
      const body = answer.body as Record<string, unknown> | null
      if (body !== null && typeof body === 'object' && 'jsonrpc' in body) {
        write(body)
        return
      }
      if (Array.isArray(body)) {
        for (const item of body)
          write(item)
        return
      }
      // The panel refused the channel itself (a token from a previous run, say): say so as JSON-RPC.
      const id = (message as { id?: unknown } | null)?.id
      if (id !== undefined && id !== null) {
        const text = body !== null && typeof body === 'object' && typeof body.message === 'string' ? body.message : `the panel answered HTTP ${answer.status}`
        write({ jsonrpc: '2.0', id, error: { code: -32603, message: text } })
      }
    })()
    pending.add(job)
    void job.finally(() => pending.delete(job))
  }
  await Promise.all(pending)
}

export const mcpCommand = defineCommand({
  meta: { name: 'mcp' },
  args: mcpArgs,
  run: async ({ args }) => {
    const scopes = mcpScopes(typeof args.scope === 'string' ? args.scope : undefined)
    if (scopes !== null && 'error' in scopes)
      fail(scopes.error)
    const { dataRoot } = await import('#src/helpers/paths')
    const { appVersion, packageRoot } = await import('#src/helpers/version')

    if (args['print-config'] === true) {
      const launch = mcpLaunch({ execPath: process.execPath, packageRoot: packageRoot(), home: dataRoot, defaultHome: path.join(os.homedir(), '.home-hosted'), scopes })
      printJson({ mcpServers: { 'home-hosted': launch } })
      return
    }

    const { readRuntime, requestControl } = await import('#src/helpers/daemon')
    const { MCP_SCOPE_HEADER } = await import('#src/mcp/protocol')
    await runBridge({
      input: process.stdin,
      output: process.stdout,
      scopes,
      version: appVersion(),
      downMessage: `home-hosted is not running — ask the user to start it with \`${invocation()} up\``,
      forward: async (message) => {
        const runtime = readRuntime()
        if (runtime === null)
          return null
        return requestControl(runtime, '/_hh/mcp', 600_000, 'POST', message, scopes === null ? {} : { [MCP_SCOPE_HEADER]: scopes.join(',') })
      },
    })
  },
})
