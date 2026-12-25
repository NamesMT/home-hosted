import { Buffer } from 'node:buffer'
import process from 'node:process'
import { defineCommand } from 'citty'
import { workspaceFlag } from '#src/cli/entry-ref'
import { delay, dim, fail, green, invocation, paint, printJson } from '#src/cli/io'
import { plainIdProblem, unknownRefusal } from '#src/cli/server-ref'

/**
 * `start`/`stop`/`restart` for one supervised server, driven through the running panel's local
 * control channel. `restart`'s id is optional: bare `restart` is the panel's own "down, then up".
 */

export type ServerAction = 'start' | 'stop' | 'restart'

/** The panel's answer when a port is already free — success for `start --free-port`, refused alone. */
const NOTHING_LISTENING = /^nothing is listening on port \d+ any more$/

interface ActionBody {
  ok?: boolean
  error?: string
  message?: string
  code?: string
  dependents?: string[]
  /** The workspace of a persistent entry stopped through its nanny, with no panel running. */
  offline?: string
}

/** Why an action was not done: a line on stderr, or with `--json` the `error` of the one document. */
class ActionRefused extends Error {
  constructor(message: string, readonly info: {
    code?: string
    /** `message` without its output excerpt and hint, for `--json`. */
    headline?: string
    view?: LooseServerAnswer
    /** The panel gave this answer, so it can also say what state the server is in. */
    answered?: boolean
  } = {}) {
    super(message)
  }
}

function refuse(message: string, info?: ActionRefused['info']): never {
  throw new ActionRefused(message, info)
}

type Runtime = import('#src/helpers/daemon').Runtime

function workspaceQuery(workspace?: string): string {
  return workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`
}

/** `unknown server "x"`, with the workspace that does declare it, or the nearest id in this one. */
async function unknownServer(runtime: Runtime, action: string, reason: string, id: string, workspace?: string): Promise<never> {
  const { requestControl } = await import('#src/helpers/daemon')
  const { nearestWord } = await import('#src/cli/nearest')
  const refusal = await unknownRefusal(reason, { kind: 'server', id, command: action })
  if (refusal !== reason)
    refuse(refusal, { code: 'UNKNOWN_SERVER' })
  const answer = await requestControl(runtime, `/_hh/servers${workspaceQuery(workspace)}`, 5000, 'GET')
  const ids = answer?.status === 200 ? ((answer.body as { servers?: Array<{ id: string }> } | null)?.servers ?? []).map(entry => entry.id) : []
  const nearest = nearestWord(id, ids)
  refuse(`${reason}${nearest === null ? '' : ` — did you mean \`${nearest}\`?`} (\`${invocation()} ls${workspaceFlag(workspace)}\` lists them)`, { code: 'UNKNOWN_SERVER' })
}

/** Asks the running panel to act on one entry and maps its answer to an exit code; a refusal never returns. */
async function callServerAction(action: string, id: string, workspace?: string, options: { tolerateFree?: boolean } = {}): Promise<ActionBody> {
  const { clearRuntime, readRuntime, requestControl, runtimeIsAlive, runtimeIsGone } = await import('#src/helpers/daemon')

  const runtime = readRuntime()
  if (runtime === null || !await runtimeIsAlive(runtime)) {
    if (runtime !== null && await runtimeIsGone(runtime))
      clearRuntime(runtime)
    // A persistent entry outlives the panel, so `stop` still has a target: its nanny.
    if (action === 'stop')
      return stopPersistentWithoutPanel(id, workspace)
    refuse(`home-hosted is not running — start it with \`${invocation()} up\``)
  }

  const answer = await requestControl(runtime, `/_hh/servers/${encodeURIComponent(id)}/${action}${workspaceQuery(workspace)}`)
  if (answer === null)
    refuse(`the control panel is not answering on ${runtime.probeUrl}`)

  const body = (answer.body ?? {}) as ActionBody
  if (body.ok !== true) {
    const reason = body.error ?? body.message
    // For `start --free-port` a free port is the goal; for `free-port` alone it is a refusal.
    if (options.tolerateFree === true && reason !== undefined && NOTHING_LISTENING.test(reason))
      return { ...body, ok: true }
    if (body.code === 'UNKNOWN_SERVER')
      await unknownServer(runtime, action, reason ?? `unknown server "${id}"`, id, workspace)
    if (reason !== undefined)
      refuse(reason, { code: body.code, answered: true })
    // A panel from before this command answers a bare 404.
    if (answer.status === 404)
      refuse(`the panel on ${runtime.url} is home-hosted ${runtime.version}, which does not know this command — restart it on this release`)
    refuse(`the panel answered ${answer.status}`)
  }
  return body
}

/** `stop <id>` with no panel, through the entry's nanny. Two matches across workspaces are refused. */
async function stopPersistentWithoutPanel(id: string, workspace?: string): Promise<ActionBody> {
  const { livePersistents, persistentLabel, stopPolicyLookup } = await import('#src/cli/down')
  const live = await livePersistents()
  const matches = live.filter(handle => handle.serverId === id && (workspace === undefined || workspace.length === 0 || handle.workspaceId === workspace))

  if (matches.length === 0) {
    const others = live.length === 0
      ? ''
      : `; ${live.length} persistent server(s) are still running without it (${live.map(persistentLabel).join(', ')}) — \`${invocation()} down --with-persistent\` stops them`
    refuse(`home-hosted is not running, and no persistent entry "${label(id, workspace)}" is either${others}`)
  }
  if (matches.length > 1)
    refuse(`"${id}" is a persistent entry in ${matches.map(handle => handle.workspaceId).join(' and ')} — name one with --workspace`)

  const { stopPersistentEntries } = await import('#src/providers/nanny-sweep')
  const [result] = await stopPersistentEntries(matches, { stopFor: await stopPolicyLookup() })
  if (result === undefined || !result.stopped)
    refuse(`persistent ${persistentLabel(matches[0]!)}: ${result?.error ?? 'the stop did not complete'}`)
  return { ok: true, offline: matches[0]!.workspaceId }
}

function label(id: string, workspace?: string): string {
  return workspace === undefined ? id : `${workspace}/${id}`
}

/** `start` answers on spawn; an entry without a port is watched this long, to catch a crash on boot. */
const START_SETTLE_MS = 1000
/** How often a start is read back while it comes up. */
const POLL_MS = 250
/** Past the entry's own readiness timeout, so the panel's verdict lands before this gives up. */
const READY_SLACK_MS = 2000

/** Only the fields this command reads, loose because an older panel may answer. */
interface LooseServerAnswer {
  status?: string
  health?: string
  portState?: string
  lastError?: string | null
  restarts?: number
  startedAt?: number | null
  config?: { port?: number | null, health?: { enabled?: boolean, mode?: string, startTimeoutMs?: number, intervalMs?: number, timeoutMs?: number, unhealthyThreshold?: number } }
}

/** The entry's live view, or null when the panel cannot say (an old panel, a transient error). */
async function readView(runtime: Runtime, id: string, workspace?: string): Promise<{ status: number, view: LooseServerAnswer & ActionBody } | null> {
  const { requestControl } = await import('#src/helpers/daemon')
  const answer = await requestControl(runtime, `/_hh/servers/${encodeURIComponent(id)}${workspaceQuery(workspace)}`, 15_000, 'GET')
  if (answer === null)
    return null
  return { status: answer.status, view: (answer.body ?? {}) as LooseServerAnswer & ActionBody }
}

const ALREADY: Record<'start' | 'stop', readonly string[]> = {
  start: ['running', 'starting'],
  stop: ['stopped'],
}

/** What an action came to: the lines for a person, and what `--json` adds to the common fields. */
interface ActionOutcome {
  lines: string[]
  view?: LooseServerAnswer
  workspaceId?: string
  extra?: Record<string, unknown>
}

/**
 * Runs an action and prints what came of it: its lines, or with `--json` one document
 * `{ ok, id, workspaceId, status, health, … }`, which a refusal prints too before exiting 1.
 */
async function report(id: string, workspace: string | undefined, json: boolean, act: () => Promise<ActionOutcome>): Promise<void> {
  let outcome: ActionOutcome
  try {
    outcome = await act()
  }
  catch (error) {
    if (!(error instanceof ActionRefused))
      throw error
    if (!json)
      fail(error.message)
    const { answered, code, headline, view } = error.info
    printJson({
      ok: false,
      ...await target(id, workspace, view ?? (answered === true ? await currentView(id, workspace) : undefined)),
      error: headline ?? error.message,
      ...(code === undefined ? {} : { code }),
    })
    process.exitCode = 1
    return
  }
  if (json) {
    const view = outcome.view ?? await currentView(id, workspace)
    printJson({ ok: true, ...await target(id, outcome.workspaceId ?? workspace, view), ...outcome.extra })
    return
  }
  for (const line of outcome.lines)
    process.stdout.write(`${line}\n`)
}

/** The fields every document has. `status` and `health` are left out when the panel could not say. */
async function target(id: string, workspace: string | undefined, view: LooseServerAnswer | undefined): Promise<Record<string, unknown>> {
  return {
    id,
    workspaceId: await workspaceName(workspace),
    ...(view?.status === undefined ? {} : { status: view.status }),
    ...(view?.health === undefined ? {} : { health: view.health }),
  }
}

async function workspaceName(workspace: string | undefined): Promise<string> {
  if (workspace !== undefined && workspace.length > 0)
    return workspace
  const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  const { workspacesPath } = await import('#src/helpers/paths')
  return readDefaultWorkspaceId(workspacesPath)
}

async function currentView(id: string, workspace: string | undefined): Promise<LooseServerAnswer | undefined> {
  const { readRuntime } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  const read = runtime === null ? null : await readView(runtime, id, workspace)
  return read?.status === 200 ? read.view : undefined
}

/** Why this id cannot be acted on, or `null`. */
function idProblem(id: string, command: string, rest = ''): string | null {
  return id.length === 0 ? `${command} needs a server id — \`${invocation()} ls\` lists them` : plainIdProblem(id, command, rest)
}

/** A refusal before anything was asked, in the same form as any other: with `--json`, one document. */
export async function refuseServerAction(id: string, workspace: string | undefined, json: boolean, reason: string): Promise<void> {
  await report(id, workspace, json, async () => refuse(reason))
}

export async function runServerAction(action: ServerAction, id: string, workspace?: string, options: { json?: boolean, freePort?: boolean } = {}): Promise<void> {
  await report(id, workspace, options.json === true, async () => {
    // A port that stays taken would fail the start anyway; stop here with the port's own reason.
    const freed = options.freePort === true ? (await freePort(id, workspace, { tolerateFree: true })).lines : []
    // With `--json` nothing is printed before the document.
    if (options.json !== true) {
      for (const line of freed)
        process.stdout.write(`${line}\n`)
    }
    return serverAction(action, id, workspace)
  })
}

async function serverAction(action: ServerAction, id: string, workspace?: string): Promise<ActionOutcome> {
  // Asked first, so a start of a running entry says so instead of claiming it started it.
  if (action === 'start' || action === 'stop') {
    const { readRuntime, runtimeIsAlive } = await import('#src/helpers/daemon')
    const runtime = readRuntime()
    if (runtime !== null && await runtimeIsAlive(runtime)) {
      const before = await readView(runtime, id, workspace)
      if (before?.status === 404 && before.view.code === 'UNKNOWN_SERVER')
        await unknownServer(runtime, action, before.view.message ?? `unknown server "${id}"`, id, workspace)
      if (before?.status === 200 && before.view.status !== undefined && ALREADY[action].includes(before.view.status)) {
        return {
          lines: [`${green(action === 'start' ? 'already running' : 'already stopped')} ${label(id, workspace)}${before.view.status === 'starting' ? dim(' (still starting)') : ''}`],
          view: before.view,
          extra: { already: true },
        }
      }
    }
  }

  const body = await callServerAction(action, id, workspace)
  const settled = action === 'stop' ? null : await confirmStarted(id, workspace)

  const verb = action === 'start' ? 'started' : action === 'stop' ? 'stopped' : 'restarted'
  const state = action === 'restart' && settled !== null ? stateText(settled) : null
  const lines = [`${green(verb)} ${label(id, workspace)}${state === null ? '' : ` — ${state}`}`]
  if (body.offline !== undefined)
    lines.unshift(dim('the panel is not running — stopped the persistent entry through its nanny'))
  // The panel stops waiting at `startTimeoutMs` and supervises it anyway: "started" alone would hide that.
  if (settled?.health === 'unhealthy') {
    const port = settled.config?.port
    lines.push(`${paint('33', 'note')} it never answered${typeof port === 'number' ? ` on port ${port}` : ''}, so it is marked unhealthy — \`${invocation()} logs ${id}${workspaceFlag(workspace)}\` shows why`)
  }
  const dependents = action === 'stop' ? body.dependents ?? [] : []
  if (dependents.length > 0)
    lines.push(`${paint('33', 'note')} still running and depending on this: ${dependents.join(', ')}`)
  return {
    lines,
    ...(settled === null ? {} : { view: settled }),
    // No panel to ask, and the nanny confirmed the exit.
    ...(body.offline === undefined ? {} : { view: { status: 'stopped' }, workspaceId: body.offline }),
    ...(dependents.length === 0 ? {} : { extra: { dependents } }),
  }
}

/** `running, healthy`: a restart that came back is not yet one that works. */
function stateText(view: LooseServerAnswer): string | null {
  if (view.status !== 'running')
    return view.status ?? null
  switch (view.health) {
    case undefined:
      return 'running'
    case 'disabled':
      return 'running, no health check'
    case 'unknown':
      // With no port there is nothing to probe, so it stays unknown.
      return typeof view.config?.port === 'number' ? 'running, health not known yet' : 'running, no health check'
    default:
      return `running, ${view.health}`
  }
}

/**
 * An entry with a port is waited for until it is `running` (its readiness probe passed), bounded by its
 * own `health.startTimeoutMs`; one without is watched briefly. Either way, one that is already gone is a
 * refusal, so `start web && curl …` and a deploy chain do not continue past it.
 */
async function confirmStarted(id: string, workspace?: string): Promise<LooseServerAnswer | null> {
  const { readRuntime } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  if (runtime === null)
    return null

  const started = Date.now()
  let deadline = started + START_SETTLE_MS
  let view: LooseServerAnswer | null = null
  for (;;) {
    await delay(Math.max(0, Math.min(POLL_MS, deadline - Date.now())))
    const read = await readView(runtime, id, workspace)
    if (read === null || read.status !== 200)
      return null
    view = read.view
    const port = view.config?.port
    const hasPort = typeof port === 'number'
    if (hasPort)
      deadline = started + (view.config?.health?.startTimeoutMs ?? 20_000) + READY_SLACK_MS
    if (view.status === 'running' && (hasPort || Date.now() >= deadline))
      return view
    if (view.status !== 'running' && view.status !== 'starting')
      break
    if (Date.now() >= deadline) {
      if (!hasPort)
        return view
      refuse(`server "${label(id, workspace)}" is not ready after ${Math.round((deadline - started) / 1000)}s — it is still starting; \`${invocation()} logs ${id}${workspaceFlag(workspace)}\` shows why`, { view })
    }
  }

  const why = view.lastError === null || view.lastError === undefined || view.lastError.length === 0
    ? `status is ${view.status ?? 'unknown'}`
    : view.lastError
  const tail = await lastErrorLines(id, workspace)
  const shown = tail.length === 0 ? '' : `\n${tail.map(line => `  ${line}`).join('\n')}`
  const headline = `server "${label(id, workspace)}" did not stay up — ${why}`
  refuse(`${headline}${tail.length === 0 ? '' : ' — its last output:'}${shown}\nthe whole log: \`${invocation()} logs ${id}${workspaceFlag(workspace)}\``, { headline, view })
}

export interface DeployWait {
  view?: LooseServerAnswer
  /** Why it is not up, when it is not. */
  error?: string
}

/**
 * Watches the run a deploy started (`startedAt`) until it is healthy, or up when nothing checks it.
 * Stricter than `start`: a crash the panel already retries, a stop and an unhealthy server all end it.
 */
export async function awaitDeployed(id: string, workspace: string | undefined, startedAt: number, announce: (text: string) => void): Promise<DeployWait> {
  const { readRuntime } = await import('#src/helpers/daemon')
  const began = Date.now()
  let announced = false
  for (;;) {
    const runtime = readRuntime()
    const read = runtime === null ? null : await readView(runtime, id, workspace)
    if (read === null)
      return { error: 'the panel stopped answering during the wait' }
    if (read.status !== 200)
      return { error: read.view.message ?? `the panel answered ${read.status}` }
    const { view } = read
    const health = view.config?.health
    const hasPort = typeof view.config?.port === 'number'
    const checked = hasPort && health?.enabled !== false
    const readyMs = hasPort ? health?.startTimeoutMs ?? 20_000 : START_SETTLE_MS
    // An http check starts once the port answers, and takes this long to call it unhealthy.
    const probesMs = checked && health?.mode === 'http' ? (health.unhealthyThreshold ?? 3) * ((health.intervalMs ?? 0) + (health.timeoutMs ?? 0)) : 0
    const limitMs = readyMs + probesMs + READY_SLACK_MS
    const waited = Date.now() - began

    if (!announced) {
      announced = true
      const goal = checked ? `healthy on port ${view.config!.port}` : hasPort ? `accepting connections on port ${view.config!.port}` : 'up (it has no port to check)'
      announce(`steps finished; waiting until ${label(id, workspace)} is ${goal}, at most ${Math.ceil(limitMs / 1000)}s`)
    }

    // First: a stop leaves the old run's `startedAt` behind.
    if (view.status === 'stopped' || view.status === 'stopping')
      return { view, error: view.lastError ? view.lastError : 'it was stopped during the wait' }
    if (view.status === 'crashed' || view.status === 'backoff' || view.status === 'conflict')
      return { view, error: view.lastError ? view.lastError : `status is ${view.status}` }
    if (view.startedAt !== startedAt)
      return { view, error: 'the new process ended and another one was started' }
    if (view.status === 'running') {
      // The panel calls an unchecked entry `running` once its start window is over, answering or not.
      if (checked ? view.health === 'healthy' : hasPort ? view.portState === 'in-use' : waited >= START_SETTLE_MS)
        return { view }
      // A slow boot can fail its first checks, so the verdict counts once its start window is over.
      if (view.health === 'unhealthy' && waited >= readyMs)
        return { view, error: `it is running but unhealthy after ${Math.round(waited / 1000)}s` }
    }
    if (waited >= limitMs)
      return { view, error: `${checked || !hasPort ? 'it is not healthy' : `nothing answered on port ${view.config!.port}`} after ${Math.round(waited / 1000)}s` }
    await delay(POLL_MS)
  }
}

const CRASH_TAIL_LINES = 5

/** The last lines a server wrote: stderr when it wrote any, else whatever it wrote last. */
export function crashTail(raw: string, count = CRASH_TAIL_LINES): string[] {
  const lines: Array<{ stream?: string, text: string }> = []
  for (const row of raw.replace(/\r\n/g, '\n').split('\n')) {
    if (row.trim().length === 0)
      continue
    try {
      const parsed = JSON.parse(row) as { stream?: unknown, text?: unknown }
      if (typeof parsed.text === 'string')
        lines.push({ stream: typeof parsed.stream === 'string' ? parsed.stream : undefined, text: parsed.text })
    }
    catch {
    }
  }
  const stderr = lines.filter(line => line.stream === 'stderr')
  const pick = stderr.length > 0 ? stderr : lines.filter(line => line.stream !== 'system')
  return pick.slice(-count).map(line => line.text)
}

async function lastErrorLines(id: string, workspace?: string): Promise<string[]> {
  const fs = await import('node:fs')
  const path = await import('node:path')
  const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  const { workspaceLogsDir, workspacesPath } = await import('#src/helpers/paths')
  const ws = workspace === undefined || workspace.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspace
  const file = path.join(workspaceLogsDir(ws), `${id}.log`)
  try {
    const stat = fs.statSync(file)
    const size = Math.min(stat.size, 64 * 1024)
    const handle = fs.openSync(file, 'r')
    try {
      const buffer = Buffer.alloc(size)
      fs.readSync(handle, buffer, 0, size, stat.size - size)
      return crashTail(buffer.toString('utf8'))
    }
    finally {
      fs.closeSync(handle)
    }
  }
  catch {
    return []
  }
}

/**
 * `free-port` — the report separates pids that left, ones that had to be killed, and ones this panel
 * supervises and deliberately left alone.
 */
async function freePort(id: string, workspace?: string, options: { tolerateFree?: boolean } = {}): Promise<ActionOutcome> {
  const body = await callServerAction('free-port', id, workspace, { tolerateFree: options.tolerateFree }) as ActionBody & {
    port?: number | null
    terminated?: number[]
    forced?: number[]
    skipped?: number[]
    free?: boolean
  }

  const port = body.port ?? null
  const where = label(id, workspace)
  const terminated = body.terminated ?? []
  const forced = body.forced ?? []
  const skipped = body.skipped ?? []

  const parts: string[] = []
  if (terminated.length > 0)
    parts.push(`pid ${terminated.join(', ')} stopped`)
  if (forced.length > 0)
    parts.push(`pid ${forced.join(', ')} had to be killed`)
  if (skipped.length > 0)
    parts.push(`pid ${skipped.join(', ')} left alone (this panel supervises it)`)

  // `free: false` with nothing signalled: the port was already idle, or a socket survived.
  const idle = terminated.length === 0 && forced.length === 0 && skipped.length === 0
  if (port === null || idle) {
    return { lines: [`${green('port is free')} ${where}${port === null ? '' : ` on ${port}`}`], extra: { port } }
  }

  const detail = parts.join('; ')
  if (body.free === true)
    return { lines: [`${green('freed')} port ${port} for ${where} — ${detail}`], extra: { port, terminated, forced, skipped } }
  refuse(`port ${port} is still in use for ${where} — ${detail}`, { answered: true })
}

/** `start` and `stop`; `start --free-port` frees the port first. */
function serverCommand(action: ServerAction) {
  const withFreePort = action === 'start'
  return defineCommand({
    // No `description`: `cli.ts` owns the one copy (`SYNOPSIS` + `SUMMARIES`), and citty's usage printer never runs.
    meta: {
      name: action,
    },
    args: {
      // `required: false` so the message below names the id and where to find it.
      id: { type: 'positional', required: false, description: 'the server id from the workspace\'s servers.config.json' },
      workspace: { type: 'string', alias: 'w', description: 'the workspace to act in (default: the panel\'s default workspace)' },
      json: { type: 'boolean', description: 'print one document on stdout' },
      ...(withFreePort
        ? { 'free-port': { type: 'boolean', description: 'free the port first, then start (what the panel\'s "Kill what holds port N" button does)' } }
        : {}),
    },
    run: async ({ args }) => {
      const id = typeof args.id === 'string' ? args.id.trim() : ''
      const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : undefined
      const problem = idProblem(id, action, withFreePort && args['free-port'] === true ? ' --free-port' : '')
      if (problem !== null)
        return refuseServerAction(id, workspace, args.json === true, problem)
      await runServerAction(action, id, workspace, { json: args.json === true, freePort: withFreePort && args['free-port'] === true })
    },
  })
}

export const freePortCommand = defineCommand({
  meta: { name: 'free-port' },
  args: {
    id: { type: 'positional', required: false, description: 'the server whose port should be freed' },
    workspace: { type: 'string', alias: 'w', description: 'the workspace to act in (default: the panel\'s default workspace)' },
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  run: async ({ args }) => {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : undefined
    const problem = idProblem(id, 'free-port')
    if (problem !== null)
      return refuseServerAction(id, workspace, args.json === true, problem)
    await report(id, workspace, args.json === true, () => freePort(id, workspace))
  },
})

export const startCommand = serverCommand('start')
export const stopCommand = serverCommand('stop')
// No `restart` here: `restart <id>` is handled in `cli/restart.ts`.
