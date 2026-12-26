import type { StartResult } from '#src/services/supervisor/entry'
import type { ProxyRoute, ServerView } from '#src/shared/contracts'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { logger } from '#src/helpers/logger'
import { errorMessage } from '#src/shared/error-message'
import { routeHostKey } from '#src/shared/proxy-form'
import { serverKey } from '#src/shared/server-key'

/**
 * Servers with `onDemand`: a visit through the reverse proxy starts one, and time without visits stops it.
 */

const CHECK_MS = 15_000
/** A server that does not come up is tried again this much later, however many visitors wait. */
const RETRY_MS = 30_000

/** The engine appends a line here for each visit the app served. Only its growth is read. */
export function visitsFile(dir: string, host: string): string {
  return path.join(dir, `${createHash('sha256').update(host).digest('hex').slice(0, 16)}.log`)
}

/** Whether a stopped server waits for a visit rather than for a person. */
export function waitsForVisit(config: Pick<ServerView['config'], 'enabled' | 'onDemand' | 'port'>): boolean {
  return config.enabled && config.onDemand != null && config.port !== null
}

interface VisitedWorkspace {
  id: string
  supervisor: {
    views: () => ServerView[]
    start: (id: string, origin: { actor: 'policy' }) => Promise<StartResult>
    stop: (id: string, origin: { actor: 'policy' }) => Promise<StartResult>
  }
}

export interface VisitsOptions {
  workspaces: () => readonly VisitedWorkspace[]
  /** The routes the engine serves now; empty while it does not run them as they are set. */
  routes: () => readonly ProxyRoute[]
  /** The engine still sends visitors of a running server here, as after a revert. */
  applyRoutes: () => void
  /** Requests in progress by upstream address; `null` when the engine does not say. */
  inProgress: () => Promise<Map<string, number> | null>
  dir: string
}

export class Visits {
  private readonly seen = new Map<string, { at: number, sizes: string }>()
  private readonly tried = new Map<string, number>()
  private checkedAt = 0
  private isChecking = false

  constructor(private readonly options: VisitsOptions) {}

  /** A visitor waits for it. Answers whether it is on its way; a start that just failed is left alone for a while. */
  wake(workspaceId: string, serverId: string, now = Date.now()): 'starting' | 'failed' | 'unknown' {
    const supervisor = this.options.workspaces().find(({ id }) => id === workspaceId)?.supervisor
    const view = supervisor?.views().find(({ id }) => id === serverId)
    if (supervisor === undefined || view === undefined || !waitsForVisit(view.config))
      return 'unknown'
    // The panel gave up on it: its owner has to look, not the next visitor.
    if (view.stoppedByPanel === true)
      return 'failed'
    const hasFailed = view.status === 'crashed' || view.status === 'conflict'
    const isUp = view.status === 'running'
    if ((view.status !== 'stopped' && !hasFailed && !isUp) || view.deploy?.running === true)
      return 'starting'
    const key = serverKey(workspaceId, serverId)
    const last = this.tried.get(key)
    if (last !== undefined && now - last < RETRY_MS)
      return hasFailed ? 'failed' : 'starting'
    this.tried.set(key, now)
    if (isUp) {
      this.options.applyRoutes()
      return 'starting'
    }
    void supervisor.start(serverId, { actor: 'policy' }).then((result) => {
      if (!result.ok)
        logger.warn(`${key} did not start for a visit: ${result.error ?? 'unknown'}`)
    }, (error: unknown) => logger.warn(`${key} did not start for a visit: ${errorMessage(error)}`))
    return 'starting'
  }

  /** Stops what nobody visited for its `idleMinutes`. Never rejects. */
  async tick(now = Date.now()): Promise<void> {
    if (this.isChecking || Math.abs(now - this.checkedAt) < CHECK_MS)
      return
    this.checkedAt = now
    this.isChecking = true
    try {
      await this.stopIdle(now)
    }
    catch (error) {
      logger.warn(`could not look for idle servers: ${errorMessage(error)}`)
    }
    finally {
      this.isChecking = false
    }
  }

  private async stopIdle(now: number): Promise<void> {
    if (!this.options.workspaces().some(({ supervisor }) => supervisor.views().some(view => view.config.onDemand != null && view.status === 'running')))
      return
    const routes = this.options.routes().filter(route => route.enabled && route.target === 'server')
    const due = this.options.workspaces().flatMap(({ id: workspaceId, supervisor }) => {
      const views = supervisor.views()
      const needed = new Set(views.filter(view => view.status !== 'stopped' && view.status !== 'crashed').flatMap(view => view.config.dependsOn))
      return views.flatMap((view) => {
        const key = serverKey(workspaceId, view.id)
        const hosts = routes.filter(route => route.workspace === workspaceId && route.server === view.id).map(route => routeHostKey(route.host))
        const { onDemand } = view.config
        // With no route served, no visit could start it again; what another running server needs is in use.
        if (onDemand == null || view.status !== 'running' || view.deploy?.running === true || hosts.length === 0 || needed.has(view.id)) {
          this.seen.delete(key)
          return []
        }
        const sizes = hosts.map(host => this.sizeOf(host)).join()
        const before = this.seen.get(key)
        // The first look counts as a visit: a panel that just started does not know when the last one was.
        const at = before === undefined || before.sizes !== sizes ? now : before.at
        this.seen.set(key, { at, sizes })
        const isIdle = onDemand.idleMinutes > 0 && now - at >= onDemand.idleMinutes * 60_000
        return isIdle ? [{ key, id: view.id, supervisor, port: String(view.config.port) }] : []
      })
    })
    if (due.length === 0)
      return
    const inProgress = await this.options.inProgress()
    for (const { key, id, supervisor, port } of due) {
      // A socket or a long download is one visit, written only when it ends.
      if (inProgress === null || [...inProgress].some(([dial, count]) => count > 0 && dial.split(':').at(-1) === port)) {
        this.seen.set(key, { at: now, sizes: this.seen.get(key)?.sizes ?? '' })
        continue
      }
      this.seen.delete(key)
      const stopped = await supervisor.stop(id, { actor: 'policy' })
      logger.info(`${key} stopped: nobody visited it for a while${stopped.ok ? '' : `, but ${stopped.error ?? 'it did not end'}`}`)
    }
  }

  private sizeOf(host: string): number {
    try {
      const { size, mtimeMs } = fs.statSync(visitsFile(this.options.dir, host))
      return size + mtimeMs
    }
    catch {
      return -1
    }
  }
}
