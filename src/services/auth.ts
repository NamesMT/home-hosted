import type { AccountRecord, ApiTokenScope, SecretsStore, TemporaryAccess } from '#src/config/secrets'
import type { AccountView, AuthConfig, SessionView } from '#src/shared/contracts'
import crypto from 'node:crypto'
import { isIP } from 'node:net'
import { invocation } from '#src/cli/io'
import { accountIdProblem, API_TOKEN_SCOPES } from '#src/config/secrets'
import { parseCookies } from '#src/helpers/cookies'
import { logger } from '#src/helpers/logger'
import { newRecoveryCodes, newTotpSecret, recoveryHash, totpStep } from '#src/helpers/totp'
import { opensAppsOnly, withTemporaryScopes } from '#src/shared/api-scopes'
import { errorMessage } from '#src/shared/error-message'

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

/** Wrong codes one account takes before its second step pauses, whatever address they came from: only who knows the secret gets here. */
const MAX_CODE_FAILURES = 5
const CODE_LOCK_MS = 60_000
const MAX_CODE_LOCK_MS = 60 * 60_000
/** How long a started set-up waits for its first code. */
const SETUP_TTL_MS = 10 * 60_000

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

interface SignInRefusal { ok: false, status: 401 | 409 | 429, code: 'LOGIN_FAILED' | 'LOGIN_THROTTLED' | 'SECOND_STEP_REQUIRED' | 'SECOND_STEP_WRONG', error: string, retryAfterMs?: number }

export type LoginOutcome = { ok: true, status: 200, token: string, maxAgeMs: number } | SignInRefusal

type AuthMethod = 'cookie' | 'token'

export interface AuthIdentity {
  authenticated: boolean
  method: AuthMethod | null
  session: SessionRecord | null
  /**
   * The account that answered, whichever credential carried it — resolved once here so the scope
   * middleware, `requestActor` and `GET /api/meta` cannot disagree. Its `scopes` include a temporary grant.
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

interface Guesses {
  attempts: Map<string, AttemptRecord>
  /** Everyone's together, in the current window. */
  failures: { count: number, windowStart: number }
}
const newGuesses = (): Guesses => ({ attempts: new Map(), failures: { count: 0, windowStart: 0 } })

/** Who is guessing. An IPv6 network is one guesser: its owner has every address in it. */
function guesserKey(ip: string | null): string {
  if (ip === null || isIP(ip) !== 6 || ip.includes('%'))
    return ip ?? 'unknown'
  const [head, tail] = new URL(`http://[${ip}]/`).hostname.slice(1, -1).split('::')
  const start = head!.split(':').filter(Boolean)
  const end = tail?.split(':').filter(Boolean) ?? []
  const network = [...start, ...Array.from({ length: 8 - start.length - end.length }).fill('0'), ...end].slice(0, 4)
  // Loopback, and an IPv4 address written as IPv6.
  return network.every(group => group === '0') ? ip : `${network.join(':')}::/64`
}

/**
 * Authentication for the control panel: a session cookie or an account bearer credential, with the
 * same authority. Sessions live only in memory, so restarting `up` signs everyone out.
 */
export class AuthService {
  private readonly sessions = new Map<string, SessionRecord>()
  /** Apart, so guessing at an app that anyone can reach locks nobody out of the panel. */
  private readonly guesses: Record<'panel' | 'app', Guesses> = { panel: newGuesses(), app: newGuesses() }
  private readonly listeners = new Set<() => void>()
  private readonly timer: NodeJS.Timeout
  private readonly limits: Required<AuthLimits>
  /** Told of each accepted credential, with the address it came from. */
  onUsed: ((accountId: string, ip: string | null) => void) | null = null
  /** One line about an account that its owner should hear of. */
  onNotice: ((line: string) => void) | null = null
  /** Wrong codes in a row with one secret (`hash`), the pause they caused, and the last code accepted, per account. */
  private readonly codes = new Map<string, { hash: string, failures: number, blocks: number, blockedUntil: number, lastStep: number }>()
  private readonly setups = new Map<string, { secret: string, hash: string, until: number, failures: number }>()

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
        return { authenticated: true, method: 'cookie', session, account: withTemporaryScopes(owner) }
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
      this.tellUsed(account.id, options.ip ?? null)
      return { authenticated: true, method: 'token', session: null, account: withTemporaryScopes(account) }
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
    const key = guesserKey(ip)
    const now = Date.now()
    const { panel } = this.guesses
    const attempt = panel.attempts.get(key)
    if (ip !== null && attempt !== undefined && attempt.blockedUntil > now)
      return null

    if (!this.secrets.verifyAccountSecret(id, secret)) {
      this.recordFailure(panel, key, attempt)
      return null
    }

    // One secret in a header cannot be two steps. Not counted as a guess: a forgotten script must not lock its address out.
    const account = this.secrets.account(id)
    if (account?.twoStep !== undefined)
      return null

    if (ip !== null && attempt !== undefined)
      panel.attempts.delete(key)

    return account !== null && account.enabled ? account : null
  }

  /** `credential` names the kind that answered. */
  sessionView(authenticated: boolean, credential?: SessionView['credential'], accountId?: string): SessionView {
    return {
      authenticated,
      authRequired: this.isRequired(),
      passwordSet: this.secrets.passwordSet,
      apiTokenSet: this.secrets.anyAccountEnabled,
      usingDefaultPassword: this.secrets.usingDefaultPassword,
      // The first-run password is never sent over the API, so that field is absent, not null.
      sessionTtlMs: this.getConfig().sessionTtlMs,
      ...(credential === undefined ? {} : { credential }),
      ...(accountId === undefined ? {} : { accountId, twoStep: this.secrets.account(accountId)?.twoStep !== undefined }),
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

  updateAccount(id: string, patch: { label?: string, scopes?: ApiTokenScope[], workspaces?: string[] | null, servers?: string[] | null, enabled?: boolean, temporary?: TemporaryAccess | null }): AccountView | null {
    const updated = this.secrets.updateAccount(id, patch)
    if (updated === null)
      return null
    // A disabled account must not keep working through a cookie it already holds.
    if (updated.enabled !== true)
      this.endSessionsOf(id)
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
  login(id: string, secret: string, ip: string | null, code = ''): LoginOutcome {
    const checked = this.verifyCredentials(id, secret, ip, code)
    if (!checked.ok)
      return checked
    const { account } = checked
    // Nothing in the panel answers it, so a session would only show errors.
    if (opensAppsOnly(withTemporaryScopes(account)))
      return { ok: false, status: 401, code: 'LOGIN_FAILED', error: `the account "${account.id}" opens apps behind the reverse proxy, not this panel` }

    const config = this.getConfig()
    const now = Date.now()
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
    return { ok: true, status: 200, token, maxAgeMs: config.sessionTtlMs }
  }

  /** The account these credentials sign in, or why not, with every limit on guessing. Starts no session. */
  verifyCredentials(id: string, secret: string, ip: string | null, code = '', door: 'panel' | 'app' = 'panel'): { ok: true, account: AccountRecord } | SignInRefusal {
    const key = guesserKey(ip)
    const now = Date.now()
    const guesses = this.guesses[door]
    const attempt = guesses.attempts.get(key)

    if (attempt && attempt.blockedUntil > now) {
      const retryAfterMs = attempt.blockedUntil - now
      return {
        ok: false,
        status: 429,
        code: 'LOGIN_THROTTLED',
        error: `too many failed attempts, retry in ${Math.ceil(retryAfterMs / 1000)}s`,
        retryAfterMs,
      }
    }

    // Once the budget for everyone is spent nobody is checked, a correct guess included, or it bounds nothing.
    if (now - guesses.failures.windowStart >= this.limits.globalFailureWindowMs)
      guesses.failures = { count: 0, windowStart: now }
    if (guesses.failures.count >= this.limits.globalFailureBudget) {
      const retryAfterMs = guesses.failures.windowStart + this.limits.globalFailureWindowMs - now
      return {
        ok: false,
        status: 429,
        code: 'LOGIN_THROTTLED',
        error: `too many failed sign-ins ${door === 'app' ? 'to the apps of' : 'on'} this panel, retry in ${Math.ceil(retryAfterMs / 1000)}s${door === 'app' ? '' : ` (or run \`${invocation()} account reset\` on the machine)`}`,
        retryAfterMs,
      }
    }

    if (door === 'panel' && !this.secrets.anyAccountEnabled) {
      return { ok: false, status: 409, code: 'LOGIN_FAILED', error: 'no account can sign in yet' }
    }

    // `verifyAccountSecret` runs unconditionally: skipping the hash for an unknown id is a timing oracle.
    const account = this.secrets.account(id)
    const verified = this.secrets.verifyAccountSecret(id, secret)
    if (account === null || !verified) {
      guesses.failures.count += 1
      this.recordFailure(guesses, key, attempt)
      return { ok: false, status: 401, code: 'LOGIN_FAILED', error: 'invalid account id or secret' }
    }

    if (account.twoStep !== undefined) {
      if (code.trim().length === 0)
        return { ok: false, status: 401, code: 'SECOND_STEP_REQUIRED', error: 'this account also needs the code from its authenticator app' }
      const refused = this.checkCode(account, code, now)
      if (refused !== null) {
        // A refusal by the pause says nothing about the code.
        if (refused.status === 401) {
          guesses.failures.count += 1
          this.recordFailure(guesses, key, attempt)
        }
        return { ok: false, ...refused }
      }
    }

    guesses.attempts.delete(key)
    // A sign-in is a use; best-effort, as for a bearer request.
    try {
      this.secrets.markAccountUsed(account.id, now)
    }
    catch {
      // A read-only secrets file must not refuse a correct sign-in.
    }
    this.tellUsed(account.id, ip)
    return { ok: true, account }
  }

  private tellUsed(accountId: string, ip: string | null): void {
    try {
      this.onUsed?.(accountId, ip)
    }
    catch (error) {
      logger.warn(`could not note where account "${accountId}" was used from: ${errorMessage(error)}`)
    }
  }

  /** `null` when the code is right. A code works once, and wrong ones pause the account's second step, longer each time. */
  private checkCode(account: AccountRecord, code: string, now = Date.now()): { status: 401 | 429, code: 'SECOND_STEP_WRONG' | 'LOGIN_THROTTLED', error: string, retryAfterMs?: number } | null {
    const known = this.codes.get(account.id)
    const fresh = { hash: account.hash, failures: 0, blocks: 0, blockedUntil: 0, lastStep: known?.lastStep ?? -1 }
    // Whoever guessed codes knew the old secret; a new one starts over.
    const state = known?.hash === account.hash ? known : fresh
    if (state.blockedUntil > now) {
      const retryAfterMs = state.blockedUntil - now
      return { status: 429, code: 'LOGIN_THROTTLED', error: `too many wrong codes, retry in ${Math.ceil(retryAfterMs / 1000)}s`, retryAfterMs }
    }

    const step = totpStep(account.twoStep?.secret ?? '', code.replace(/\s/g, ''), now)
    if (step !== null && step > state.lastStep) {
      this.codes.set(account.id, { ...fresh, lastStep: step })
      return null
    }
    const hash = recoveryHash(code)
    if (hash !== null && this.secrets.spendRecoveryCode(account.id, hash)) {
      this.codes.set(account.id, fresh)
      const left = this.secrets.account(account.id)?.twoStep?.recovery.length ?? 0
      this.onNotice?.(`account "${account.id}" used a recovery code; ${left} left`)
      return null
    }

    const failures = state.failures + 1
    if (failures < MAX_CODE_FAILURES) {
      this.codes.set(account.id, { ...state, failures })
    }
    else {
      this.codes.set(account.id, { ...state, failures: 0, blocks: state.blocks + 1, blockedUntil: now + Math.min(CODE_LOCK_MS * 2 ** state.blocks, MAX_CODE_LOCK_MS) })
      this.onNotice?.(`someone with the secret of account "${account.id}" entered ${MAX_CODE_FAILURES} wrong codes: if it was not you, change that secret`)
    }
    return { status: 401, code: 'SECOND_STEP_WRONG', error: 'that code is wrong or was already used' }
  }

  /** A new secret for the account's app. Nothing changes until `confirmTwoStep` gets a code made with it. */
  startTwoStep(id: string): string {
    const secret = newTotpSecret()
    this.setups.set(id, { secret, hash: this.secrets.account(id)?.hash ?? '', until: Date.now() + SETUP_TTL_MS, failures: 0 })
    return secret
  }

  /** Switches two-step sign-in on and answers the recovery codes, or `null` when the code does not match a set-up in progress. */
  confirmTwoStep(id: string, code: string, keepToken: string | null, now = Date.now()): string[] | null {
    const setup = this.setups.get(id)
    const step = setup === undefined || setup.until <= now || setup.hash !== this.secrets.account(id)?.hash ? null : totpStep(setup.secret, code.replace(/\s/g, ''), now)
    if (setup === undefined || step === null) {
      if (setup !== undefined && ++setup.failures >= MAX_CODE_FAILURES)
        this.setups.delete(id)
      return null
    }
    const recoveryCodes = newRecoveryCodes()
    this.secrets.setTwoStep(id, { secret: setup.secret, recovery: recoveryCodes.map(entry => recoveryHash(entry)!) })
    this.setups.delete(id)
    this.codes.set(id, { hash: this.secrets.account(id)?.hash ?? '', failures: 0, blocks: 0, blockedUntil: 0, lastStep: step })
    this.keepOnly(id, keepToken)
    return recoveryCodes
  }

  /** Switches it off with one more code; answers why not, or `null`. */
  endTwoStep(id: string, code: string, keepToken: string | null): ReturnType<AuthService['checkCode']> {
    const account = this.secrets.account(id)
    if (account?.twoStep === undefined)
      return null
    const refused = this.checkCode(account, code)
    if (refused !== null)
      return refused
    this.secrets.setTwoStep(id, null)
    this.keepOnly(id, keepToken)
    return null
  }

  /** Counts one failed guess; at the limit the address is locked out, twice as long each time. */
  private recordFailure(guesses: Guesses, key: string, attempt: AttemptRecord | undefined): void {
    const { maxLoginAttempts, lockoutMs } = this.getConfig()
    const failures = (attempt?.failures ?? 0) + 1
    const blocks = attempt?.blocks ?? 0
    const now = Date.now()
    this.recordAttempt(guesses.attempts, key, failures >= maxLoginAttempts
      ? { failures: 0, blockedUntil: now + Math.min(lockoutMs * 2 ** blocks, MAX_LOCKOUT_MS), blocks: blocks + 1, lastAttemptAt: now }
      : { failures, blockedUntil: 0, blocks, lastAttemptAt: now })
  }

  /**
   * Bounded on insert, since a client-chosen key could grow the map between sweeps. Re-inserting
   * keeps last-attempt order, so the first key is always the stalest.
   */
  private recordAttempt(attempts: Guesses['attempts'], key: string, record: AttemptRecord): void {
    attempts.delete(key)
    while (attempts.size >= this.limits.maxAttemptRecords) {
      const oldest = attempts.keys().next()
      if (oldest.done === true)
        break
      attempts.delete(oldest.value)
    }
    attempts.set(key, record)
  }

  attemptRecords(): number {
    return this.guesses.panel.attempts.size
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
    this.keepOnly(id, options.keepToken ?? null)
  }

  /** After a change of the account's credential: its other sessions end, and this one follows the new revision. */
  private keepOnly(id: string, keep: string | null): void {
    this.endSessionsOf(id, keep)
    const session = keep === null ? undefined : this.sessions.get(keep)
    if (session !== undefined)
      session.passwordRevision = this.secrets.account(id)?.updatedAt ?? null
    this.notifyCredentialsChanged()
  }

  /** Revoking an account ends its sessions too: a valid cookie must not outlive the credential. */
  revokeAccount(id: string): boolean {
    if (!this.secrets.revokeAccount(id))
      return false
    this.endSessionsOf(id)
    this.notifyCredentialsChanged()
    return true
  }

  private endSessionsOf(id: string, keep: string | null = null): void {
    for (const [token, session] of this.sessions) {
      if (session.accountId === id && token !== keep)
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
    for (const { attempts } of Object.values(this.guesses)) {
      for (const [key, attempt] of attempts) {
        if (now - attempt.lastAttemptAt >= ATTEMPT_RECORD_TTL_MS)
          attempts.delete(key)
      }
    }
  }
}
