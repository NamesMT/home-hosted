import type { PersistentHandle } from '#src/providers/nanny-sweep'
import type { ServerConfig, StopConfig } from '#src/shared/contracts'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import process from 'node:process'
import { defineCommand } from 'citty'
import { dim, green, invocation, paint, refusal } from '#src/cli/io'
import { recordCleanStop } from '#src/helpers/last-stop'
import { versionMismatchNote } from '#src/helpers/version'
import { isComposeCommand } from '#src/providers/compose-argv'
import { waitForProcessExit } from '#src/providers/port'

/**
 * `down` stops the panel and everything it supervises, except `persistent: true` entries unless
 * `--with-persistent`. While the panel is up those are stopped through it, so the stop is recorded;
 * once it is gone their nannies are signalled directly.
 */

export interface DownOptions {
  withPersistent?: boolean
}

/** Which persistent entries this stop ended, as `(workspace, id)` — what `restart` starts back. */
export interface DownResult {
  /** False when a panel of this home may still be running; `restart` must not go on to `up` over it. */
  ok: boolean
  stoppedPersistent: Array<{ workspaceId: string, serverId: string }>
}

export async function runDown(options: DownOptions = {}): Promise<DownResult> {
  const { clearRuntime, configuredPanelAddress, inspectRuntime, isLiveLiveness, readRuntime, requestShutdown, sameRuntime } = await import('#src/helpers/daemon')

  const result: DownResult = { ok: true, stoppedPersistent: [] }
  // Snapshot before acting: "was running" minus "still running" is what was stopped, and `restart`
  // starts exactly that list.
  const before = options.withPersistent === true ? await livePersistents() : []
  const finish = async (): Promise<DownResult> => {
    result.stoppedPersistent.push(...await reportPersistent(options, before))
    return result
  }

  const runtime = readRuntime()
  if (runtime === null) {
    // A panel whose `run.json` is gone still listens. This only reports: it never signals what it cannot identify.
    const leftover = await configuredPanelAddress()
    if (leftover?.kind === 'panel') {
      // Refused, not a success line: a deploy chain that continues here starts a second panel.
      refusal(`this home's panel is answering on ${leftover.url}, but no run.json records which process owns it — stop it yourself, or free that port, then run \`${invocation()} up\``)
      process.exitCode = 1
      result.ok = false
      return finish()
    }
    // Another home's panel on the same port is not ours to stop.
    process.stdout.write(leftover?.kind === 'other'
      ? `home-hosted is not running (port ${leftover.port} is taken by another process — nothing of this home to stop)\n`
      : 'home-hosted is not running\n')
    // A persistent entry outlives the panel by design, so report it here too.
    return finish()
  }

  const { liveness, birthMs } = await inspectRuntime(runtime)
  // Nothing is behind the pid: delete the stale record and do not touch the network.
  if (liveness === 'gone') {
    clearRuntime(runtime)
    process.stdout.write(`home-hosted is not running (removed a stale run.json from home-hosted ${runtime.version})\n`)
    return finish()
  }

  const reportStopped = (forced: boolean): void => {
    process.stdout.write(`${green('stopped')}${forced ? ' (forced)' : ''} ${dim(`— was home-hosted ${runtime.version}`)}\n`)
    const note = versionMismatchNote(runtime.version)
    if (note !== null)
      process.stdout.write(`${dim(note)}\n`)
  }

  // The HTTP request and the grace period can both outlive the original process.
  // An unreadable birth time permits an authenticated stop, never a blind signal.
  const checkTarget = async (): Promise<'live' | 'gone' | 'unsafe'> => {
    const current = await inspectRuntime(runtime, birthMs)
    if (current.liveness === 'gone')
      return 'gone'
    const owner = readRuntime()
    if (birthMs === undefined || current.liveness !== 'live' || (owner !== null && !sameRuntime(runtime, owner)))
      return 'unsafe'
    return 'live'
  }
  const refuseSignal = (): DownResult => {
    refusal(`could not stop pid ${runtime.pid} — the original panel's identity could not be verified, so it was not signalled`)
    process.exitCode = 1
    result.ok = false
    return result
  }

  let stopping = true
  if (isLiveLiveness(liveness)) {
    process.stdout.write(`stopping pid ${runtime.pid}…\n`)
    const answered = await requestShutdown(runtime, 4000, { withPersistent: options.withPersistent === true })
    if (!answered) {
      const target = await checkTarget()
      if (target === 'unsafe')
        return refuseSignal()
      stopping = target === 'live' && signal(runtime.pid, 'SIGTERM')
    }
  }
  else {
    /**
     * The pid was born after this record was written, so it is a recycled number and must never be
     * signalled. The graceful stop is still offered because `/_hh/shutdown` authenticates itself with the
     * run.json token — which keeps a panel stoppable after a forward wall-clock step.
     */
    const answeredByPanel = await requestShutdown(runtime, 4000, { withPersistent: options.withPersistent === true })
    if (!answeredByPanel) {
      process.stdout.write(`home-hosted is not running (the pid in run.json, ${runtime.pid}, belongs to another process — it was not signalled)\n`)
      return finish()
    }
    process.stdout.write(`stopped the panel on ${runtime.url} (its pid in run.json, ${runtime.pid}, was another process and was left alone)\n`)
    clearRuntime(runtime, recordCleanStop)
    return finish()
  }

  const budget = stopping ? await shutdownBudget(options.withPersistent === true) : 0
  const target = await waitForProcessExit(runtime.pid, budget) ? 'gone' : await checkTarget()
  if (target === 'unsafe')
    return refuseSignal()
  if (target === 'gone') {
    clearRuntime(runtime, recordCleanStop)
    reportStopped(false)
    return finish()
  }
  process.stdout.write(`${dim('it did not stop in time — forcing')}\n`)
  forceStop(runtime.pid)
  // `forceStop` cannot report its own failure, so the wait decides the report, the exit code and
  // whether the record may go.
  if (!await waitForProcessExit(runtime.pid, 5000)) {
    // The remedy is part of the refusal: one message on stderr.
    refusal(`could not stop pid ${runtime.pid} — it is still running, and its record was kept`)
    process.stderr.write(`${dim(`stop it yourself with \`kill -9 ${runtime.pid}\` (Windows: \`taskkill /PID ${runtime.pid} /F\`), then run \`down\` again`)}\n`)
    process.exitCode = 1
    result.ok = false
    return finish()
  }
  clearRuntime(runtime, recordCleanStop)
  reportStopped(true)
  return finish()
}

/** The persistent entries this host has running, from every workspace's state files. */
export async function livePersistents(): Promise<PersistentHandle[]> {
  const { livePersistentEntries } = await import('#src/providers/nanny-sweep')
  const { hhDir } = await import('#src/helpers/paths')
  return livePersistentEntries(hhDir)
}

/** `workspace/id`, because a server id is only unique inside its workspace. */
export function persistentLabel(handle: Readonly<PersistentHandle>): string {
  return `${handle.workspaceId}/${handle.serverId}`
}

/** Stops what is left of the snapshot directly; returns which were ended here and which survived. */
async function stopPersistents(before: PersistentHandle[]): Promise<{ done: Set<string>, survived: Set<string> }> {
  const done = new Set<string>()
  const survived = new Set<string>()
  // Read again: a nanny the panel already ended must not be signalled a second time.
  const live = new Set((await livePersistents()).map(persistentLabel))
  const handles = before.filter(handle => live.has(persistentLabel(handle)))
  if (handles.length === 0)
    return { done, survived }

  const { stopPersistentEntries } = await import('#src/providers/nanny-sweep')
  const results = await stopPersistentEntries(handles, { stopFor: await stopPolicyLookup() })

  for (const result of results) {
    const label = persistentLabel(result.handle)
    if (result.stopped) {
      done.add(label)
      process.stdout.write(`${green('stopped')} persistent ${label}\n`)
      continue
    }
    survived.add(label)
    process.stderr.write(`${paint('31', 'error')} persistent ${label}: ${result.error}\n`)
  }
  const code = exitCodeForStops(results)
  if (code !== 0)
    process.exitCode = code
  return { done, survived }
}

/** Any survivor is a failure: the command was asked to stop it. */
export function exitCodeForStops(results: ReadonlyArray<Readonly<{ stopped: boolean }>>): 0 | 1 {
  return results.some(result => !result.stopped) ? 1 : 0
}

/**
 * Each entry's own `stop` policy: the nanny forwards that grace to its child, so a shorter one here
 * would SIGKILL a shutdown still within it.
 */
export async function stopPolicyLookup(): Promise<(handle: PersistentHandle) => StopConfig> {
  const { stopSchema } = await import('#src/shared/contracts')
  const read = await serversReader()
  const policies = new Map<string, Map<string, StopConfig>>()

  return (handle) => {
    let byId = policies.get(handle.workspaceId)
    if (byId === undefined) {
      byId = new Map(read(handle.workspaceId).servers.map(server => [server.id, server.stop]))
      policies.set(handle.workspaceId, byId)
    }
    return byId.get(handle.serverId) ?? stopSchema.assert({})
  }
}

/**
 * Every workspace's entries, read without seeding, and whether the answer is complete. An unreadable
 * config widens the stop budget instead of shortening it.
 */
async function configuredServers(): Promise<{ servers: ServerConfig[], complete: boolean }> {
  const { WorkspaceRegistry } = await import('#src/config/workspaces')
  const { DEFAULT_WORKSPACE_ID, workspacesPath } = await import('#src/helpers/paths')
  let ids = [DEFAULT_WORKSPACE_ID]
  let complete = true
  if (fs.existsSync(workspacesPath)) {
    const registry = new WorkspaceRegistry(workspacesPath)
    registry.load()
    if (registry.configError === null) {
      ids = registry.all().map(workspace => workspace.id)
    }
    else {
      complete = false
    }
  }

  const read = await serversReader()
  const servers: ServerConfig[] = []
  for (const id of ids) {
    const workspace = read(id)
    if (!workspace.complete)
      complete = false
    servers.push(...workspace.servers)
  }
  return { servers, complete }
}

/** One workspace's entries, with its `defaults` resolved as the panel does — a grace there counts too. */
export async function serversReader(): Promise<(workspaceId: string) => { servers: ServerConfig[], complete: boolean }> {
  const { readStateFile } = await import('#src/helpers/config-text')
  const { parseServersFile, parseWorkspaceSettings } = await import('#src/config/parse')
  const { workspaceServersPath, workspaceSettingsPath } = await import('#src/helpers/paths')
  return (workspaceId) => {
    const file = workspaceServersPath(workspaceId)
    if (!fs.existsSync(file)) {
      return { servers: [], complete: true }
    }
    const resolved = workspaceDefaults(workspaceId, readStateFile, workspaceSettingsPath, parseWorkspaceSettings)
    try {
      const parsed = parseServersFile(JSON.parse(readStateFile(file)), resolved.defaults)
      // Settings that cannot be turned into defaults hide a grace, so the answer is incomplete.
      return { servers: parsed.servers, complete: parsed.errors.length === 0 && resolved.complete }
    }
    catch {
      return { servers: [], complete: false }
    }
  }
}

/**
 * The `defaults` group a workspace's settings declare. An absent file is `{}` and complete; an
 * unreadable or rejected one is `complete: false`, which widens the wait — the safe direction.
 */
function workspaceDefaults(
  workspaceId: string,
  readStateFile: (file: string) => string,
  workspaceSettingsPath: (id: string) => string,
  parseWorkspaceSettings: (raw: unknown) => { config: { defaults?: Record<string, unknown> } | null, errors: string[] },
): { defaults: Record<string, unknown>, complete: boolean } {
  const file = workspaceSettingsPath(workspaceId)
  if (!fs.existsSync(file))
    return { defaults: {}, complete: true }
  try {
    const parsed = parseWorkspaceSettings(JSON.parse(readStateFile(file)))
    if (parsed.errors.length > 0)
      return { defaults: {}, complete: false }
    return { defaults: (parsed.config?.defaults ?? {}) as Record<string, unknown>, complete: true }
  }
  catch {
    return { defaults: {}, complete: false }
  }
}

const SHUTDOWN_FLOOR_MS = 20_000
const SHUTDOWN_CEILING_MS = 10 * 60_000
const COMPOSE_STOP_MS = 130_000

/** An unreadable config widens to the ceiling: too long costs a slower `down`, too short a SIGKILL mid-grace. */
async function shutdownBudget(withPersistent: boolean): Promise<number> {
  const { servers, complete } = await configuredServers()
  if (!complete) {
    process.stderr.write(`${dim('could not read every server config — allowing the panel the full stop budget')}\n`)
    return SHUTDOWN_CEILING_MS
  }
  return shutdownBudgetMs(servers, withPersistent)
}

/**
 * The slowest entry's stop (dispose stops workspaces through `Promise.all`): its grace, the SIGKILL
 * wait, a second round for a persistent child, and a compose stack's `docker stop` — plus a margin.
 */
export function shutdownBudgetMs(servers: ReadonlyArray<Pick<ServerConfig, 'command' | 'args' | 'persistent' | 'stop'>>, withPersistent: boolean): number {
  let slowest = 0
  for (const server of servers) {
    if (server.persistent && !withPersistent)
      continue
    const round = server.stop.graceMs + 2000
    let ms = round
    if (server.persistent && !server.stop.killGroup)
      ms += round
    if (server.stop.killPortHolders)
      ms += round
    if (isComposeCommand(server.command, server.args))
      ms += COMPOSE_STOP_MS
    slowest = Math.max(slowest, ms)
  }
  return Math.min(SHUTDOWN_CEILING_MS, Math.max(SHUTDOWN_FLOOR_MS, slowest + 10_000))
}

/**
 * Name what the flag left running, or stop what the panel could not and account for every entry in
 * the snapshot. A survivor is never reported as stopped.
 */
async function reportPersistent(options: DownOptions, before: PersistentHandle[] = []): Promise<DownResult['stoppedPersistent']> {
  if (options.withPersistent !== true) {
    const running = await livePersistents()
    if (running.length === 0)
      return []
    process.stdout.write(`${dim(`${running.length} persistent server(s) left running: ${running.map(persistentLabel).join(', ')}\n`)}`)
    process.stdout.write(`${dim(`stop one with \`${invocation()} stop <id>\`, or pass --with-persistent`)}\n`)
    return []
  }

  const ended = await stopPersistents(before)
  const stopped: DownResult['stoppedPersistent'] = []
  for (const handle of before) {
    const label = persistentLabel(handle)
    if (ended.survived.has(label))
      continue
    // Not ended here, so the panel did it on the way out.
    if (!ended.done.has(label))
      process.stdout.write(`${green('stopped')} persistent ${label}\n`)
    stopped.push({ workspaceId: handle.workspaceId, serverId: handle.serverId })
  }
  return stopped
}

function signal(pid: number, name: NodeJS.Signals): boolean {
  try {
    process.kill(pid, name)
    return true
  }
  catch {
    return false
  }
}

/**
 * Only the panel's own pid: `taskkill /T` follows parent pids, which a detached spawn keeps on
 * Windows, so it would also kill every persistent entry's nanny.
 */
export function forceStopCommand(pid: number, platform: NodeJS.Platform = process.platform): [string, string[]] | null {
  return platform === 'win32' ? ['taskkill', ['/PID', String(pid), '/F']] : null
}

function forceStop(pid: number): void {
  const command = forceStopCommand(pid)
  if (command !== null) {
    spawnSync(command[0], command[1], { windowsHide: true })
    return
  }
  signal(pid, 'SIGKILL')
}

export const downCommand = defineCommand({
  meta: { name: 'down' },
  args: {
    withPersistent: { type: 'boolean', description: 'also stop every persistent entry, in every workspace' },
  },
  run: async ({ args }) => {
    await runDown({ withPersistent: args.withPersistent === true })
  },
})
