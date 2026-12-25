import type { PanelProblem, StateServer } from '#src/cli/panel-state'
import type { Runtime } from '#src/helpers/runtime-record'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, firstRunPasswordState, green, invocation, paint, printJson, unrecordedFirstRunHint } from '#src/cli/io'
import { isUnhealthy, panelProblems, readPanelState, reasonOf, serverNeedsAttention } from '#src/cli/panel-state'

export const statusArgs = {
  json: { type: 'boolean', description: 'print machine-readable JSON' },
} as const

export async function runStatus(json: boolean): Promise<void> {
  const { configuredPanelAddress, isLiveLiveness, probeRuntime, readRuntime, requestControl, runtimeLiveness } = await import('#src/helpers/daemon')
  const { hhDir: dataRoot, workspaceDir, workspacesPath } = await import('#src/helpers/paths')
  const runtime = readRuntime()

  if (runtime === null) {
    // "Not running" vs "never set up": `workspaces.json` is written by the first `up`/`init`.
    const initialised = fs.existsSync(workspacesPath)
    // Only a deliberate `down` writes `.last-stop.json`; that is what tells "stopped" from "died".
    const { readLastStop } = await import('#src/helpers/last-stop')
    const lastStop = readLastStop()
    // A panel whose `run.json` is gone may still answer on its configured port. Report it, signal nothing.
    const listener = await configuredPanelAddress()
    const answering = listener?.kind === 'panel' ? listener.url : null
    // Not ours, but `up` will fail on it.
    const portTaken = listener?.kind === 'other' ? listener.port : null
    // A panel that answers without a record still supervises its servers: none of them survived it.
    const left = await leftRunning(answering === null)
    if (json) {
      // `liveness` is always present; `answering` separates a stopped panel from one serving without a record.
      printJson({
        running: false,
        initialised,
        liveness: 'gone',
        exitedCleanly: lastStop !== null,
        ...(lastStop === null ? {} : { lastStopAt: lastStop.at }),
        ...(answering === null ? {} : { answeringWithoutRecord: answering }),
        ...(portTaken === null ? {} : { portTakenByOther: portTaken }),
        ...left.json,
      })
    }
    else if (answering !== null) {
      process.stdout.write(`home-hosted is not running, but this home's panel is answering on ${answering} — no run.json records which process owns it, so this cannot name or signal a pid; stop it yourself, or free that port, then run \`${invocation()} up\`\n`)
    }
    else if (portTaken !== null) {
      process.stdout.write(`home-hosted is not running — its port ${portTaken} is taken by another process (another home's panel, or something else); free it or start with \`${invocation()} up --port <port>\`\n`)
    }
    else if (initialised) {
      process.stdout.write(`home-hosted is not running — start it with \`${invocation()} up\`\n`)
    }
    else {
      process.stdout.write(`home-hosted is not running — nothing is set up here yet; \`${invocation()} init\` creates a project, \`${invocation()} up\` starts one here\n`)
    }
    if (!json) {
      for (const line of left.lines)
        process.stdout.write(`  ${line}\n`)
    }
    process.exitCode = 1
    return
  }

  // pids are recycled: the record's `startedAt` decides whether the process is still this daemon.
  const liveness = await runtimeLiveness(runtime)
  const running = isLiveLiveness(liveness)
  const probe = running ? await probeRuntime(runtime) : { reachable: false, degraded: false, servers: null }
  // Older panels expose their live policy only through the session route. A config
  // change on disk could still be pending or refused, so never infer it from the file.
  let authRequired = probe.authRequired
  if (probe.reachable && authRequired === undefined) {
    const session = await requestControl(runtime, '/_hh/api/auth/session', 2500, 'GET')
    const required = session?.status === 200 ? (session.body as { authRequired?: unknown } | null)?.authRequired : undefined
    if (typeof required === 'boolean')
      authRequired = required
  }
  const left = running ? null : await leftRunning(true)
  const inventory = probe.reachable ? { api: '/api/state', spec: '/openapi/spec.json', index: '/openapi/index.json', cliAccess: 'owner' } : undefined

  // Read once, so both outputs agree.
  const health = running && probe.reachable ? await readServerHealth(runtime) : {}
  const { customUiInstalled, uiIdentity } = await import('#src/helpers/ui-dir')
  // Server logs live in the default workspace, by the panel's rule, not the literal `default` id.
  const workspaceId = probe.defaultWorkspaceId ?? (await import('#src/config/workspace-ids')).readDefaultWorkspaceId(workspacesPath)
  const serverLogsDir = path.join(workspaceDir(workspaceId), '.logs')
  const ui = { custom: customUiInstalled(dataRoot) }
  const uiMeta = uiIdentity(dataRoot)
  const uiLabel = ui.custom ? uiMeta.name ?? 'installed' : 'stock'
  // The panel's cached answer: `status` never asks the registry itself.
  const update = (await import('#src/helpers/update-notice')).cachedUpdate(runtime.version)

  if (json) {
    const { token: _token, ...safe } = runtime
    printJson({
      // First: a reader that cuts the document short still gets what is wrong.
      ...health,
      running,
      liveness,
      answering: probe.reachable,
      authRequired,
      inventory,
      degraded: probe.degraded,
      // `null` rather than `0` when the panel did not report a count.
      servers: probe.servers,
      // Only a record whose process is gone has an exit to describe: nobody ran `down`, so it died.
      ...(running ? {} : { exitedCleanly: false }),
      ...left?.json,
      ...safe,
      logsDir: serverLogsDir,
      ui: { custom: ui.custom, name: uiLabel, version: uiMeta.version },
      ...(update === null ? {} : { update }),
    })
    if (!running)
      process.exitCode = 1
    return
  }

  const uptime = formatDuration(Date.now() - runtime.startedAt)
  const state = !running
    ? liveness === 'recycled'
      ? paint('31', 'stale (the pid belongs to another process now)')
      : paint('31', 'stale (the process is gone)')
    : probe.degraded
      ? paint('33', 'running — a server needs attention')
      : probe.reachable ? green('running') : paint('33', 'running, but not answering')

  const rows: Array<[string, string]> = [
    ['status', state],
    ...(running ? [['servers', serversRow(probe.servers)] as [string, string]] : []),
    // Under `servers`, one line each, with no label of their own.
    ...serverLines(health.entries ?? []).map(line => ['', line] as [string, string]),
    ...problemLines(health.problems ?? []).map((line, index) => [index === 0 ? 'problems' : '', line] as [string, string]),
    ['pid', running ? `${runtime.pid} · up ${uptime}` : String(runtime.pid)],
    ['url', `${runtime.url} ${dim(`(${runtime.protocol})`)}`],
    ...(authRequired === false ? [['access', '/api on direct loopback: no credential needed'] as [string, string]] : []),
    ...(inventory ? [['inventory', `GET ${inventory.api} on the authorised origin; routes: GET ${inventory.spec}; ls and show use ${inventory.cliAccess} access`] as [string, string]] : []),
    ['project', runtime.projectDir],
    ['state', `${runtime.dataRoot} ${dim('(--home; config, secrets, logs and backups are under .hh/)')}`],
    ['log', runtime.logFile],
    // The filename convention, once there is a log it describes.
    ['serverlogs', fs.existsSync(serverLogsDir) && fs.readdirSync(serverLogsDir).some(name => name.endsWith('.log')) ? `${serverLogsDir} (one file per server: <id>.log)` : serverLogsDir],
    ['ui', ui.custom ? `custom — ${uiLabel} (revert with \`${invocation()} ui-revert\`)` : 'stock'],
  ]
  const initial = authRequired === false ? null : await firstRunPasswordState()
  if (initial?.kind === 'recorded')
    rows.push(['login', `${initial.account} / ${paint('33', initial.password)} ${dim('(the first-run secret — set your own in Global settings → Accounts)')}`])
  else if (initial?.kind === 'unrecorded')
    rows.push(['secret', paint('33', unrecordedFirstRunHint())])

  rows.push(...(await import('#src/cli/update-notice')).updateRows(update))

  process.stdout.write(`${bold(`home-hosted ${runtime.version}`)}\n`)
  const width = Math.max(...rows.map(([label]) => label.length))
  for (const [label, value] of rows)
    process.stdout.write(`  ${dim(label.padEnd(width))} ${value}\n`)
  for (const line of left?.lines ?? [])
    process.stdout.write(`  ${line}\n`)
  if (!running)
    process.exitCode = 1
}

/** What still runs with no panel, for both outputs. `survivors` is left out when a panel may still own the processes. */
async function leftRunning(panelGone: boolean): Promise<{ json: Record<string, unknown>, lines: string[] }> {
  const { livePersistents, persistentLabel } = await import('#src/cli/down')
  const { findSurvivors, survivorLabel } = await import('#src/cli/survivors')
  const persistent = await livePersistents()
  const survivors = panelGone ? await findSurvivors(persistent) : null
  const children = (survivors ?? []).filter(survivor => !survivor.persistent)
  return {
    json: {
      ...(persistent.length === 0
        ? {}
        : { persistentRunning: persistent.map(handle => ({ workspaceId: handle.workspaceId, serverId: handle.serverId, nannyPid: handle.state.nannyPid, childPid: handle.state.childPid })) }),
      ...(survivors === null ? {} : { survivors }),
    },
    lines: [
      ...(persistent.length === 0
        ? []
        : [
            `${paint('33', `${persistent.length} persistent server(s) still running without the panel:`)} ${persistent.map(persistentLabel).join(', ')}`,
            dim(`stop one with \`${invocation()} stop <id>\`, or all of them with \`${invocation()} down --with-persistent\``),
          ]),
      ...(children.length === 0
        ? []
        : [
            `${paint('33', `${children.length} other server(s) outlived the panel:`)} ${children.map(survivorLabel).join(', ')}`,
            dim(`after \`${invocation()} up\`, \`${invocation()} start <id>\` takes one back instead of starting a second copy`),
          ]),
    ],
  }
}

export interface StatusServer {
  workspaceId: string
  id: string
  status: string
  /** Absent when the panel is too old to say. */
  health?: string
  attention?: true
  /** One line: what stopped it, or what its health check found. */
  lastError?: string
  unhealthySince?: number
}

interface ServerHealth {
  entries?: StatusServer[]
  problems?: PanelProblem[]
}

/** Every server and every other problem. A key this panel cannot answer is left out: an empty list would say "none". */
async function readServerHealth(runtime: Runtime): Promise<ServerHealth> {
  const workspaces = await readPanelState(runtime)
  if (workspaces !== null) {
    return {
      entries: workspaces.flatMap(workspace => workspace.servers.map(server => statusServer(workspace.id, server))),
      problems: panelProblems(workspaces),
    }
  }
  const { requestControl } = await import('#src/helpers/daemon')
  const answer = await requestControl(runtime, '/_hh/usage', 5000, 'GET')
  const servers = answer?.status === 200 ? (answer.body as { servers?: Array<StateServer & { workspaceId: string }> } | null)?.servers : undefined
  return Array.isArray(servers) ? { entries: servers.map(server => statusServer(server.workspaceId, server)) } : {}
}

export function statusServer(workspaceId: string, server: StateServer): StatusServer {
  const reason = reasonOf(server)
  return {
    workspaceId,
    id: server.id,
    status: server.status ?? 'unknown',
    ...(server.health === undefined ? {} : { health: server.health }),
    ...(serverNeedsAttention(server) ? { attention: true } : {}),
    ...(reason === null ? {} : { lastError: reason }),
    ...(isUnhealthy(server) && typeof server.unhealthySince === 'number' ? { unhealthySince: server.unhealthySince } : {}),
  }
}

/** `id` in the default workspace, `workspace/id` in any other. */
function entryLabel(workspaceId: string, id: string): string {
  return workspaceId === 'default' ? id : `${workspaceId}/${id}`
}

/** One line per server, the ones needing attention first; `workspace/id` outside the default workspace. */
export function serverLines(servers: readonly StatusServer[]): string[] {
  const ordered = [...servers].sort((a, b) => Number(b.attention === true) - Number(a.attention === true))
  const width = Math.max(0, ...ordered.map(entry => entryLabel(entry.workspaceId, entry.id).length))
  return ordered.map((entry) => {
    const name = entryLabel(entry.workspaceId, entry.id).padEnd(width)
    // A process that runs but fails its check is not simply `running`.
    const status = isUnhealthy(entry) ? 'unhealthy' : entry.status
    if (entry.attention === true)
      return `${paint('31', `${name}  ${status}`)}  ${dim(`← needs attention${entry.lastError === undefined ? '' : `: ${entry.lastError}`}`)}`
    return `${name}  ${status === 'running' ? green(status) : dim(status)}`
  })
}

const PROBLEM_WORDS: Record<PanelProblem['kind'], string> = {
  'config': 'config',
  'jobs-file': 'jobs file',
  'orphan': 'orphan',
  'job-broken': 'job',
  'job-failed': 'job',
}

export function problemLines(problems: readonly PanelProblem[]): string[] {
  return problems.map((problem) => {
    const where = problem.id === undefined ? `of workspace ${problem.workspaceId}` : entryLabel(problem.workspaceId, problem.id)
    return `${paint('31', `${PROBLEM_WORDS[problem.kind]} ${where}`)}  ${dim(`← ${problem.message}`)}`
  })
}

/** "3 of 3 up", or `n/a` without a count. A stopped entry is neutral, not a failure. */
function serversRow(counts: { total: number, running: number } | null): string {
  if (counts === null)
    return dim('n/a (the panel did not report a count)')
  if (counts.total === 0)
    return 'none configured'
  return counts.running === counts.total
    ? green(`${counts.running} of ${counts.total} up`)
    : `${counts.running} of ${counts.total} up`
}

function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60)
    return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60)
    return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24)
    return `${hours}h ${minutes % 60}m`
  return `${Math.floor(hours / 24)}d ${hours % 24}h`
}

export const statusCommand = defineCommand({
  meta: { name: 'status' },
  args: statusArgs,
  run: async ({ args }) => {
    await runStatus(args.json === true)
  },
})
