/**
 * A real `Supervisor` over a scratch workspace, plus the waits and probes its tests poll with.
 * Register `aroundEach(withSupervisorScope)` so concurrent tests never share a teardown stack.
 */
import type { ChildProcess } from 'node:child_process'
import type { ControlEndpoint } from '#src/services/control-server'
import type { ServerView } from '#src/shared/contracts'
import { AsyncLocalStorage } from 'node:async_hooks'
import { once } from 'node:events'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { SecretsStore } from '#src/config/secrets'
import { GlobalSettingsStore } from '#src/config/settings'
import { WorkspaceStore } from '#src/config/store'
import { isProcessAlive, parseProcBirth } from '#src/providers/port'
import { AuthService } from '#src/services/auth'
import { DdnsService } from '#src/services/ddns'
import { EventHub } from '#src/services/events'
import { HistoryStore } from '#src/services/history'
import { LogFiles } from '#src/services/log-files'
import { NotificationService } from '#src/services/notifications'
import { Supervisor } from '#src/services/supervisor'
import { TlsStore } from '#src/services/tls'
import { UsageRecorder } from '#src/services/usage'
import { testPort } from './ports'

type Cleanup = () => Promise<void> | void
const scope = new AsyncLocalStorage<Cleanup[]>()

/** Nested helpers register against the calling test even when several tests await the same tick. */
export function onCleanup(cleanup: Cleanup): void {
  const stack = scope.getStore()
  if (!stack)
    throw new Error('Register aroundEach(withSupervisorScope) before using supervisor fixtures')
  stack.push(cleanup)
}

export async function withSupervisorScope(run: () => Promise<void>): Promise<void> {
  const stack: Cleanup[] = []
  const errors: unknown[] = []
  try {
    await scope.run(stack, run)
  }
  catch (error) {
    errors.push(error)
  }
  // Unwind in reverse acquisition order. A failed stop must not skip later cleanup.
  for (const cleanup of stack.reverse()) {
    try {
      await cleanup()
    }
    catch (error) {
      errors.push(error)
    }
  }
  if (errors.length === 1)
    throw errors[0]
  if (errors.length > 1)
    throw new AggregateError(errors, 'Supervisor test or teardown failed')
}

/** Use the handle we spawned. A stop under test may have already reaped the old PID. */
export function trackChild(child: ChildProcess): number {
  if (child.pid === undefined)
    throw new Error('Could not spawn the test child')
  onCleanup(async () => {
    if (child.exitCode !== null || child.signalCode !== null)
      return
    child.kill('SIGKILL')
    await once(child, 'exit', { signal: AbortSignal.timeout(10_000) })
  })
  return child.pid
}

export async function scratchDir(prefix: string): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), prefix))
  onCleanup(() => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 3 }))
  return dir
}

/** A port no parallel test can be handed too (see `test/support/ports.ts`). */
export async function freePort(): Promise<number> {
  return testPort()
}

// Generous: spawned children under a full parallel run on a slow machine can take seconds to speak.
export async function waitFor<T>(probe: () => T | undefined | Promise<T | undefined>, timeoutMs = 30000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = await probe()
    if (value !== undefined && value !== false)
      return value
    if (Date.now() > deadline)
      throw new Error('waitFor timed out')
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

export interface SupervisorHarness {
  supervisor: Supervisor
  store: WorkspaceStore
  hub: EventHub
  settings: GlobalSettingsStore
  auth: AuthService
  control: ControlEndpoint
  tls: TlsStore
  notifications: NotificationService
  ddns: DdnsService
  /** The workspace's own state directory, so a second panel can boot over the same one. */
  dir: string
  nannyDir: string
  logDir: string
  logFiles: LogFiles
  history: HistoryStore
  usage: UsageRecorder
  secrets: SecretsStore
  /** How many times the supervisor has told the panel that something may have moved. */
  stateChanges: () => number
}

/**
 * A supervisor over a fresh workspace store and panel-wide settings.
 * `dir` reuses an existing state directory, to boot a second panel over it (a hard restart).
 */
export async function makeSupervisor(
  servers: Record<string, unknown>[],
  prepare?: (dir: string) => void | Promise<void>,
  existingDir?: string,
): Promise<SupervisorHarness> {
  const dir = existingDir ?? await scratchDir('hh-sup-')
  // State that must exist *before* the supervisor is constructed (a boot sweep, say).
  if (prepare !== undefined)
    await prepare(dir)
  const workspaceId = 'default'
  const file = path.join(dir, 'servers.config.json')
  await fs.promises.writeFile(file, JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers }, null, 2))

  const store = new WorkspaceStore(workspaceId, path.join(dir, 'settings.json'), file)
  store.load()

  const settings = new GlobalSettingsStore(path.join(dir, 'global-settings.json'))
  settings.load()
  const secrets = new SecretsStore(path.join(dir, 'secrets.json'))
  const auth = new AuthService(secrets, () => settings.control.auth)
  const control: ControlEndpoint = { host: 'local', port: 3999, bindHost: '127.0.0.1', url: 'http://127.0.0.1:3999', protocol: 'http' }
  const tls = new TlsStore(path.join(dir, 'tls'))
  const logFiles = new LogFiles(path.join(dir, 'logs'), () => store.logs)
  const nannyDir = path.join(dir, 'state')
  const notifications = new NotificationService(secrets, () => store.notifications)
  const history = new HistoryStore(path.join(dir, 'history.json'))
  const usage = new UsageRecorder(path.join(nannyDir, 'usage'))
  const ddns = new DdnsService({
    getConfig: () => store.ddns,
    getCredentials: (accountId, provider) => secrets.getDdnsCredentials(accountId, provider)?.values ?? null,
    notifications,
    statePath: path.join(dir, 'ddns.json'),
  })

  const hub = new EventHub()
  let stateChanges = 0
  const supervisor = new Supervisor(store, hub, {
    workspaceId,
    configPath: file,
    control,
    history,
    usage,
    logFiles,
    notifications,
    onStateChange: () => {
      stateChanges += 1
    },
    nannyDir,
    serverEnv: serverId => secrets.serverEnv(serverId),
    // Wired as `PanelService` wires it, so the removal branch's reclaim is exercised.
    forgetServerSecrets: serverId => secrets.forgetServerEnv(serverId),
  })

  onCleanup(() => history.dispose())
  onCleanup(() => logFiles.dispose())
  onCleanup(() => supervisor.dispose())

  return {
    supervisor,
    store,
    hub,
    settings,
    auth,
    control,
    tls,
    notifications,
    ddns,
    dir,
    nannyDir,
    logDir: logFiles.directory,
    logFiles,
    history,
    usage,
    secrets,
    stateChanges: () => stateChanges,
  }
}

export function httpServerConfig(port: number, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 'web',
    command: process.execPath,
    args: ['-e', 'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")'],
    env: { PORT: '{port}' },
    port,
    health: { intervalMs: 500, timeoutMs: 500, unhealthyThreshold: 2, forceRestartAfterMs: 0, startTimeoutMs: 8000 },
    restart: { maxRetries: 3, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
    ...overrides,
  }
}

/** `spawnNanny()` re-runs this process's entry point (the vitest worker); point it at the real CLI instead. */
export function armRealNannySpawn(): () => void {
  const argv = process.argv
  const execArgv = process.execArgv
  process.argv = [...argv]
  process.argv[1] = fileURLToPath(new URL('../../src/cli.ts', import.meta.url))
  process.execArgv = ['--import=tsx']
  return () => {
    process.argv = argv
    process.execArgv = execArgv
  }
}

export function view(supervisor: Supervisor, id: string): ServerView {
  const found = supervisor.views().find(entry => entry.id === id)
  if (!found)
    throw new Error(`no view for ${id}`)
  return found
}

export async function waitForStatus(supervisor: Supervisor, id: string, status: ServerView['status']): Promise<void> {
  try {
    await waitFor(() => view(supervisor, id).status === status)
  }
  catch (error) {
    const logs = supervisor.logLines(id).map(line => `[${line.stream}] ${line.text}`).join('\n')
    throw new Error(`${error instanceof Error ? error.message : error}\nview: ${JSON.stringify(view(supervisor, id))}\nlogs:\n${logs}`)
  }
}

export async function portAccepts(port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = net.connect({ host: '127.0.0.1', port })
    socket.setTimeout(500)
    socket.once('connect', () => {
      socket.destroy()
      resolve(true)
    })
    socket.once('timeout', () => {
      socket.destroy()
      resolve(false)
    })
    socket.once('error', () => {
      socket.destroy()
      resolve(false)
    })
  })
}

export function isAlive(pid: number): boolean {
  // In containers, PID 1 may leave exited grandchildren unreaped.
  if (process.platform === 'linux') {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      if (parseProcBirth(stat, 0)?.zombie)
        return false
    }
    catch {
      // Fall back to signal 0 when procfs is unavailable.
    }
  }
  return isProcessAlive(pid)
}
