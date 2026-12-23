import type { ProxyAdminTransport } from '#src/providers/proxy'
import type { EngineBinary, EngineRecord } from '#src/services/proxy-engine-binary'
import type { ProxyConfig, ProxyEngineStatus, ProxyStatus } from '#src/shared/contracts'
import fs from 'node:fs'
import { HEARTBEAT_STALE_MS, readNannyState, usesNannyProof } from '#src/providers/nanny'
import { isProcessAlive } from '#src/providers/port'
import { engineStatePath, PROXY_ID } from '#src/services/proxy-engine-process'
import { readApplied } from '#src/services/proxy-ports'

/** What the state frame says about the engine, from facts read on their own clock and never per frame. */

/** How long the engine facts the state frame reads stay trusted; every lifecycle step drops them. */
const ENGINE_FACTS_TTL_MS = 5_000

/** What `proxyStatus()` and `engineStatus()` read from disk, held for `ENGINE_FACTS_TTL_MS`: the frame asks every second. */
interface EngineFacts {
  at: number
  installed: boolean
  binary: { isFile: boolean, size: number } | null
  record: EngineRecord | null
  applied: { httpPort: number | null, httpsPort: number | null } | null
  state: ReturnType<typeof readNannyState>
  nannyAlive: boolean
  /** The admin socket `adminPresent` answers for; another one is read afresh. */
  adminPath: string | null
  adminPresent: boolean
}

export class EngineFactsCache {
  private cached: EngineFacts | null = null

  constructor(private readonly options: {
    stateDir: string
    binary: EngineBinary
    installed: () => boolean
    /** The admin socket in use, or `null` when there is none (or it is loopback TCP). */
    adminSocket: () => string | null
  }) {}

  /** Read on their own clock, never per frame; `adminPath` re-reads when the admin socket moved. */
  read(adminPath: string | null = null): EngineFacts {
    const cached = this.cached
    if (cached !== null && Date.now() - cached.at < ENGINE_FACTS_TTL_MS && (adminPath === null || cached.adminPath === adminPath))
      return cached
    let binary: EngineFacts['binary'] = null
    try {
      const stats = fs.statSync(this.options.binary.path)
      binary = { isFile: stats.isFile(), size: stats.size }
    }
    catch {}
    const state = readNannyState(engineStatePath(this.options.stateDir))
    const socket = adminPath ?? this.options.adminSocket()
    this.cached = {
      at: Date.now(),
      installed: this.options.installed(),
      binary,
      record: binary === null ? null : this.options.binary.readRecord(),
      applied: readApplied(this.options.stateDir),
      state,
      nannyAlive: state !== null && state.nannyPid > 0 && isProcessAlive(state.nannyPid),
      adminPath: socket,
      adminPresent: socket !== null && fs.existsSync(socket),
    }
    return this.cached
  }

  /** Drops the engine facts, so the next frame reads what a lifecycle step just changed. */
  forget(): void {
    this.cached = null
  }
}

/** What the panel holds in memory about the engine it talks to. */
interface EngineState {
  /** Read lazily: a proxy without an engine never asks about its admin socket. */
  facts: (adminPath?: string) => EngineFacts
  certExpiryDays: () => number | null
  verifiedAt: (key: string) => number
  admin: ProxyAdminTransport | null
  lastError: string | null
}

/** The status of a proxy that is switched on. */
export function proxyStatus(config: ProxyConfig, engine: EngineState): ProxyStatus {
  const base: ProxyStatus = {
    state: 'off',
    pid: null,
    urls: [],
    certExpiryDays: null,
    since: null,
    lastError: null,
  }
  // The ports the engine bound, not the configured ones. No record falls back to config; a `null` port
  // advertises no URL, since the page links these.
  const facts = engine.facts()
  const applied = facts.applied
  // 127.0.0.1, not `localhost`: a resolver answering ::1 first makes a working engine look dead.
  const urls: string[] = []
  const httpPort = applied === null ? config.httpPort : applied.httpPort
  if (httpPort !== null)
    urls.push(`http://127.0.0.1:${httpPort}`)
  const httpsPort = applied === null ? config.httpsPort : applied.httpsPort
  if (httpsPort !== null)
    urls.push(`https://127.0.0.1:${httpsPort}`)
  // The engine's own CA is excluded: its leaves are always hours from expiry.
  const certExpiryDays = engine.certExpiryDays()
  if (!facts.installed)
    return { ...base, state: 'stopped', urls, certExpiryDays, lastError: 'the proxy engine is not installed' }

  const state = facts.state
  if (state === null || state.serverId !== PROXY_ID || state.nannyPid <= 0 || state.lastExit !== undefined || !facts.nannyAlive) {
    const lastExit = state?.lastExit
    const detail = lastExit === undefined
      ? null
      : `the engine exited with ${lastExit.signal === null ? `code ${lastExit.code}` : `signal ${lastExit.signal}`}`
    const lastError = engine.lastError ?? detail
    return { ...base, state: lastError === null ? 'stopped' : 'error', urls, certExpiryDays, lastError }
  }
  const verifiedAt = state.proof
    ? engine.verifiedAt(state.proof.key)
    : state.heartbeatAt
  if ((usesNannyProof(state) && !state.proof) || Date.now() - verifiedAt > HEARTBEAT_STALE_MS)
    return { ...base, state: 'error', urls, certExpiryDays, pid: state.childPid, since: state.startedAt, lastError: 'the engine stopped answering (its nanny is gone)' }

  const identity = { pid: state.childPid ?? state.nannyPid, since: state.startedAt, certExpiryDays }
  if (engine.admin === null)
    return { ...base, state: 'starting', urls, ...identity, lastError: engine.lastError }
  // A nanny that outlived its child leaves a state file behind for a moment; the
  // admin endpoint is the thing we would actually talk to.
  if (engine.admin.kind === 'unix' && !engine.facts(engine.admin.path).adminPresent)
    return { ...base, state: 'error', urls, ...identity, lastError: engine.lastError ?? 'the engine is not answering on its admin endpoint' }

  return { ...base, state: 'running', urls, ...identity, lastError: engine.lastError }
}

export function engineStatus(id: ProxyConfig['engine'], enginePath: string, facts: EngineFacts): ProxyEngineStatus {
  const base: ProxyEngineStatus = {
    id,
    installed: false,
    version: null,
    source: null,
    path: null,
    bytes: null,
    error: null,
  }
  const { binary, record } = facts
  if (binary === null)
    return base
  return {
    ...base,
    installed: binary.isFile,
    version: record?.version ?? null,
    source: record?.source ?? (binary.isFile ? 'custom' : null),
    path: enginePath,
    bytes: record?.bytes ?? binary.size,
  }
}
