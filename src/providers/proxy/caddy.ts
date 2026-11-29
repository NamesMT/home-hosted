import type { ProxyEngine, ProxyEngineDownload, ProxyEngineRun, ProxyEngineTarget } from '#src/providers/proxy/types'

/**
 * Caddy, driven through its admin API: the panel generates the whole JSON config and applies it with
 * the atomic `POST /load`. The release is not pinned, so a security fix arrives by pressing Update;
 * the version that arrived is read from the binary.
 */

const BUILD_URL = 'https://caddyserver.com/api/download'

/**
 * The ACMEProxy DNS provider, so the engine asks the panel to write a DNS-01 record instead of holding
 * DNS credentials. Compiled into every install, so the binary does not depend on a setting.
 */
const PLUGINS = ['github.com/caddy-dns/acmeproxy']

/** `process.platform` matches Caddy's own GOOS names; only the arch needs mapping. */
function goArch(arch: string): string | null {
  switch (arch) {
    case 'x64': return 'amd64'
    case 'arm64': return 'arm64'
    case 'arm': return 'armv7'
    case 'ia32': return '386'
    default: return null
  }
}

export const caddyEngine: ProxyEngine = {
  info: {
    id: 'caddy',
    label: 'Caddy',
    docsUrl: 'https://caddyserver.com/docs/',
    releaseUrl: 'https://github.com/caddyserver/caddy/releases',
    acme: true,
    internalCa: true,
    dns01: true,
    tcp: false,
  },

  binaryName(platform: NodeJS.Platform): string {
    return platform === 'win32' ? 'hh-caddy.exe' : 'hh-caddy'
  },

  download(target: ProxyEngineTarget): ProxyEngineDownload | null {
    const arch = goArch(target.arch)
    if (arch === null)
      return null
    if (target.platform !== 'linux' && target.platform !== 'darwin' && target.platform !== 'win32')
      return null

    // No `version` unless asked: a named release is only a request the build service may not honour.
    const wanted = target.version.length > 0 ? `&version=${encodeURIComponent(target.version)}` : ''
    const plugins = PLUGINS.map(plugin => `&p=${encodeURIComponent(plugin)}`).join('')
    const url = `${BUILD_URL}?os=${target.platform}&arch=${arch}${wanted}${plugins}`
    return { url, version: target.version }
  },

  runArgs(run: ProxyEngineRun): string[] {
    // No `--adapter`: the `.json` extension already selects the native adapter.
    return ['run', '--config', run.configPath]
  },

  /**
   * A belt beside the config's own `storage.root`: the engine must never scatter certificates under a
   * home directory. `APPDATA` is Caddy's data directory on Windows.
   */
  env(run: ProxyEngineRun): Record<string, string> {
    return {
      XDG_DATA_HOME: `${run.engineDir}/data`,
      XDG_CONFIG_HOME: `${run.engineDir}/config`,
      APPDATA: `${run.engineDir}/appdata`,
      LOCALAPPDATA: `${run.engineDir}/localappdata`,
    }
  },

  /** `caddy version` prints `v2.11.4 h1:...`; the first token is the release. */
  parseVersion(output: string): string | null {
    const match = output.trim().match(/^v?(\d+\.\d+\.\d[\w.+-]*)/)
    return match?.[1] ?? null
  },
}
