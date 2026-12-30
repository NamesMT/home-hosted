import type { ServerConfig } from '#src/shared/contracts'
import { isDeepStrictEqual } from 'node:util'

/**
 * The config fields a running process reads at spawn, so a change to one marks the entry "Restart to
 * apply". Everything else (`health`, `restart`, `resources`, …) is read live by the panel and must not
 * mark it: a badge for a change already in effect is noise.
 */
export type RestartRelevant = Pick<
  ServerConfig,
  'command' | 'args' | 'cwd' | 'env' | 'envFile' | 'secretEnv' | 'port' | 'bind' | 'persistent' | 'stop' | 'dataEnvs'
>

export function restartRelevant(config: ServerConfig): RestartRelevant {
  // Defensive on the collections only: a hand-built config may lack them, and a view that throws is worse.
  return {
    command: config.command,
    args: [...(config.args ?? [])],
    cwd: config.cwd,
    env: { ...(config.env ?? {}) },
    envFile: config.envFile,
    secretEnv: [...(config.secretEnv ?? [])],
    port: config.port,
    bind: config.bind,
    persistent: config.persistent,
    stop: { ...config.stop },
    dataEnvs: { ...(config.dataEnvs ?? {}) },
  }
}

/** Only field names leave the supervisor. A missing snapshot means there is nothing to compare. */
export function pendingRestartFields(current: ServerConfig, startedFrom: RestartRelevant | null | undefined): string[] {
  if (!startedFrom)
    return []
  const now = restartRelevant(current)
  const fields = Object.keys(now) as (keyof RestartRelevant)[]
  return fields.filter(key => !isDeepStrictEqual(now[key], startedFrom[key]))
}
