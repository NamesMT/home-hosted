import type { ServerConfig } from '#src/shared/contracts'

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

/**
 * Whether a running process predates a config change that needs a restart (`startedFrom` is `null`
 * when nothing runs). Compared key by key, not `JSON.stringify`, so key order never reads as a change.
 */
export function needsRestart(current: ServerConfig, startedFrom: RestartRelevant | null | undefined): boolean {
  // `undefined` too: a hand-built `Entry` has no such field.
  if (startedFrom === null || startedFrom === undefined)
    return false
  const now = restartRelevant(current)
  if (now.command !== startedFrom.command || now.cwd !== startedFrom.cwd || now.envFile !== startedFrom.envFile)
    return true
  if (now.secretEnv.length !== startedFrom.secretEnv.length || now.secretEnv.some((name, index) => name !== startedFrom.secretEnv[index]))
    return true
  if (now.port !== startedFrom.port || now.bind !== startedFrom.bind || now.persistent !== startedFrom.persistent)
    return true
  if (now.args.length !== startedFrom.args.length || now.args.some((arg, index) => arg !== startedFrom.args[index]))
    return true
  if (now.stop.signal !== startedFrom.stop.signal || now.stop.killGroup !== startedFrom.stop.killGroup || now.stop.graceMs !== startedFrom.stop.graceMs)
    return true
  return !sameMap(now.env, startedFrom.env) || !sameMap(now.dataEnvs, startedFrom.dataEnvs)
}

function sameMap(left: Record<string, string>, right: Record<string, string>): boolean {
  const leftKeys = Object.keys(left)
  if (leftKeys.length !== Object.keys(right).length)
    return false
  return leftKeys.every(key => Object.hasOwn(right, key) && left[key] === right[key])
}
