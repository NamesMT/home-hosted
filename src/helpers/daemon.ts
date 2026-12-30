import type { Runtime } from '#src/helpers/runtime-record'
import type { ProcessBirth, ProcessLiveness } from '#src/providers/port'
import { Buffer } from 'node:buffer'
import { randomBytes } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import process from 'node:process'
import { writeFileAtomic } from '#src/helpers/atomic'
import { hhDir, runtimePath } from '#src/helpers/paths'
import { acquireStateLock } from '#src/helpers/restore-lock'
import { isRuntimeRecord } from '#src/helpers/runtime-record'
import { processBirth, processLiveness } from '#src/providers/port'
import { CLIENT_HEADER, clientLabelFromEnv } from '#src/shared/client-label'

export type { Runtime } from '#src/helpers/runtime-record'

export function readRuntime(): Runtime | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(runtimePath, 'utf8'))
    return isRuntimeRecord(parsed) ? parsed : null
  }
  catch {
    return null
  }
}

/** A listener can move without changing which panel owns this home. */
export function sameRuntime(a: Runtime, b: Runtime): boolean {
  return a.pid === b.pid && a.startedAt === b.startedAt && a.token === b.token
}

/** No lock on reads. Serialize only the ownership check and the synchronous file change. */
function changeRuntime(expected: Runtime | null, change: (current: Runtime | null) => boolean): boolean {
  const lock = acquireStateLock(hhDir, 'run.lock', 'update run.json')
  if ('heldBy' in lock)
    return false
  try {
    const current = readRuntime()
    if (current !== null && (expected === null || !sameRuntime(expected, current)))
      return false
    return change(current)
  }
  finally {
    lock.release()
  }
}

export function writeRuntime(runtime: Runtime, expected: Runtime | null = null): void {
  const written = changeRuntime(expected, () => {
    writeFileAtomic(runtimePath, `${JSON.stringify(runtime, null, 2)}\n`, { mode: 0o600 })
    return true
  })
  if (!written)
    throw new Error('another panel has claimed or is updating run.json')
}

/** A graceful panel may have removed its own record already. Never mark its replacement stopped. */
export function clearRuntime(expected: Runtime, onCleared?: () => void): boolean {
  return changeRuntime(expected, (current) => {
    if (current !== null)
      fs.rmSync(runtimePath, { force: true })
    else if (fs.existsSync(runtimePath))
      return false
    onCleared?.()
    return true
  })
}

export function newToken(): string {
  return randomBytes(32).toString('base64url')
}

/** One definition with `providers/port.ts`, so the two agree on `EPERM`. */
export { isProcessAlive } from '#src/providers/port'

/**
 * Capture the OS birth reading before the HTTP stop. Before signalling, require the
 * same reading even if a newly reused PID falls inside the startup clock tolerance.
 */
export async function inspectRuntime(runtime: Runtime, expectedBirth?: number, readBirth = processBirth): Promise<{ liveness: ProcessLiveness, birthMs?: number }> {
  let birthMs: number | undefined
  const liveness = await processLiveness(runtime.pid, runtime.startedAt, {
    readBirth: async (pid): Promise<ProcessBirth | null> => {
      const birth = await readBirth(pid)
      birthMs = birth?.startMs
      return birth
    },
  })
  if (liveness === 'live' && expectedBirth !== undefined && birthMs !== expectedBirth)
    return { liveness: 'recycled', birthMs }
  return { liveness, birthMs }
}

/** What became of the daemon this record describes; see `processLiveness` in `providers/port.ts`. */
export async function runtimeLiveness(runtime: Runtime): Promise<ProcessLiveness> {
  return await processLiveness(runtime.pid, runtime.startedAt)
}

/**
 * Is the daemon this record describes still the one running? A pid alone cannot say — pids are
 * reused and a zombie answers signal 0 — and every caller must use this one predicate.
 */
export async function runtimeIsAlive(runtime: Runtime): Promise<boolean> {
  return isLiveLiveness(await runtimeLiveness(runtime))
}

/**
 * `'unknown'` (no readable start time) counts as alive, so a running panel's record is not cleared;
 * `'recycled'` does not.
 */
export function isLiveLiveness(liveness: ProcessLiveness): boolean {
  return liveness === 'live' || liveness === 'unknown'
}

/**
 * Is there positively no process behind the pid? The only condition under which deleting `run.json`
 * is safe, narrower than `!runtimeIsAlive`: Linux derives birth time from the wall clock, so a forward
 * clock step (a laptop or WSL waking) can make a live panel look recycled.
 */
export async function runtimeIsGone(runtime: Runtime): Promise<boolean> {
  return await runtimeLiveness(runtime) === 'gone'
}

export interface RuntimeProbe {
  /** The panel answered on its own port — stronger than "the pid exists". */
  reachable: boolean
  degraded: boolean
  health?: 'ok' | 'degraded'
  authRequired?: boolean
  defaultWorkspaceId?: string
  /** `null` when the panel answered without a count (an older panel, or the token was not accepted). */
  servers: { total: number, running: number } | null
}

/** A degraded panel is still answering: a 503 must not read as "not running". */
export async function probeRuntime(runtime: Runtime, timeoutMs = 2500): Promise<RuntimeProbe> {
  // The token is what makes `/healthz` include the per-server counts.
  const answer = await localCall(runtime.probeUrl, '/healthz', 'GET', runtime.token, timeoutMs)
  const result: RuntimeProbe = { reachable: answer !== null, degraded: answer?.status === 503, servers: null }
  if (answer === null)
    return result
  try {
    const parsed = JSON.parse(answer.body) as { status?: unknown, authRequired?: unknown, defaultWorkspaceId?: unknown, servers?: { total?: unknown, running?: unknown } }
    const { total, running } = parsed.servers ?? {}
    if (typeof total === 'number' && typeof running === 'number')
      result.servers = { total, running }
    if ((answer.status === 200 && parsed.status === 'ok') || (answer.status === 503 && parsed.status === 'degraded'))
      result.health = parsed.status
    if (answer.status === 200 || answer.status === 503) {
      if (typeof parsed.authRequired === 'boolean')
        result.authRequired = parsed.authRequired
      // This id becomes a path component, including when an older listener answers.
      if (typeof parsed.defaultWorkspaceId === 'string' && /^[a-z0-9][a-z0-9_-]*$/.test(parsed.defaultWorkspaceId))
        result.defaultWorkspaceId = parsed.defaultWorkspaceId
    }
  }
  catch { /* An invalid body still tells us the listener answered. */ }
  return result
}

export type ConfiguredListener
  = | { kind: 'panel', url: string }
    | { kind: 'other', port: number }

/**
 * What is listening on this home's configured port when no `run.json` says a panel should be, or
 * `null`. Without it, a deleted `run.json` reads as "not running" over a live panel.
 *
 * A listener is only this home's panel when `/healthz` says so (`homeFingerprint`); anything else is
 * `other`. It probes and never signals: without a record there is no pid this process can prove it owns.
 */
export async function configuredPanelAddress(timeoutMs = 2500): Promise<ConfiguredListener | null> {
  const { readStateFile } = await import('#src/helpers/config-text')
  const { globalSettingsPath, homeFingerprint } = await import('#src/helpers/paths')
  const { probePort } = await import('#src/providers/port')
  const { globalSettingsSchema } = await import('#src/config/schema')

  let port: number
  try {
    const parsed = globalSettingsSchema.assert(JSON.parse(readStateFile(globalSettingsPath)) as unknown)
    port = parsed.control.port
  }
  catch {
    return null
  }

  if (!await probePort('127.0.0.1', port))
    return null
  // https only when plain http got no answer at all: the panel may serve TLS on its own port.
  for (const protocol of ['http', 'https']) {
    const base = `${protocol}://127.0.0.1:${port}`
    const answer = await localCall(base, '/healthz', 'GET', undefined, timeoutMs)
    if (answer === null)
      continue
    return answeredHome(answer.body) === homeFingerprint() ? { kind: 'panel', url: base } : { kind: 'other', port }
  }
  return { kind: 'other', port }
}

/**
 * Whether the listener at `base` is this home's panel, asked without any credential: a record can
 * outlive its panel, and whatever took the port must not be handed a secret.
 */
export async function answersForThisHome(base: string, timeoutMs = 2500): Promise<boolean> {
  const { homeFingerprint } = await import('#src/helpers/paths')
  const answer = await localCall(base, '/healthz', 'GET', undefined, timeoutMs)
  return answer !== null && answeredHome(answer.body) === homeFingerprint()
}

function answeredHome(body: string): string | null {
  try {
    const home = (JSON.parse(body) as { home?: unknown }).home
    return typeof home === 'string' ? home : null
  }
  catch {
    return null
  }
}

/** Asks the daemon to stop through its endpoint: a bare signal is not graceful on Windows. */
export async function requestShutdown(runtime: Runtime, timeoutMs = 4000, options: { withPersistent?: boolean } = {}): Promise<boolean> {
  // The request helper sends no body, so `withPersistent` rides the query like `workspace`.
  const query = options.withPersistent === true ? '?withPersistent=true' : ''
  const answer = await localCall(runtime.probeUrl, `/_hh/shutdown${query}`, 'POST', runtime.token, timeoutMs, undefined, clientHeaders())
  return answer !== null && answer.status >= 200 && answer.status < 300
}

/** Which agent runs this CLI, for the panel's audit log. */
function clientHeaders(): Record<string, string> {
  const client = clientLabelFromEnv(process.env)
  return client === undefined ? {} : { [CLIENT_HEADER]: client }
}

export interface ControlAnswer {
  status: number
  body: unknown
}

export interface ControlTextAnswer {
  status: number
  body: unknown
  text: string
}

/** The methods a `/_hh` call uses; `/_hh/api/*` takes every one the API does. */
export type ControlMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

/**
 * Drives a supervised server from this machine, authorised by run.json's token: only the owner of
 * that 0600 file, over loopback. The wait is generous because a start may run a 120 s bootstrap.
 */
export async function requestControl(runtime: Runtime, path: string, timeoutMs = 150000, method: ControlMethod = 'POST', payload?: unknown, headers: Record<string, string> = {}): Promise<ControlAnswer | null> {
  const answer = await requestControlText(runtime, path, timeoutMs, method, payload, headers)
  return answer === null ? null : { status: answer.status, body: answer.body }
}

/** Same as `requestControl`, preserving raw response text for non-JSON routes (`/api/metrics`, log downloads). */
export async function requestControlText(runtime: Runtime, path: string, timeoutMs = 150000, method: ControlMethod = 'GET', payload?: unknown, headers: Record<string, string> = {}): Promise<ControlTextAnswer | null> {
  const answer = await localCall(runtime.probeUrl, path, method, runtime.token, timeoutMs, payload === undefined ? undefined : JSON.stringify(payload), { ...clientHeaders(), ...headers })
  if (answer === null)
    return null

  let body: unknown = null
  try {
    body = JSON.parse(answer.body)
  }
  catch {
  }
  return { status: answer.status, body, text: answer.body }
}

// A global agent can inherit HTTP_PROXY / HTTPS_PROXY. Local credentials must always
// travel directly to the panel. Keep one idle socket per origin for log followers and MCP.
const agentOptions = { keepAlive: true, maxFreeSockets: 1, timeout: 5000 }
let localHttp: http.Agent | undefined
let localHttps: https.Agent | undefined

/**
 * Talks to the panel over loopback with http/https directly: Node's `fetch` cannot accept the
 * self-signed certificate an uploaded TLS pair usually is.
 */
function localCall(base: string, path: string, method: ControlMethod, token: string | undefined, timeoutMs: number, payload?: string, extra: Record<string, string> = {}): Promise<{ status: number, body: string } | null> {
  return new Promise((resolve) => {
    const url = new URL(`${base}${path}`)
    const secure = url.protocol === 'https:'
    const agent = secure
      ? localHttps ??= new https.Agent(agentOptions)
      : localHttp ??= new http.Agent(agentOptions)
    const request = (secure ? https : http).request({
      agent,
      hostname: url.hostname,
      port: url.port,
      path: `${url.pathname}${url.search}`,
      method,
      // Only ever pointed at our own listener on this machine.
      ...(secure ? { rejectUnauthorized: false } : {}),
      headers: {
        ...extra,
        ...(token === undefined ? {} : { 'x-home-hosted-token': token }),
        ...(payload === undefined ? {} : { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) }),
      },
      timeout: timeoutMs,
    }, (response) => {
      let body = ''
      response.setEncoding('utf8')
      response.on('data', (chunk: string) => {
        body += chunk
      })
      response.once('end', () => resolve({ status: response.statusCode ?? 0, body }))
      // The request `timeout` stops covering the call once headers arrive; a socket dying mid-body would
      // otherwise leave this promise unsettled.
      response.once('aborted', () => resolve(null))
      response.once('error', () => resolve(null))
    })

    request.once('error', () => resolve(null))
    request.once('timeout', () => {
      request.destroy()
      resolve(null)
    })
    request.end(payload)
  })
}
