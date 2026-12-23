import type { ChildProcess } from 'node:child_process'
import type { NannySpec } from '#src/shared/contracts'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { DetailedError } from '@namesmt/utils'
import { logger } from '#src/helpers/logger'
import { dataRoot, projectDir } from '#src/helpers/paths'
import { nannyLaunch } from '#src/helpers/runtime'
import { inspectNanny, nannyEntryPoint, nannySpecPath, nannyStatePath, readNannyState, usesNannyProof, writeNannySpec } from '#src/providers/nanny'
import { isProcessAlive, terminatePids } from '#src/providers/port'
import { processCarriesServerId } from '#src/providers/proc'

/** The engine is not a server entry, but it borrows the nanny's shape. */
export const PROXY_ID = 'proxy'
export const READY_TIMEOUT_MS = 20_000
const READY_POLL_MS = 250

/** The nanny's state file. */
export function engineStatePath(stateDir: string): string {
  return nannyStatePath(stateDir, PROXY_ID)
}

/** The running engine and the nanny that holds it: launch, liveness, and ending it. Which configuration it serves is not known here. */
export class EngineProcess {
  private nanny: ChildProcess | null = null
  private nannyError: string | null = null
  private verified: { key: string, at: number } | null = null

  constructor(private readonly options: {
    stateDir: string
    /** JSONL directory the nanny writes into. */
    logDir: string
    /** How long a stop waits for SIGTERM before escalating. */
    stopGraceMs?: number
  }) {}

  private get statePath(): string {
    return engineStatePath(this.options.stateDir)
  }

  /** Why the last launch never got a nanny, or `null`. */
  get launchError(): string | null {
    return this.nannyError
  }

  state(): ReturnType<typeof readNannyState> {
    const state = readNannyState(this.statePath)
    return state !== null && state.serverId === PROXY_ID ? state : null
  }

  /** Any live process from the binary; unlike `live()` it ignores the heartbeat, so an orphaned child counts. */
  isRunning(): boolean {
    const state = this.state()
    if (state === null)
      return false
    return [state.nannyPid, state.childPid].some(pid => pid !== null && pid > 0 && isProcessAlive(pid))
  }

  async live(): Promise<boolean> {
    const state = this.state()
    if (state === null)
      return false
    const status = await inspectNanny(state, PROXY_ID, { statePath: this.statePath })
    if (state.proof)
      this.verified = status === 'live' ? { key: state.proof.key, at: Date.now() } : null
    if (status === 'unknown' || status === 'orphan')
      throw new DetailedError('Cannot verify the existing proxy engine. Its record was kept.', { statusCode: 409, code: 'ENGINE_BUSY' })
    return status === 'live'
  }

  /** When the nanny last proved it holds this key; 0 when it has not. */
  verifiedAt(key: string): number {
    return this.verified?.key === key ? this.verified.at : 0
  }

  /** Starts the engine under a new nanny. `onGone` runs once if that nanny ends while it is still the current one. */
  launch(run: Pick<NannySpec, 'command' | 'args' | 'cwd' | 'env'>, onGone: () => void): void {
    const specPath = nannySpecPath(this.options.stateDir, PROXY_ID)
    const statePath = this.statePath
    const env = { ...run.env, HHOSTED_SERVER_ID: PROXY_ID }
    const handoff = writeNannySpec(specPath, {
      serverId: PROXY_ID,
      command: run.command,
      args: run.args,
      cwd: run.cwd,
      env,
      logDir: this.options.logDir,
      logs: { persist: true, maxBytes: 2_000_000, keep: 3 },
      // Caddy shuts down gracefully on SIGTERM; the group is not ours to signal.
      stop: { signal: 'SIGTERM', killGroup: false, graceMs: 10_000, killPortHolders: false },
    })

    const launch = nannyLaunch(nannyEntryPoint(), PROXY_ID, specPath, statePath)
    const nanny = spawn(launch.command, launch.args, {
      cwd: run.cwd,
      env: { ...process.env, ...env, HHOSTED_HOME: dataRoot, HHOSTED_PROJECT: projectDir, ...handoff },
      stdio: ['ignore', 'ignore', 'ignore'],
      detached: true,
      windowsHide: true,
    })
    // A failure from an earlier attempt must not be read as this one's cause.
    this.nannyError = null
    this.nanny = nanny
    // A spawn that never happens emits 'error' and no 'exit'; an unhandled 'error' ends the panel.
    const nannyGone = (): void => {
      if (this.nanny !== nanny)
        return
      this.nanny = null
      onGone()
    }
    nanny.on('error', (error: Error) => {
      this.nannyError = `the proxy engine's nanny could not be started: ${error.message}`
      logger.error(`proxy:    ${this.nannyError}`)
      nannyGone()
    })
    nanny.on('exit', nannyGone)
  }

  async waitReady(request: () => Promise<{ status: number }>): Promise<boolean> {
    const deadline = Date.now() + READY_TIMEOUT_MS
    while (Date.now() < deadline) {
      // The nanny is gone, so nothing will answer: fail now.
      if (this.nanny === null)
        return false
      try {
        const result = await request()
        if (result.status < 400)
          return true
      }
      catch {
        // Not up yet, or not there at all.
      }
      await new Promise(resolve => setTimeout(resolve, READY_POLL_MS))
    }
    return false
  }

  /** Ends the recorded run, or refuses when it cannot be told apart from a stranger. */
  async terminate(state: NonNullable<ReturnType<typeof readNannyState>>): Promise<void> {
    const statePath = this.statePath
    // A state file is not proof: pids are recycled and `PROXY_ID` is constant. A live nanny vouches for
    // its `childPid`; an orphaned child is ours only when it carries the nanny's marker.
    const status = await inspectNanny(state, PROXY_ID, { statePath })
    const nanny = status === 'live'
    if (status === 'unknown' && usesNannyProof(state))
      throw new DetailedError('Cannot verify the proxy nanny. No signal was sent.', { statusCode: 409, code: 'ENGINE_BUSY' })
    const child = status !== 'gone' && state.childPid !== null && state.childPid > 0
      && await processCarriesServerId(state.childPid, PROXY_ID)
    if (status === 'orphan' && !child)
      throw new DetailedError('The proxy engine may still be running without its nanny. Its record was kept.', { statusCode: 409, code: 'ENGINE_BUSY' })
    const pids = [
      ...(nanny ? [state.nannyPid] : []),
      ...(nanny || child ? [state.childPid] : []),
    ].filter((pid): pid is number => pid !== null && pid > 0)

    // SIGTERM, the grace period, then SIGKILL for whatever is left: one left holding :80/:443 after the
    // records are gone could never be stopped.
    const { forced } = await terminatePids(pids, { graceMs: this.options.stopGraceMs ?? 10_000 })
    const survivors = forced.filter(isProcessAlive)
    // A process that outlived SIGKILL keeps its state file: the only record that can find it.
    if (survivors.length > 0)
      logger.warn(`proxy:    pid ${survivors.join(', ')} ignored SIGKILL — keeping ${path.basename(statePath)} so a later boot can still stop it`)
    else
      fs.rmSync(statePath, { force: true })
  }

  /** Lets go of a run that ended, so its nanny's exit is not taken for a crash. */
  forget(): void {
    this.nanny = null
    this.verified = null
  }

  /** The panel never owns the engine's lifetime, so a shutdown leaves it serving. */
  dispose(): void {
    if (this.nanny !== null)
      this.nanny.unref()
    this.nanny = null
  }

  logTail(): string {
    try {
      const file = path.join(this.options.logDir, `${PROXY_ID}.log`)
      const text = fs.readFileSync(file, 'utf8')
      const lines = text.trimEnd().split('\n').slice(-3)
      return lines.map((line) => {
        try {
          const parsed = JSON.parse(line) as { text?: string }
          return parsed.text ?? line
        }
        catch {
          return line
        }
      }).join(' | ')
    }
    catch {
      return 'no engine output yet'
    }
  }
}
