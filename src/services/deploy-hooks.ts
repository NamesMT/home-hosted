import type { WorkspaceRuntime } from '#src/services/panel'
import { setTimeout as delay } from 'node:timers/promises'
import { logger } from '#src/helpers/logger'

const RETRY_MS = 1000

/**
 * Deploys asked for by a push. The Git host is answered at once: it gives up after seconds, and a deploy
 * takes minutes. A push that arrives during a deploy gets one more after it, since the running steps may
 * have fetched the code before it; any number of them need only that one.
 */
export class DeployHooks {
  private readonly again = new Map<string, boolean>()

  constructor(private readonly retryMs = RETRY_MS) {}

  /** `queued`: a deploy is running, and this one follows it. */
  ask(runtime: Pick<WorkspaceRuntime, 'id' | 'supervisor' | 'store'>, id: string): { queued: boolean } {
    const key = `${runtime.id}/${id}`
    if (this.again.has(key)) {
      this.again.set(key, true)
      return { queued: true }
    }
    const queued = runtime.supervisor.isDeploying(id)
    this.again.set(key, false)
    void this.run(runtime, id, key)
      .catch((error: unknown) => logger.error(`the deploy for ${key} failed`, error))
      .finally(() => this.again.delete(key))
    return { queued }
  }

  private async run({ supervisor, store }: Pick<WorkspaceRuntime, 'supervisor' | 'store'>, id: string, key: string): Promise<void> {
    do {
      // One started by hand is not this queue's: wait for it to end.
      while (supervisor.isDeploying(id))
        await delay(this.retryMs, undefined, { ref: false })
      // After the wait: a push during it is in what this deploy fetches.
      this.again.set(key, false)
      if (store.getServer(id) == null)
        return
      await supervisor.deploy(id, { actor: 'agent', via: 'hook' })
    } while (this.again.get(key) === true)
  }
}
