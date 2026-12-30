import type { StateServer, StateWorkspace } from '#src/cli/panel-state'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, fail, green, invocation, paint, printJson, refusal } from '#src/cli/io'
import { liveControl } from '#src/cli/panel-api'
import { isServerList, isUnhealthy, oneLine, readPanelState, reasonOf, serverNeedsAttention, STATE_PATH, stateFrom } from '#src/cli/panel-state'
import { decimalPort } from '#src/cli/values'
import { shellQuote } from '#src/helpers/shell'

/**
 * `ls [--workspace W | --all | --port N] [--json]` — the entries one workspace (or every one) declares,
 * live from the panel when it is up, or read-only from each `servers.config.json` when it is not.
 * `--port` keeps the entries that declare a port and says what listens on it; it signals nothing.
 */

export const lsArgs = {
  workspace: { type: 'string', alias: 'w', description: 'the workspace to list (default: the default workspace)' },
  all: { type: 'boolean', description: 'list every workspace' },
  port: { type: 'string', description: 'only the servers that declare this port, in every workspace, and what listens on it' },
  json: { type: 'boolean', description: 'print machine-readable JSON' },
} as const

export interface LsRow {
  workspaceId: string
  id: string
  /** `null` with no panel, like every live field below: nothing can say whether it runs. */
  status: string | null
  health: string | null
  port: number | null
  url: string | null
  pid: number | null
  command: string
  args: string[]
  autostart: boolean
  persistent: boolean
  enabled: boolean
  /** One line: the last error, or what the failing health check found. */
  lastError: string | null
  restartFields?: string[]
  restartRequired: boolean | null
  attention?: true
}

export function rowFromView(view: StateServer, workspaceId: string): LsRow {
  const config = view.config ?? {}
  return {
    workspaceId,
    id: view.id,
    status: view.status ?? null,
    health: view.health ?? null,
    port: config.port ?? null,
    url: view.url ?? null,
    pid: view.pid ?? null,
    command: config.command ?? '',
    args: config.args ?? [],
    autostart: config.autostart === true,
    persistent: config.persistent === true,
    enabled: config.enabled !== false,
    lastError: reasonOf(view),
    ...(view.restartFields ? { restartFields: view.restartFields } : {}),
    restartRequired: view.restartRequired === true,
    ...(serverNeedsAttention(view) ? { attention: true } : {}),
  }
}

type TableRow = Pick<LsRow, 'id' | 'status' | 'port' | 'command' | 'args' | 'autostart' | 'persistent' | 'enabled'> & Partial<LsRow>

/** One word: an entry that runs but fails its health check is not simply `running`. */
function statusWord(row: Pick<TableRow, 'status' | 'health'>): string {
  if (row.status === null)
    return '—'
  return isUnhealthy({ status: row.status, health: row.health ?? undefined }) ? 'unhealthy' : row.status
}

/** The table: `ID STATUS PORT COMMAND`, flags after the command; `WORKSPACE` first across workspaces. Jobs have `job ls`. */
export function lsLines(rows: readonly TableRow[], options: { workspaces?: boolean } = {}): string[] {
  const header = [...(options.workspaces === true ? ['WORKSPACE'] : []), 'ID', 'STATUS', 'PORT', 'COMMAND']
  const cells = rows.map((row) => {
    const flags = [
      row.autostart ? 'autostart' : '',
      row.persistent ? 'persistent' : '',
      row.enabled ? '' : 'disabled',
    ].filter(Boolean)
    return [
      ...(options.workspaces === true ? [row.workspaceId ?? '—'] : []),
      row.id,
      statusWord(row),
      row.port === null ? '—' : String(row.port),
      `${[row.command, ...row.args].map(word => /[\s'"$`\\;()&|<>*?]/.test(word) ? shellQuote(word) : word).join(' ')}${flags.length === 0 ? '' : `  (${flags.join(', ')})`}`,
    ]
  })
  const widths = header.slice(0, -1).map((title, index) => Math.max(title.length, ...cells.map(cell => cell[index]!.length)))
  const line = (columns: string[]): string => [
    ...columns.slice(0, -1).map((column, index) => column.padEnd(widths[index]!)),
    columns[columns.length - 1]!,
  ].join('  ').trimEnd()
  return [line(header), ...cells.map(line)]
}

function printTable(rows: readonly LsRow[], options: { workspaces?: boolean } = {}): void {
  const [header, ...lines] = lsLines(rows, options)
  process.stdout.write(`${bold(header!)}\n`)
  for (const [index, line] of lines.entries()) {
    const row = rows[index]!
    process.stdout.write(`${row.attention === true ? paint('31', line) : row.status === 'running' ? line.replace(/(?<=\s)running(?=\s)/, green('running')) : line}\n`)
  }
}

/** Another workspace, so an entry that is not in this list can still be found. Counts are absent when unknown. */
export interface OtherWorkspace {
  id: string
  servers?: number
  running?: number
  needingAttention?: number
}

export function otherWorkspacesLine(others: readonly OtherWorkspace[]): string | null {
  if (others.length === 0)
    return null
  const named = others.map(({ id, servers, needingAttention = 0 }) => {
    const count = servers === undefined ? 'cannot be read' : `${servers} server${servers === 1 ? '' : 's'}`
    return `${id} (${count}${needingAttention === 0 ? '' : `, ${needingAttention} need${needingAttention === 1 ? 's' : ''} attention`})`
  })
  return `other workspaces: ${named.join(', ')} — \`${invocation()} ls --all\` lists them`
}

function liveOthers(state: readonly StateWorkspace[], current: string): OtherWorkspace[] {
  return state.filter(workspace => workspace.id !== current).map(workspace => workspace.configError
    ? { id: workspace.id }
    : ({
        id: workspace.id,
        servers: workspace.servers.length,
        running: workspace.servers.filter(server => server.status === 'running').length,
        needingAttention: workspace.servers.filter(serverNeedsAttention).length,
      }))
}

/** What this home declares, read with no panel. `rows` is `null` for a workspace whose files cannot be read. */
async function offlineReader(): Promise<{ defaultId: string, ids: string[] | null, rows: (id: string) => LsRow[] | null }> {
  const { default: fs } = await import('node:fs')
  const { defaultWorkspaceId, declaredWorkspaceIds, readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  const { readStateFile } = await import('#src/helpers/config-text')
  const { workspacesPath } = await import('#src/helpers/paths')
  const { serversReader } = await import('#src/cli/down')
  const read = await serversReader()
  let ids: string[] | null = []
  if (fs.existsSync(workspacesPath)) {
    try {
      ids = declaredWorkspaceIds(JSON.parse(readStateFile(workspacesPath)))
    }
    catch {
      ids = null
    }
  }
  return {
    defaultId: readDefaultWorkspaceId(workspacesPath),
    // A home before its first `up`, or an empty registry, has only the default workspace.
    ids: ids !== null && ids.length === 0 ? [defaultWorkspaceId([])] : ids,
    rows: (id) => {
      const { servers, complete } = read(id)
      return complete
        ? servers.map(server => ({
            ...rowFromView({ id: server.id, config: { ...server, port: server.port ?? null } }, id),
            restartRequired: null,
          }))
        : null
    },
  }
}

const cannotRead = (id: string): string => `cannot read the servers of workspace "${id}" — \`${invocation()} up\` names the problem`

function inventoryWarning(id: string, error: string): string {
  return `workspace "${id}" may have stale or missing servers: ${oneLine(error)}`
}

/** Every workspace's rows, and the ones that could not be read. */
async function everyWorkspace(): Promise<{ panelPid: number | null, live: boolean, rows: LsRow[], unreadable: string[], problems: string[] }> {
  const result = await liveControl('GET', STATE_PATH, {})
  if (result !== null) {
    const state = stateFrom(result.answer)
    if (state === null)
      fail(`the panel on ${result.runtime.url} is home-hosted ${result.runtime.version}, which cannot list every workspace from the CLI — restart it on this release`)
    const { readRuntime } = await import('#src/helpers/daemon')
    const broken = state.filter(workspace => workspace.configError)
    return {
      panelPid: readRuntime()?.pid ?? null,
      live: true,
      rows: state.flatMap(workspace => workspace.servers.map(server => rowFromView(server, workspace.id))),
      unreadable: broken.map(workspace => workspace.id),
      problems: broken.map(workspace => inventoryWarning(workspace.id, workspace.configError!)),
    }
  }
  const offline = await offlineReader()
  const problems: string[] = []
  if (offline.ids === null)
    problems.push(`cannot read the list of workspaces (workspaces.json), so only "${offline.defaultId}" is shown — \`${invocation()} up\` names the problem`)
  const rows: LsRow[] = []
  const unreadable: string[] = []
  for (const id of offline.ids ?? [offline.defaultId]) {
    const read = offline.rows(id)
    if (read === null) {
      unreadable.push(id)
      problems.push(cannotRead(id))
    }
    else {
      rows.push(...read)
    }
  }
  return { panelPid: null, live: false, rows, unreadable, problems }
}

const NO_STATUS = (): string => `${dim(`the panel is not running, so no status — \`${invocation()} up\``)}\n`

/** A pid on the port that this panel knows: one of its servers' processes, or the panel and its helpers. */
export type PortOwner = { pid: number, workspaceId: string, id: string } | { pid: number, panel: true }

export interface PortUse {
  number: number
  listening: boolean
  /** Empty while `listening` when this user may not see whose socket it is. */
  pids: number[]
  owners?: PortOwner[]
}

/** Two readings, because either alone misleads: a connect cannot name a pid, and an unlisted pid is not a free port. */
async function portUse(port: number, rows: readonly LsRow[], panelPid: number | null): Promise<PortUse> {
  const { networkInterfaces } = await import('node:os')
  const { listPortHolders, probePort } = await import('#src/providers/port')
  // A server may be bound to one LAN address only.
  const addresses = Object.values(networkInterfaces()).flatMap(list => list ?? []).filter(entry => entry.family === 'IPv4').map(entry => entry.address)
  const hosts = [...new Set(['127.0.0.1', '::1', ...addresses])]
  const [pids, ...answers] = await Promise.all([listPortHolders(port), ...hosts.map(host => probePort(host, port))])
  const use: PortUse = { number: port, listening: pids.length > 0 || answers.includes(true), pids }
  if (panelPid === null || pids.length === 0)
    return use
  const { processTreeOwners } = await import('#src/providers/proc')
  const servers = new Map(rows.flatMap(row => row.pid === null ? [] : [[row.pid, row] as const]))
  // The panel last: its servers are its descendants, and the first root to claim a pid keeps it.
  const roots = await processTreeOwners([...servers.keys(), panelPid])
  const owners = pids.flatMap((pid): PortOwner[] => {
    const root = roots.get(pid)
    const row = root === undefined ? undefined : servers.get(root)
    return row !== undefined ? [{ pid, workspaceId: row.workspaceId, id: row.id }] : root === panelPid ? [{ pid, panel: true }] : []
  })
  return { ...use, ...(owners.length === 0 ? {} : { owners }) }
}

export function portLine(use: PortUse, live: boolean): string {
  if (!use.listening)
    return `port ${use.number}: nothing listens on it`
  if (use.pids.length === 0)
    return `port ${use.number}: in use, owner not visible to this user`
  const named = use.pids.map((pid) => {
    const owner = use.owners?.find(entry => entry.pid === pid)
    // With no panel there is nobody to ask whose it is.
    const whose = owner === undefined ? live ? ' (not supervised by this panel)' : '' : 'panel' in owner ? ' (this panel)' : ` (${owner.workspaceId}/${owner.id})`
    return `pid ${pid}${whose}`
  })
  return `port ${use.number}: in use by ${named.join(', ')}`
}

/** A whole decimal port, or a refusal. */
function readPort(raw: string): number {
  const port = decimalPort(raw)
  if (port === null)
    fail(`--port takes a whole number from 1 to 65535, not "${raw}"`)
  return port
}

/** `ls --all` and `ls --port`. What can be read is printed; anything that cannot is named on stderr and exits 1. */
async function runLsAll(json: boolean, port?: number): Promise<void> {
  const { panelPid, live, rows: every, unreadable, problems } = await everyWorkspace()
  const rows = port === undefined ? every : every.filter(row => row.port === port)
  const use = port === undefined ? undefined : await portUse(port, every, panelPid)
  if (json) {
    printJson({ workspace: null, panelRunning: live, ...(use === undefined ? {} : { port: use }), servers: rows, ...(unreadable.length === 0 ? {} : { unreadableWorkspaces: unreadable }) })
  }
  else if (rows.length === 0) {
    if (port !== undefined)
      process.stdout.write(`${dim(`${problems.length ? 'no visible server' : 'no server'} declares port ${port}`)}\n`)
    else if (problems.length === 0)
      process.stdout.write(`${dim(`no servers in any workspace — \`${invocation()} add <id> -- <command>\` declares one`)}\n`)
  }
  else {
    printTable(rows, { workspaces: true })
    if (!live)
      process.stdout.write(NO_STATUS())
  }
  if (use !== undefined && !json)
    process.stdout.write(`${portLine(use, live)}\n`)
  for (const problem of problems)
    refusal(problem)
  if (problems.length > 0)
    process.exitCode = 1
}

export async function runLs(input: { workspace?: string, all?: boolean, port?: string, json?: boolean }): Promise<void> {
  const workspace = input.workspace === undefined || input.workspace.length === 0 ? undefined : input.workspace
  if (input.all === true || input.port !== undefined) {
    const flag = input.port === undefined ? '--all' : '--port'
    if (workspace !== undefined)
      fail(`ls ${flag} looks in every workspace — drop --workspace, or ${flag}`)
    await runLsAll(input.json === true, input.port === undefined ? undefined : readPort(input.port))
    return
  }

  let fileError: string | null | undefined
  let rows: LsRow[]
  let workspaceId: string
  let others: OtherWorkspace[] | null
  const result = await liveControl('GET', '/_hh/servers', { query: { workspace } })
  const live = result !== null
  if (live) {
    const { runtime, answer } = result
    if (answer.status === 404 && (answer.body as { code?: string } | null)?.code !== 'UNKNOWN_WORKSPACE')
      fail(`the panel on ${runtime.url} is home-hosted ${runtime.version}, which cannot list servers from the CLI — restart it on this release`)
    if (answer.status !== 200)
      fail((answer.body as { message?: string } | null)?.message ?? `the panel answered ${answer.status}`)
    const body = answer.body as { servers?: StateServer[], workspaceId?: string, fileError?: string } | null
    const selected = workspace ?? body?.workspaceId
    if (typeof selected === 'string') {
      workspaceId = selected
    }
    else {
      // A panel from before the list included its resolved workspace.
      const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
      const { workspacesPath } = await import('#src/helpers/paths')
      workspaceId = readDefaultWorkspaceId(workspacesPath)
    }
    if (!isServerList(body?.servers) || !workspaceId.trim())
      fail('the panel did not return a server inventory')
    rows = body.servers.map(view => rowFromView(view, workspaceId))
    // Only a pointer to more, so a panel that cannot answer it costs the line, never the list.
    const { readRuntime } = await import('#src/helpers/daemon')
    const current = readRuntime()
    const state = current === null ? null : await readPanelState(current, 2500)
    fileError = body.fileError ?? state?.find(item => item.id === workspaceId)?.configError
    others = state === null ? null : liveOthers(state, workspaceId)
  }
  else {
    const offline = await offlineReader()
    workspaceId = workspace ?? offline.defaultId
    const read = offline.rows(workspaceId)
    if (read === null)
      fail(cannotRead(workspaceId))
    rows = read
    others = offline.ids?.filter(id => id !== workspaceId).map((id) => {
      const servers = offline.rows(id)?.length
      return { id, ...(servers === undefined ? {} : { servers }) }
    }) ?? null
  }

  if (fileError) {
    refusal(inventoryWarning(workspaceId, fileError))
    process.exitCode = 1
  }
  if (input.json === true) {
    printJson({ workspace: workspaceId, panelRunning: live, servers: rows, otherWorkspaces: others ?? undefined, unreadableWorkspaces: fileError ? [workspaceId] : undefined })
    return
  }
  if (rows.length === 0 && fileError)
    return
  if (rows.length === 0) {
    process.stdout.write(`${dim(`no servers in workspace "${workspaceId}" — \`${invocation()} add <id> -- <command>\` declares one`)}\n`)
  }
  else {
    printTable(rows)
    if (!live)
      process.stdout.write(NO_STATUS())
  }
  const line = otherWorkspacesLine(others ?? [])
  if (line !== null)
    process.stdout.write(`${dim(line)}\n`)
}

export const lsCommand = defineCommand({
  meta: { name: 'ls' },
  args: lsArgs,
  run: async ({ args }) => {
    await runLs({
      workspace: typeof args.workspace === 'string' ? args.workspace.trim() : undefined,
      all: args.all === true,
      port: typeof args.port === 'string' ? args.port.trim() : undefined,
      json: args.json === true,
    })
  },
})
