import type { ProxyEngineInfo } from '#src/shared/contracts'

/**
 * How the panel reaches the engine's unauthenticated admin endpoint: a unix socket where there is one
 * (file permissions are the only control), else loopback TCP plus the engine's origin check (Windows).
 */
export type ProxyAdminTransport
  = | { kind: 'unix', path: string }
    | { kind: 'tcp', host: string, port: number, origin: string }

export interface ProxyEngineTarget {
  platform: NodeJS.Platform
  arch: string
  /** The release to install; empty asks for the build service's current one. */
  version: string
}

export interface ProxyEngineDownload {
  url: string
  /** The release asked for; empty for the current one. What arrived is read from the binary. */
  version: string
}

export interface ProxyEngineRun {
  configPath: string
  /** The directory the engine may write inside; nothing else is its. */
  engineDir: string
  admin: ProxyAdminTransport
}

/** One reverse-proxy engine. Thin: the route model is the panel's. */
export interface ProxyEngine {
  readonly info: ProxyEngineInfo
  binaryName: (platform: NodeJS.Platform) => string
  /** Where to fetch it; `null` when this platform is not supported. */
  download: (target: ProxyEngineTarget) => ProxyEngineDownload | null
  runArgs: (run: ProxyEngineRun) => string[]
  /** Environment keeping its data inside `engineDir` on this platform. */
  env: (run: ProxyEngineRun) => Record<string, string>
  parseVersion: (output: string) => string | null
}
