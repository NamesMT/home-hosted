import type { ProxyAdminTransport } from '#src/providers/proxy'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { isPortFree } from '#src/providers/port'
import { lazy } from '#src/shared/lazy'

/** Where the engine's admin endpoint listens, and the record a new panel finds it by. */

/** How the panel reaches a running engine; kept beside the nanny's state so a new panel finds it. */
const adminRecordSchema = lazy(() => type({
  kind: '"unix" | "tcp"',
  path: 'string = ""',
  host: 'string = ""',
  port: 'number = 0',
  origin: 'string = ""',
}).onUndeclaredKey('reject'))

export function unixAdmin(stateDir: string): Extract<ProxyAdminTransport, { kind: 'unix' }> {
  return { kind: 'unix', path: path.join(stateDir, 'admin.sock') }
}

export async function chooseAdmin(stateDir: string): Promise<ProxyAdminTransport> {
  const unix = unixAdmin(stateDir)
  // Unix socket paths are capped (about 104 bytes on macOS).
  if (process.platform !== 'win32' && Buffer.byteLength(unix.path) <= 100) {
    // A socket file left by a killed engine would stop it binding a new one.
    fs.rmSync(unix.path, { force: true })
    return unix
  }
  // No unix sockets here, so loopback TCP plus the engine's own origin check.
  for (let attempt = 0; attempt < 20; attempt++) {
    const port = 45_000 + Math.floor(Math.random() * 10_000)
    if (await isPortFree(port))
      return { kind: 'tcp', host: '127.0.0.1', port, origin: `http://127.0.0.1:${port}` }
  }
  throw new DetailedError('could not find a free loopback port for the engine admin endpoint', { statusCode: 500, code: 'PROXY_NO_ADMIN_PORT' })
}

export function readAdmin(adminPath: string): ProxyAdminTransport | null {
  try {
    const parsed = adminRecordSchema(JSON.parse(fs.readFileSync(adminPath, 'utf8')))
    if (parsed instanceof type.errors)
      return null
    if (parsed.kind === 'unix')
      return parsed.path.length > 0 ? { kind: 'unix', path: parsed.path } : null
    return parsed.port > 0 ? { kind: 'tcp', host: parsed.host, port: parsed.port, origin: parsed.origin } : null
  }
  catch {
    return null
  }
}
