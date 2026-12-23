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
import { fail, portableInvocation } from '#src/cli/io'
import { isStandalone } from '#src/helpers/runtime'
import { shellQuote } from '#src/helpers/shell'
import { API_TOKEN_SCOPES, MCP_SCOPE_HEADER } from '#src/shared/api-scopes'

export const mcpArgs = {
  'scope': { type: 'string', description: `narrow what the tools may do: comma-separated, any of ${API_TOKEN_SCOPES.join(', ')} (default: all)` },
  'print-config': { type: 'boolean', description: 'print the entry an MCP client config needs, and exit', default: false },
  'client': { type: 'string', description: 'with --print-config: json (the mcpServers block most clients take), claude (the same, plus the claude command) or codex (the TOML table ~/.codex/config.toml takes)' },
} as const

/** `--scope` as a list, or `null` for every scope. */
export function mcpScopes(raw: string | undefined): ApiTokenScope[] | null | { error: string } {
  if (raw === undefined)
    return null
  const asked = [...new Set(raw.split(',').map(scope => scope.trim()).filter(scope => scope.length > 0))]
  if (asked.length === 0)
    return { error: '--scope needs at least one scope' }
  const unknown = asked.filter(scope => !(API_TOKEN_SCOPES as readonly string[]).includes(scope))
  if (unknown.length > 0)
    return { error: `unknown scope ${unknown.join(', ')} — expected any of ${API_TOKEN_SCOPES.join(', ')}` }
  return asked as ApiTokenScope[]
}

/**
 * How a client should launch this bridge: the current executable and package by absolute path, because a
 * client spawns servers with its own PATH (and on Windows without a shell, so no `hh.cmd`).
 */
export function mcpLaunch(input: { execPath: string, packageRoot: string, home: string, defaultHome: string, scopes: readonly string[] | null }): { command: string, args: string[] } {
  return {
    command: input.execPath,
    args: [
      ...(isStandalone() ? [] : [path.join(input.packageRoot, 'bin', 'home-hosted.mjs')]),
      ...(path.resolve(input.home) === path.resolve(input.defaultHome) ? [] : ['--home', input.home]),
      'mcp',
      ...(input.scopes === null ? [] : ['--scope', input.scopes.join(',')]),
    ],
  }
}

/** The clients `--print-config` can write for. */
export const MCP_CLIENTS = ['json', 'claude', 'codex'] as const
export type McpClient = typeof MCP_CLIENTS[number]

/** `--client`, or an explanation of what is accepted. Absent means `json`, the shape most clients take. */
export function mcpClient(raw: string | undefined): McpClient | { error: string } {
  if (raw === undefined || raw.trim().length === 0)
    return 'json'
  const wanted = raw.trim().toLowerCase()
  if ((MCP_CLIENTS as readonly string[]).includes(wanted))
    return wanted as McpClient
  return { error: `unknown client ${raw.trim()} — expected one of ${MCP_CLIENTS.join(', ')}` }
}

/** A TOML basic string: quoted, with backslashes and quotes escaped. Windows paths are the reason. */
function tomlString(value: string): string {
  return `"${value.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"`
}

/**
 * What a client's own config takes. Claude Code reads the `mcpServers` JSON that most clients do, and
 * takes it from a command; Codex reads a TOML table in `~/.codex/config.toml` (or a project's).
 */
export function mcpClientConfig(client: McpClient, launch: { command: string, args: string[] }): { text: string, isJson: boolean } {
  const entry = { mcpServers: { 'home-hosted': launch } }
  if (client === 'codex') {
    const args = launch.args.map(tomlString).join(', ')
    return { text: `[mcp_servers.home-hosted]\ncommand = ${tomlString(launch.command)}\nargs = [${args}]\n`, isJson: false }
  }
  const block = `${JSON.stringify(entry, null, 2)}\n`
  if (client === 'json')
    return { text: block, isJson: true }
  // `claude mcp add-json` takes the entry alone; the commentary below it is for a person to read.
  // Quoted for the shell, because a home may carry a quote (`--home "/home/o'brien/.hh"`).
  const one = shellQuote(JSON.stringify({ command: launch.command, args: launch.args }))
  return { text: `${block}\n# the same entry in one command:\n# claude mcp add-json home-hosted ${one}\n`, isJson: true }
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

/** Read and answer one line at a time; even a parse error must not overtake a slow start. */
export async function runBridge(deps: BridgeDeps): Promise<void> {
  const write = (response: JsonRpcResponse | unknown): void => {
    deps.output.write(`${JSON.stringify(response)}\n`)
  }

  const lines = readline.createInterface({ input: deps.input, crlfDelay: Infinity })
  for await (const line of lines) {
    if (line.trim().length === 0)
      continue
    let message: unknown
    try {
      message = JSON.parse(line)
    }
    catch {
      const { parseErrorResponse } = await import('#src/mcp/protocol')
      write(parseErrorResponse())
      continue
    }
    const answer = await deps.forward(message).catch(() => null)
    if (answer === null) {
      // The panel handles normal requests. Load the tool catalog only for offline replies.
      const { handleMcpMessage } = await import('#src/mcp/protocol')
      const { McpApiError } = await import('#src/mcp/tools')
      const offline = {
        version: deps.version,
        scopes: deps.scopes,
        api: { request: async (): Promise<never> => { throw new McpApiError(deps.downMessage, 503, 'PANEL_NOT_RUNNING') } },
      }
      const local = await handleMcpMessage(message, offline)
      if (local !== null)
        write(local)
      continue
    }
    if (answer.status === 202)
      continue
    const body = answer.body as Record<string, unknown> | null
    if (body !== null && typeof body === 'object' && 'jsonrpc' in body) {
      write(body)
      continue
    }
    if (Array.isArray(body)) {
      for (const item of body)
        write(item)
      continue
    }
    // The panel refused the channel itself (a token from a previous run, say): say so as JSON-RPC.
    const id = (message as { id?: unknown } | null)?.id
    if (id !== undefined && id !== null) {
      const text = body !== null && typeof body === 'object' && typeof body.message === 'string' ? body.message : `the panel answered HTTP ${answer.status}`
      write({ jsonrpc: '2.0', id, error: { code: -32603, message: text } })
    }
  }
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

    if (args['print-config'] !== true && args.client !== undefined)
      fail('--client only shapes the entry --print-config writes: add --print-config, or drop --client')

    if (args['print-config'] === true) {
      const asked = mcpClient(typeof args.client === 'string' ? args.client : undefined)
      if (typeof asked !== 'string')
        fail(asked.error)
      const client = asked
      const launch = mcpLaunch({ execPath: process.execPath, packageRoot: packageRoot(), home: dataRoot, defaultHome: path.join(os.homedir(), '.home-hosted'), scopes })
      const rendered = mcpClientConfig(client, launch)
      process.stdout.write(rendered.text)
      return
    }

    const { readRuntime, requestControl } = await import('#src/helpers/daemon')
    const { clientName } = await import('#src/shared/mcp-client-name')
    const { CLIENT_HEADER, clientLabel } = await import('#src/shared/client-label')
    // One bridge serves one client, which names itself once, in `initialize`.
    let client: string | undefined
    await runBridge({
      input: process.stdin,
      output: process.stdout,
      scopes,
      version: appVersion(),
      downMessage: `home-hosted is not running — ask the user to start it with \`${portableInvocation()} up\`; nothing else about the panel can be read until it runs`,
      forward: async (message) => {
        const runtime = readRuntime()
        if (runtime === null)
          return null
        client = clientLabel(clientName(message)) ?? client
        return requestControl(runtime, '/_hh/mcp', 600_000, 'POST', message, {
          ...(scopes === null ? {} : { [MCP_SCOPE_HEADER]: scopes.join(',') }),
          ...(client === undefined ? {} : { [CLIENT_HEADER]: client }),
        })
      },
    })
  },
})
