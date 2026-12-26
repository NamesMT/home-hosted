import type { ApiTokenScope } from '#src/shared/api-scopes'
import type { ProxyRoute } from '#src/shared/contracts'
import type { CredentialGrant } from '#src/shared/credential-grant'
import { Buffer } from 'node:buffer'
import { createHmac, randomBytes } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { writeFileAtomic } from '#src/helpers/atomic'
import { ensureStateDir } from '#src/helpers/paths'
import { secretEqual } from '#src/helpers/secret-compare'
import { withTemporaryScopes } from '#src/shared/api-scopes'
import { grantAllowsServer } from '#src/shared/credential-grant'
import { isRecord } from '#src/shared/shape'

/**
 * Sign-in in front of proxied apps. The engine asks `/_gate/check` about each request of a guarded route and
 * serves the app only on a 2xx; the visitor signs in with a panel account on the app's own hostname.
 *
 * The cookie is signed rather than looked up, so a panel restart signs nobody out. It names the hostname, so
 * one app's cookie opens no other, and the account's `updatedAt`, so any change to the account ends it.
 */

/** On an app's own hostname, so distinctive: it hides the app's own path of that name. */
export const GATE_SIGN_IN_PATH = '/.home-hosted/sign-in'
export const GATE_SIGN_OUT_PATH = '/.home-hosted/sign-out'
export const GATE_COOKIE = 'hh_gate'
const GATE_SESSION_MS = 7 * 24 * 60 * 60_000

/** What the engine tells the panel about the visitor. It sets all of them, so a visitor's own never arrive. */
export const GATE_HEADERS = {
  engine: 'x-hh-gate',
  route: 'x-hh-route',
  client: 'x-hh-client',
  host: 'x-hh-host',
  scheme: 'x-hh-scheme',
} as const

export interface GateSecrets {
  /** What the engine shows, so nobody else can speak for a visitor. */
  engine: string
  /** Signs the cookies. */
  cookie: string
}

/** The stored pair, made on first use. Deleting the file signs everyone out of every app. */
export function gateSecrets(file: string): GateSecrets {
  try {
    const stored: unknown = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (isRecord(stored) && typeof stored.engine === 'string' && stored.engine.length >= 32 && typeof stored.cookie === 'string' && stored.cookie.length >= 32)
      return { engine: stored.engine, cookie: stored.cookie }
  }
  catch {
    // Absent or unreadable: a fresh pair is the answer either way.
  }
  const secrets = { engine: randomBytes(32).toString('base64url'), cookie: randomBytes(32).toString('base64url') }
  ensureStateDir(path.dirname(file), 0o700)
  writeFileAtomic(file, `${JSON.stringify(secrets, null, 2)}\n`, { mode: 0o600 })
  return secrets
}

export interface GateAccount extends CredentialGrant {
  id: string
  enabled: boolean
  updatedAt: number
  scopes: ApiTokenScope[]
  temporary?: { scopes: ApiTokenScope[], until: number }
}

/**
 * Whether an account may open what a route leads to: the `apps` scope, inside its workspace and server limits.
 * A limit names managed servers, so an account that has one opens no `external` address.
 */
export function mayOpenApp(account: GateAccount, route: Pick<ProxyRoute, 'target' | 'workspace' | 'server'>): boolean {
  const { scopes } = withTemporaryScopes(account)
  if (!account.enabled || !(scopes.includes('apps') || scopes.includes('admin')))
    return false
  return route.target === 'server'
    ? grantAllowsServer(account, route.workspace, route.server)
    : account.workspaces === undefined && account.servers === undefined
}

const signature = (key: string, body: string): string => createHmac('sha256', key).update(body).digest('base64url')

export function gateCookie(key: string, account: Pick<GateAccount, 'id' | 'updatedAt'>, host: string, now = Date.now()): { value: string, maxAgeMs: number } {
  const body = Buffer.from(JSON.stringify({ a: account.id, u: account.updatedAt, h: host, e: now + GATE_SESSION_MS })).toString('base64url')
  return { value: `${body}.${signature(key, body)}`, maxAgeMs: GATE_SESSION_MS }
}

/** The account this cookie was given to on this hostname, while it still stands as it did then. */
export function gateAccount<T extends GateAccount>(key: string, cookie: string | undefined, host: string, accountOf: (id: string) => T | null, now = Date.now()): T | null {
  const [body, mac, ...rest] = (cookie ?? '').split('.')
  if (body === undefined || mac === undefined || rest.length > 0 || !secretEqual(mac, signature(key, body)))
    return null
  const { a, u, h, e } = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>
  if (typeof a !== 'string' || typeof e !== 'number' || e <= now || h !== host)
    return null
  const account = accountOf(a)
  return account !== null && account.enabled && account.updatedAt === u ? account : null
}
