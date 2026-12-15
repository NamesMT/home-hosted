/**
 * The tools the MCP server offers. Each one is a thin, named call on the panel's own `/api` routes,
 * so authentication, scopes, workspace limits, validation and history are exactly the API's: a tool
 * can do nothing its caller's credential could not do over HTTP. What a tool adds is a shape a model
 * reads cheaply — the few fields that answer "what is running and why not" — instead of a full view.
 *
 * No Node imports: the stdio bridge loads this to answer `tools/list` while the panel is down.
 */
import type { ApiTokenScope } from '#src/shared/api-scopes'
import { type } from 'arktype'
import { lazy } from '#src/shared/lazy'

/** One call on the API. A non-2xx answer is thrown as an `McpApiError` by the caller's `api`. */
export interface McpApi {
  request: (method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: string, options?: { query?: Record<string, string | number | boolean | undefined>, body?: unknown }) => Promise<unknown>
}

export class McpApiError extends Error {
  constructor(message: string, readonly status: number, readonly code: string | undefined) {
    super(message)
  }
}

export interface ToolAnnotations {
  title?: string
  readOnlyHint?: boolean
  destructiveHint?: boolean
  idempotentHint?: boolean
  openWorldHint?: boolean
}

export interface ToolResult {
  /** What the model reads. */
  text: string
  /** The same facts as data, for a client that renders or post-processes them. */
  structured?: Record<string, unknown>
  isError?: boolean
}

export interface McpTool {
  name: string
  title: string
  description: string
  /** The scope the tool's main route needs: `tools/list` hides a tool the credential cannot use. */
  scope: ApiTokenScope
  annotations: ToolAnnotations
  input: { (value: unknown): unknown, toJsonSchema: () => unknown }
  run: (args: Record<string, unknown>, api: McpApi) => Promise<ToolResult>
}

const workspace = lazy(() => type('string >= 1').describe('workspace id; the default workspace when omitted'))
const serverId = lazy(() => type('string >= 1').describe('the server id, as list_servers shows it'))
const jobId = lazy(() => type('string >= 1').describe('the job id, as list_jobs shows it'))

const noArgs = lazy(() => type({}).onUndeclaredKey('reject'))
const inWorkspace = lazy(() => type({ 'workspace?': workspace }).onUndeclaredKey('reject'))
const oneServer = lazy(() => type({ 'id': serverId, 'workspace?': workspace }).onUndeclaredKey('reject'))
const oneJob = lazy(() => type({ 'id': jobId, 'workspace?': workspace }).onUndeclaredKey('reject'))

const enc = encodeURIComponent

/** The answer as data plus compact JSON for the model: one line costs fewer tokens than pretty print. */
function data(structured: Record<string, unknown>): ToolResult {
  return { text: JSON.stringify(structured), structured }
}

interface ActionAnswer { ok?: boolean, message?: string, error?: string, code?: string }

/** A lifecycle answer: `ok: false` is a refusal the model must see as one. */
function action(answer: unknown, done: string): ToolResult {
  const result = (answer ?? {}) as ActionAnswer
  if (result.ok === false)
    return { text: `${result.message ?? result.error ?? 'refused'}${result.code === undefined ? '' : ` (${result.code})`}`, structured: result as Record<string, unknown>, isError: true }
  return { text: result.message ?? done, structured: result as Record<string, unknown> }
}

interface ServerViewLike {
  id: string
  status: string
  health?: string
  portState?: string
  pid: number | null
  url: string | null
  restarts?: number
  lastError?: string | null
  lastStderr?: string[]
  startedAt?: number | null
  restartRequired?: boolean
  config: { port?: number | null, command?: string, args?: string[], cwd?: string, autostart?: boolean, persistent?: boolean, enabled?: boolean, label?: string | null }
}

/** The facts a model acts on; `history`, resource samples and the full config stay out. */
function serverRow(view: ServerViewLike): Record<string, unknown> {
  const row: Record<string, unknown> = {
    id: view.id,
    status: view.status,
    health: view.health,
    port: view.config.port ?? null,
    url: view.url,
    pid: view.pid,
  }
  if (view.config.label)
    row.label = view.config.label
  if (view.config.enabled === false)
    row.enabled = false
  if (view.config.autostart === true)
    row.autostart = true
  if (view.config.persistent === true)
    row.persistent = true
  // Only news while the server is not the one holding it: something else has its port.
  if (view.portState === 'in-use' && view.status !== 'running' && view.status !== 'starting')
    row.portTaken = true
  if (view.lastError)
    row.lastError = view.lastError
  if (view.restartRequired === true)
    row.restartRequired = true
  return row
}

export const MCP_TOOLS: readonly McpTool[] = [
  {
    name: 'list_workspaces',
    title: 'List workspaces',
    description: 'Every workspace this panel manages, with how many servers each declares, runs and has crashed. Servers live in a workspace; tools take `workspace` to pick one and use the default otherwise.',
    scope: 'read',
    annotations: { readOnlyHint: true, openWorldHint: false },
    input: noArgs,
    run: async (_args, api) => {
      const { workspaces } = await api.request('GET', '/api/workspaces') as { workspaces: Array<{ id: string, label: string, serverCount: number, runningCount: number, crashedCount: number, configError: string | null }> }
      return data({ workspaces: workspaces.map(item => ({ id: item.id, label: item.label, servers: item.serverCount, running: item.runningCount, crashed: item.crashedCount, ...(item.configError === null ? {} : { configError: item.configError }) })) })
    },
  },
  {
    name: 'list_servers',
    title: 'List servers',
    description: 'Every server a workspace declares and its live state: status, health, port, url, pid and the last error. Look here before starting anything yourself — a server already declared must be started through the panel, never launched a second time from a shell.',
    scope: 'read',
    annotations: { readOnlyHint: true, openWorldHint: false },
    input: inWorkspace,
    run: async (args, api) => {
      const { servers } = await api.request('GET', '/api/servers', { query: { workspace: args.workspace as string | undefined } }) as { servers: ServerViewLike[] }
      return data({ servers: servers.map(serverRow) })
    },
  },
  {
    name: 'get_server',
    title: 'Get a server',
    description: 'One server in full: its declaration (command, args, cwd, port, env) and state, including the last stderr lines of a crash.',
    scope: 'read',
    annotations: { readOnlyHint: true, openWorldHint: false },
    input: oneServer,
    run: async (args, api) => {
      const { server } = await api.request('GET', `/api/servers/${enc(args.id as string)}`, { query: { workspace: args.workspace as string | undefined } }) as { server: ServerViewLike & Record<string, unknown> }
      const { history: _history, resources: _resources, ...rest } = server
      return data({ server: rest })
    },
  },
  {
    name: 'server_logs',
    title: 'Read server logs',
    description: 'The latest lines a server printed (stdout, stderr and the panel\'s own system lines), oldest first. Read this to find out why a server crashed or is unhealthy.',
    scope: 'read',
    annotations: { readOnlyHint: true, openWorldHint: false },
    input: lazy(() => type({ 'id': serverId, 'workspace?': workspace, 'lines?': type('1 <= number.integer <= 2000').describe('how many lines, newest kept; default 100') }).onUndeclaredKey('reject')),
    run: async (args, api) => {
      const { lines } = await api.request('GET', `/api/servers/${enc(args.id as string)}/logs`, { query: { workspace: args.workspace as string | undefined, limit: (args.lines as number | undefined) ?? 100 } }) as { lines: Array<{ ts: number, stream: string, text: string }> }
      return { text: lines.length === 0 ? '(no output buffered)' : lines.map(line => `${line.stream === 'stdout' ? '' : `[${line.stream}] `}${line.text}`).join('\n') }
    },
  },
  {
    name: 'start_server',
    title: 'Start a server',
    description: 'Start a declared server and wait until it is ready. `freePort: true` first frees its port from a stale process the panel can identify.',
    scope: 'lifecycle',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    input: lazy(() => type({ 'id': serverId, 'workspace?': workspace, 'freePort?': type('boolean').describe('free the port first when a stale process holds it') }).onUndeclaredKey('reject')),
    run: async (args, api) => {
      const query = { workspace: args.workspace as string | undefined }
      if (args.freePort === true) {
        const freed = action(await api.request('POST', `/api/servers/${enc(args.id as string)}/free-port`, { query }), 'port freed')
        if (freed.isError === true)
          return freed
      }
      return action(await api.request('POST', `/api/servers/${enc(args.id as string)}/start`, { query }), `${String(args.id)} started`)
    },
  },
  {
    name: 'stop_server',
    title: 'Stop a server',
    description: 'Stop one server gracefully, leaving the panel and every other server running.',
    scope: 'lifecycle',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    input: oneServer,
    run: async (args, api) => action(await api.request('POST', `/api/servers/${enc(args.id as string)}/stop`, { query: { workspace: args.workspace as string | undefined } }), `${String(args.id)} stopped`),
  },
  {
    name: 'restart_server',
    title: 'Restart a server',
    description: 'Stop then start one server, re-reading its declaration. Use after changing its code or config.',
    scope: 'lifecycle',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    input: oneServer,
    run: async (args, api) => action(await api.request('POST', `/api/servers/${enc(args.id as string)}/restart`, { query: { workspace: args.workspace as string | undefined } }), `${String(args.id)} restarted`),
  },
  {
    name: 'free_port',
    title: 'Free a server\'s port',
    description: 'Stop the stale process holding a server\'s port, when the panel can identify it. Refuses a process it cannot identify or one it supervises.',
    scope: 'lifecycle',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    input: oneServer,
    run: async (args, api) => action(await api.request('POST', `/api/servers/${enc(args.id as string)}/free-port`, { query: { workspace: args.workspace as string | undefined } }), 'port freed'),
  },
  {
    name: 'deploy_server',
    title: 'Deploy a server',
    description: 'Run a server\'s declared deploy steps (for example pull, install, build), then restart it if it was running.',
    scope: 'lifecycle',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    input: oneServer,
    run: async (args, api) => data(await api.request('POST', `/api/servers/${enc(args.id as string)}/deploy`, { query: { workspace: args.workspace as string | undefined } }) as Record<string, unknown>),
  },
  {
    name: 'add_server',
    title: 'Declare a server',
    description: 'Declare a new long-lived server so the panel supervises it; then start it with start_server. `command` is a program and `args` its arguments, never one shell line (use command "sh" with args ["-c", "…"] for a pipeline). Give `cwd` as an absolute path and a `port` no other server uses. Secret values never go in `env`: declare their names in `secretEnv` and ask the user to set them.',
    scope: 'config',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    input: lazy(() => type({
      'id': type('/^[a-z0-9][a-z0-9_-]*$/').describe('lowercase letters, digits, - and _'),
      'workspace?': workspace,
      'command': type('string >= 1').describe('the program to run, e.g. node'),
      'args?': type('string[]').describe('its arguments, one per item'),
      'cwd?': type('string').describe('absolute working directory'),
      'port?': type('1 <= number.integer <= 65535').describe('the port it listens on'),
      'env?': type('Record<string, string>').describe('non-secret environment variables'),
      'secretEnv?': type('string[]').describe('names of secret variables the user sets separately'),
      'autostart?': type('boolean').describe('start it whenever the panel starts'),
      'persistent?': type('boolean').describe('keep it running even while the panel is down; ask the user first'),
      'label?': type('string').describe('a display name'),
    }).onUndeclaredKey('reject')),
    run: async (args, api) => {
      const { workspace: target, ...body } = args
      return data(await api.request('POST', '/api/servers', { query: { workspace: target as string | undefined }, body }) as Record<string, unknown>)
    },
  },
  {
    name: 'update_server',
    title: 'Change a server',
    description: 'Change fields of a declared server (for example port, args, env, autostart). `changes` holds only the fields to change; a nested group merges key by key and null clears a key. Restart the server afterwards for a running process to pick it up.',
    scope: 'config',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    input: lazy(() => type({ 'id': serverId, 'workspace?': workspace, 'changes': type('object').describe('the fields to change, as in add_server') }).onUndeclaredKey('reject')),
    run: async (args, api) => data(await api.request('PATCH', `/api/servers/${enc(args.id as string)}`, { query: { workspace: args.workspace as string | undefined }, body: args.changes }) as Record<string, unknown>),
  },
  {
    name: 'remove_server',
    title: 'Remove a server',
    description: 'Stop a server and delete its declaration. Its logs and data directories are left on disk. Confirm with the user first.',
    scope: 'config',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    input: oneServer,
    run: async (args, api) => {
      await api.request('DELETE', `/api/servers/${enc(args.id as string)}`, { query: { workspace: args.workspace as string | undefined } })
      return { text: `${String(args.id)} removed`, structured: { ok: true } }
    },
  },
  {
    name: 'list_jobs',
    title: 'List scheduled jobs',
    description: 'Every scheduled job in a workspace: its schedule, whether it is running, and how its last run ended.',
    scope: 'read',
    annotations: { readOnlyHint: true, openWorldHint: false },
    input: inWorkspace,
    run: async (args, api) => {
      const list = await api.request('GET', '/api/jobs', { query: { workspace: args.workspace as string | undefined } }) as { jobs: Array<Record<string, unknown>>, fileError?: string }
      const jobs = list.jobs.map(({ lastRunAt: _a, lastExitCode: _b, ...job }) => job)
      return data({ jobs, ...(list.fileError === undefined ? {} : { fileError: list.fileError }) })
    },
  },
  {
    name: 'run_job',
    title: 'Run a job now',
    description: 'Start a scheduled job immediately, outside its schedule. Returns its run id at once; read job_log for the output.',
    scope: 'lifecycle',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    input: oneJob,
    run: async (args, api) => data(await api.request('POST', `/api/jobs/${enc(args.id as string)}/run`, { query: { workspace: args.workspace as string | undefined } }) as Record<string, unknown>),
  },
  {
    name: 'job_log',
    title: 'Read a job\'s log',
    description: 'The latest output of a job\'s runs, oldest first.',
    scope: 'read',
    annotations: { readOnlyHint: true, openWorldHint: false },
    input: lazy(() => type({ 'id': jobId, 'workspace?': workspace, 'lines?': type('50 <= number.integer <= 5000').describe('how many lines; default 100') }).onUndeclaredKey('reject')),
    run: async (args, api) => {
      const log = await api.request('GET', `/api/jobs/${enc(args.id as string)}/log`, { query: { workspace: args.workspace as string | undefined, tail: (args.lines as number | undefined) ?? 100 } }) as { enabled: boolean, lines: Array<{ stream: string, text: string }> }
      if (!log.enabled)
        return { text: 'this workspace does not keep job logs (logs.persist is off)' }
      return { text: log.lines.length === 0 ? '(no output yet)' : log.lines.map(line => `${line.stream === 'stdout' ? '' : `[${line.stream}] `}${line.text}`).join('\n') }
    },
  },
]

/** What the server tells a model once, at discovery: the rules the tool descriptions cannot carry. */
export const MCP_INSTRUCTIONS = [
  'home-hosted supervises the long-lived servers on this machine and already knows which exist, their ports and whether they run.',
  'Look before acting: list_servers first. Never start a second copy of a declared server from a shell, nohup, tmux or a hand-written unit, and never kill a supervised process by pid — use the lifecycle tools.',
  'A new long-lived process is declared with add_server and started with start_server. Ask the user before choosing persistent, before removing a server, and for any secret value.',
].join(' ')
