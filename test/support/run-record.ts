import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'

/**
 * A `run.json` for a stub panel the CLI is expected to find, at `home`.
 *
 * The caller owns `home`; only the record is written here, because the version is part of what the
 * case is about (a record from an older panel, one written a moment ago).
 */
export function writeRunRecord(home: string, url: string, options: {
  version: string
  pid?: number
  startedAt?: number
}): void {
  const address = new URL(url)
  const file = path.join(home, '.hh', 'run.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({
    version: options.version,
    pid: options.pid ?? process.pid,
    url,
    probeUrl: url,
    protocol: 'http',
    port: Number(address.port),
    bindHost: '127.0.0.1',
    startedAt: options.startedAt ?? Date.now(),
    projectDir: home,
    dataRoot: home,
    configPath: path.join(home, '.hh', 'default', 'servers.config.json'),
    logFile: path.join(home, '.hh', '.logs', 'home-hosted.log'),
    token: 'local-token',
  }, null, 2)}\n`)
}
