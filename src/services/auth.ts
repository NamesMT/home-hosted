import type { AccountRecord, ApiTokenScope, SecretsStore } from '#src/config/secrets'
import type { AccountView, AuthConfig, SessionView } from '#src/shared/contracts'
import crypto from 'node:crypto'
import { invocation } from '#src/cli/io'
import { accountIdProblem, API_TOKEN_SCOPES } from '#src/config/secrets'
import { parseCookies } from '#src/helpers/cookies'

export const SESSION_COOKIE = 'hh_session'

const MAX_SESSIONS = 100
const MAX_LOCKOUT_MS = 15 * 60_000
/** Bounds on the per-IP bookkeeping, which an attacker can otherwise grow. */
const MAX_ATTEMPT_RECORDS = 10_000
const ATTEMPT_RECORD_TTL_MS = 60 * 60_000
/**
 * Failed logins the whole panel tolerates per window, whatever address they claim: with `trustProxy`
 * the per-address key is client-chosen `X-Forwarded-For`, so only this caps guessing.
 */
const GLOBAL_FAILURE_BUDGET = 100
const GLOBAL_FAILURE_WINDOW_MS = 10 * 60_000

export interface AuthLimits {
  maxAttemptRecords?: number
  globalFailureBudget?: number
  globalFailureWindowMs?: number
}

export interface SessionRecord {
  token: string
  /** Scopes come from this account, and revoking it ends the session. */
  accountId: string
  /**
   * The account's `updatedAt` when this session was issued, so a rotation by any process (the
   * `account secret` CLI writes the file directly) invalidates it.
   */
  passwordRevision: number | null
  /** Slides on every validated request: an **idle** timeout, deliberately with no absolute cap. */
  expiresAt: number
  /** The deadline the browser's cookie was last told about; the cookie only moves when re-sent. */
  cookieExpiresAt: number
  lastSeenAt: number
  ip: string | null
}

interface AttemptRecord {
  failures: number
  blockedUntil: number
  blocks: number
  /** For expiring idle records: with `trustProxy` the key is client-chosen. */
  lastAttemptAt: number
}

export type LoginOutcome
  = | { ok: true, status: 200, token: string, maxAgeMs: number }
    | { ok: false, status: 401 | 409 | 429, error: string, retryAfterMs?: number }

type AuthMethod = 'cookie' | 'token'

export interface AuthIdentity {
  authenticated: boolean
  method: AuthMethod | null
  session: SessionRecord | null
  /**
   * The account that answered, whichever credential carried it — resolved once here so the scope
   * middleware, `requestActor` and `GET /api/meta` cannot disagree.
   */
  account?: AccountRecord
}

const ANONYMOUS: AuthIdentity = { authenticated: false, method: null, session: null }

/**
 * `Authorization: Bearer <token>`; the scheme is case-insensitive per RFC 7235,
 * and the credential is taken whole so a stray space cannot silently shorten it.
 */
export function bearerToken(header: string | null | undefined): string | null {
  if (!header)
    return null
  const [scheme, ...rest] = header.trim().split(/\s+/)
  if (scheme?.toLowerCase() !== 'bearer')
    return null
  const token = rest.join('')
  return token.length > 0 ? token : null
}

/**
 * Authentication for the control panel: a session cookie or an account bearer credential, with the
 * same authority. Sessions live only in memory, so restarting `up` signs everyone out.
 */
export class AuthService {
  private readonly sessions = new Map<string, SessionRecord>()
  private readonly attempts = new Map<string, AttemptRecord>()
  private readonly listeners = new Set<() => void>()
  private readonly timer: NodeJS.Timeout
  private readonly limits: Required<AuthLimits>
  private globalFailures = { count: 0, windowStart: 0 }

  constructor(
    private readonly secrets: SecretsStore,
    private readonly getConfig: () => AuthConfig,
    limits: AuthLimits = {},
  ) {
    this.limits = {
      maxAttemptRecords: limits.maxAttemptRecords ?? MAX_ATTEMPT_RECORDS,
      globalFailureBudget: limits.globalFailureBudget ?? GLOBAL_FAILURE_BUDGET,
      globalFailureWindowMs: limits.globalFailureWindowMs ?? GLOBAL_FAILURE_WINDOW_MS,
    }
    this.timer = setInterval(() => this.cleanup(), 60_000)
    this.timer.unref()
  }

  get passwordSet(): boolean {
    return this.secrets.passwordSet
  }

  get passwordUpdatedAt(): number | null {
    return this.secrets.passwordUpdatedAt
  }

  /** Still the boot-time default: the login page says so, exposure stays blocked. */
  get usingDefaultPassword(): boolean {
    return this.secrets.usingDefaultPassword
  }

  /** Advisory length flag recorded at hashing time. */
  get passwordTooShort(): boolean {
    return this.secrets.passwordTooShort
  }

  isEnabled(): boolean {
    return this.getConfig().enabled
  }

  isArmed(): boolean {
    return this.getConfig().enabled && this.secrets.passwordSet
  }

  isRequired(): boolean {
    return this.isArmed()
  }

  /** Whether any account is enabled (the name is kept for older clients). */
  get apiTokenSet(): boolean {
    return this.secrets.anyAccountEnabled
  }

  /** The readable head of the stored token, never the token itself. */
  get apiTokenHint(): string | null {
    return this.secrets.apiTokenHint
  }

  /** Compared against every stored hash in constant time, so the work does not reveal which matched. */
  validateApiToken(token: string | null): boolean {
    if (token === null)
      return false
    return this.secrets.findApiToken(token) !== null
  }

  /**
   * Resolves whichever credential the request carried; the token is only consulted when no session
   * matched, so a stale cookie cannot mask it. `ip` contains failed bearer guesses.
   */
  authenticate(credentials: { cookieToken: string | null, bearerToken: string | null }, options: { slide?: boolean, ip?: string | null } = {}): AuthIdentity {
    const session = this.validate(credentials.cookieToken, options)
    if (session !== null) {
      // A session whose account was removed or disabled authenticates as anonymous.
      const owner = this.secrets.account(session.accountId)
      if (owner !== null && owner.enabled)
        return { authenticated: true, method: 'cookie', session, account: owner }
      this.sessions.delete(session.token)
      return ANONYMOUS
    }
    const account = credentials.bearerToken === null ? null : this.accountFromBearer(credentials.bearerToken, options.ip ?? null)
    if (account !== null) {
      // Best-effort: a write here must never make a valid request fail.
      try {
        this.secrets.markAccountUsed(account.id)
      }
      catch {
        // A read-only secrets file (a mounted config, a full disk) is not a reason to refuse.
      }
      return { authenticated: true, method: 'token', session: null, account }
    }
    return ANONYMOUS
  }

  /**
   * The account a `Bearer <id>:<secret>` header names, or `null`. Split on the first `:`; a value
   * without one is refused, not guessed.
   *
   * A miss costs a synchronous scrypt, so failures share `login`'s **per-address** lockout. Not the
   * panel-wide budget: that refuses even correct credentials, so junk headers from one stranger would
   * lock out every working script.
   */
  accountFromBearer(value: string, ip: string | null = null): AccountRecord | null {
    const separator = value.indexOf(':')
    if (separator <= 0 || separator === value.length - 1)
      return null
    const id = value.slice(0, separator)
    const secret = value.slice(separator + 1)
    if (accountIdProblem(id) !== null)
      return null

    // Locked out: refuse without hashing — the hashing is the cost being protected.
    const key = ip ?? 'unknown'
    const now = Date.now()
    const attempt = this.attempts.get(key)
    if (ip !== null && attempt !== undefined && attempt.blockedUntil > now)
      return null

    if (!this.secrets.verifyAccountSecret(id, secret)) {
      const failures = (attempt?.failures ?? 0) + 1
      const { maxLoginAttempts, lockoutMs } = this.getConfig()
      if (failures >= maxLoginAttempts) {
        const blocks = (attempt?.blocks ?? 0) + 1
        this.recordAttempt(key, {
          failures: 0,
          blockedUntil: Date.now() + Math.min(lockoutMs * 2 ** (blocks - 1), MAX_LOCKOUT_MS),
          blocks,
          lastAttemptAt: Date.now(),
        })
      }
      else {
        this.recordAttempt(key, { failures, blockedUntil: 0, blocks: attempt?.blocks ?? 0, lastAttemptAt: Date.now() })
      }
      return null
    }

    if (ip !== null && attempt !== undefined)
      this.attempts.delete(key)

    const account = this.secrets.account(id)
    return account !== null && account.enabled ? account : null
  }

  /** `credential` is which kind answered; the login route passes `session`, the route above derives it. */
  sessionView(authenticated: boolean, credential?: SessionView['credential']): SessionView {
    return {
      authenticated,
      authRequired: this.isRequired(),
      passwordSet: this.secrets.passwordSet,
      apiTokenSet: this.secrets.anyAccountEnabled,
      usingDefaultPassword: this.secrets.usingDefaultPassword,
      // The first-run password is never sent over the API, so that field is absent, not null.
      sessionTtlMs: this.getConfig().sessionTtlMs,
      ...(credential === undefined ? {} : { credential }),
    }
  }

  tokenFromCookie(cookieHeader: string | null | undefined): string | null {
    return parseCookies(cookieHeader)[SESSION_COOKIE] ?? null
  }

  /**
   * Sliding expiry. `slide: false` checks without counting as a visit — an open event stream
   * re-checks its caller and must not keep an idle session alive.
   */
  validate(token: string | null, options: { slide?: boolean } = {}): SessionRecord | null {
    if (!token)
      return null
    const session = this.sessions.get(token)
    if (!session)
      return null
    // Per account: one person's credential change must not sign another out.
    const owner = this.secrets.account(session.accountId)
    if (owner === null || session.passwordRevision !== owner.updatedAt) {
      this.sessions.delete(token)
      return null
    }

    const now = Date.now()
    if (session.expiresAt <= now) {
      this.sessions.delete(token)
      return null
    }

    if (options.slide !== false) {
      session.lastSeenAt = now
      session.expiresAt = now + this.getConfig().sessionTtlMs
    }
    return session
  }

  /**
   * Called whenever a credential may have stopped being valid, so a long-lived connection can
   * re-check its caller at once. Returns the unsubscribe.
   */
  onCredentialsChanged(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** One listener that throws must not keep the others from hearing it. */
  notifyCredentialsChanged(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener()
      }
      catch {}
    }
  }

  /** Quarter of the idle window, clamped to [30 s, 1 h], so a busy panel avoids a `Set-Cookie` per request. */
  private cookieRefreshThresholdMs(): number {
    const ttl = this.getConfig().sessionTtlMs
    return Math.max(30_000, Math.min(ttl / 4, 3_600_000))
  }

  /**
   * The `Max-Age` to re-send when the session has slid far enough past the cookie's deadline, else
   * null — without it the browser drops the cookie at its original `Max-Age` despite activity.
   */
  refreshCookie(session: SessionRecord): number | null {
    const now = Date.now()
    if (session.expiresAt - session.cookieExpiresAt < this.cookieRefreshThresholdMs())
      return null
    session.cookieExpiresAt = session.expiresAt
    return Math.max(0, session.expiresAt - now)
  }

  get cookieSecureMode(): AuthConfig['cookieSecure'] {
    return this.getConfig().cookieSecure
  }

  listAccounts(): AccountView[] {
    return this.secrets.listAccounts()
  }

  updateAccount(id: string, patch: { label?: string, scopes?: ApiTokenScope[], workspaces?: string[] | null, servers?: string[] | null, enabled?: boolean }): AccountView | null {
    const updated = this.secrets.updateAccount(id, patch)
    if (updated === null)
      return null
    // A disabled account must not keep working through a cookie it already holds.
    if (updated.enabled !== true) {
      for (const [token, session] of [...this.sessions]) {
        if (session.accountId === id)
          this.sessions.delete(token)
      }
    }
    this.notifyCredentialsChanged()
    return this.secrets.listAccounts().find(entry => entry.id === id) ?? null
  }

  verifyAccountSecret(id: string, secret: string): boolean {
    return this.secrets.verifyAccountSecret(id, secret)
  }

  /**
   * Signs an account in with its id **and** secret. An unknown id costs the same path as a wrong
   * secret, so neither answer nor timing reveals which accounts exist.
   */
  login(id: string, secret: string, ip: string | null): LoginOutcome {
    const config = this.getConfig()
    const key = ip ?? 'unknown'
    const now = Date.now()
    const attempt = this.attempts.get(key)

    if (attempt && attempt.blockedUntil > now) {
      const retryAfterMs = attempt.blockedUntil - now
      return {
        ok: false,
        status: 429,
        error: `too many failed attempts, retry in ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
      }
    }

    // Once the panel-wide budget is spent nobody is checked, a correct guess included, or it bounds nothing.
    if (now - this.globalFailures.windowStart >= this.limits.globalFailureWindowMs)
      this.globalFailures = { count: 0, windowStart: now }
    if (this.globalFailures.count >= this.limits.globalFailureBudget) {
      const retryAfterMs = this.globalFailures.windowStart + this.limits.globalFailureWindowMs - now
      return {
        ok: false,
        status: 429,
        error: `too many failed sign-ins on this panel, retry in ${Math.ceil(retryAfterMs / 1000)}s (or run \`${invocation()} account reset\` on the machine)`,
        retryAfterMs,
      }
    }

    if (!this.secrets.anyAccountEnabled) {
      return { ok: false, status: 409, error: 'no account can sign in yet' }
    }

    // `verifyAccountSecret` runs unconditionally: skipping the hash for an unknown id is a timing oracle.
    const account = this.secrets.account(id)
    const verified = this.secrets.verifyAccountSecret(id, secret)
    if (account === null || !verified) {
      this.globalFailures.count += 1
      const failures = (attempt?.failures ?? 0) + 1
      if (failures >= config.maxLoginAttempts) {
        const blocks = (attempt?.blocks ?? 0) + 1
        const blockedUntil = Date.now() + Math.min(config.lockoutMs * 2 ** (blocks - 1), MAX_LOCKOUT_MS)
        this.recordAttempt(key, { failures: 0, blockedUntil, blocks, lastAttemptAt: Date.now() })
      }
      else {
        this.recordAttempt(key, { failures, blockedUntil: 0, blocks: attempt?.blocks ?? 0, lastAttemptAt: Date.now() })
      }
      return { ok: false, status: 401, error: 'invalid account id or secret' }
    }

    this.attempts.delete(key)
    if (this.sessions.size >= MAX_SESSIONS) {
      const oldest = [...this.sessions.values()].sort((a, b) => a.lastSeenAt - b.lastSeenAt)[0]
      if (oldest)
        this.sessions.delete(oldest.token)
    }

    const token = crypto.randomBytes(32).toString('base64url')
    const expiresAt = now + config.sessionTtlMs
    this.sessions.set(token, {
      token,
      accountId: account.id,
      passwordRevision: account.updatedAt,
      expiresAt,
      // The login response sets this same deadline, so the browser is already in step.
      cookieExpiresAt: expiresAt,
      lastSeenAt: now,
      ip,
    })
    // A sign-in is a use; best-effort, as for a bearer request.
    try {
      this.secrets.markAccountUsed(account.id, now)
    }
    catch {
      // A read-only secrets file must not refuse a correct sign-in.
    }

    return { ok: true, status: 200, token, maxAgeMs: config.sessionTtlMs }
  }

  /**
   * Bounded on insert, since a client-chosen key could grow the map between sweeps. Re-inserting
   * keeps last-attempt order, so the first key is always the stalest.
   */
  private recordAttempt(key: string, record: AttemptRecord): void {
    this.attempts.delete(key)
    while (this.attempts.size >= this.limits.maxAttemptRecords) {
      const oldest = this.attempts.keys().next()
      if (oldest.done === true)
        break
      this.attempts.delete(oldest.value)
    }
    this.attempts.set(key, record)
  }

  attemptRecords(): number {
    return this.attempts.size
  }

  logout(token: string | null): void {
    if (token && this.sessions.delete(token))
      this.notifyCredentialsChanged()
  }

  logoutAll(): void {
    this.sessions.clear()
    this.notifyCredentialsChanged()
  }

  /**
   * Ends every other session of **that account**, keeping the one that made the change; other
   * accounts' sessions are untouched.
   */
  setAccountSecret(id: string, secret: string, options: { keepToken?: string | null } = {}): void {
    this.secrets.setAccountSecret(id, secret)
    const keep = options.keepToken ?? null
    for (const [token, session] of [...this.sessions]) {
      if (session.accountId === id && token !== keep)
        this.sessions.delete(token)
    }
    const session = keep === null ? undefined : this.sessions.get(keep)
    if (session !== undefined)
      session.passwordRevision = this.secrets.account(id)?.updatedAt ?? null
    this.notifyCredentialsChanged()
  }

  /** Revoking an account ends its sessions too: a valid cookie must not outlive the credential. */
  revokeAccount(id: string): boolean {
    if (!this.secrets.revokeAccount(id))
      return false
    for (const [token, session] of [...this.sessions]) {
      if (session.accountId === id)
        this.sessions.delete(token)
    }
    this.notifyCredentialsChanged()
    return true
  }

  private logoutOthers(keep: string | null): void {
    if (keep === null) {
      this.sessions.clear()
      return
    }
    for (const token of [...this.sessions.keys()]) {
      if (token !== keep)
        this.sessions.delete(token)
    }
  }

  /** Creates the boot-time `default` account only when nothing can sign in yet. */
  ensureDefaultAccount(secret: string): boolean {
    if (this.secrets.anyAccountEnabled)
      return false
    this.secrets.createAccount({ id: 'default', label: 'default', scopes: [...API_TOKEN_SCOPES], secret, enabled: true, isDefault: true, keepInitial: true })
    this.logoutAll()
    return true
  }

  dispose(): void {
    clearInterval(this.timer)
    this.sessions.clear()
    this.listeners.clear()
  }

  private cleanup(): void {
    const now = Date.now()
    for (const [token, session] of this.sessions) {
      if (session.expiresAt <= now)
        this.sessions.delete(token)
    }
    for (const [key, attempt] of this.attempts) {
      if (now - attempt.lastAttemptAt >= ATTEMPT_RECORD_TTL_MS)
        this.attempts.delete(key)
    }

    if (this.attempts.size > this.limits.maxAttemptRecords) {
      const oldest = [...this.attempts.entries()]
        .sort((a, b) => a[1].lastAttemptAt - b[1].lastAttemptAt)
        .slice(0, this.attempts.size - this.limits.maxAttemptRecords)
      for (const [key] of oldest) this.attempts.delete(key)
    }
  }
}
