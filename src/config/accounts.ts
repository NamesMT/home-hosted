import type { ApiTokenScope, TemporaryScopes } from '#src/shared/api-scopes'
import type { AccountRecord, SecretsFile, TwoStepRecord } from './secrets'
import crypto from 'node:crypto'
import { API_TOKEN_SCOPES } from '#src/shared/api-scopes'
import { passwordLength, WEAK_PASSWORD_LENGTH } from '#src/shared/password-policy'
import { isRecord } from '#src/shared/shape'
import { hashApiToken, hashPassword } from './secrets'
import { isProgramAccount } from './shared-account'

/** An account id: typable, and safe in a URL path and a `Bearer <id>:<secret>` header. */
const ACCOUNT_ID_PATTERN = /^[a-z0-9][a-z0-9_-]{0,39}$/
const ACCOUNT_ID_MAX = 40

export function accountIdProblem(id: string): string | null {
  if (id.length === 0)
    return 'an account needs an id'
  if (!ACCOUNT_ID_PATTERN.test(id))
    return `an account id is lowercase letters, digits, - and _, starting with a letter or digit, at most 40 characters — "${id}" is not`
  return null
}

/**
 * The id a migrated token gets when it cannot keep its own: made valid, with `-2`, `-3`… when taken. Never
 * `default` or a program account's: `account reset` and `account shared` act on those by id.
 */
function freeTokenId(name: string, taken: ReadonlySet<string>): string {
  const base = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+/, '').slice(0, ACCOUNT_ID_MAX).replace(/-+$/, '') || 'token'
  let id = base
  for (let index = 2; taken.has(id) || id === 'default' || isProgramAccount(id); index++) {
    const suffix = `-${index}`
    id = `${base.slice(0, ACCOUNT_ID_MAX - suffix.length)}${suffix}`
  }
  return id
}

/** Visible head, so a person can tell a generated secret from one they chose. */
const ACCOUNT_SECRET_PREFIX = 'hh_'
const ACCOUNT_SECRET_BYTES = 32

/** 32 bytes of randomness: the whole point of a generated secret is that nothing needs to stretch it. */
export function generateAccountSecret(): string {
  return `${ACCOUNT_SECRET_PREFIX}${crypto.randomBytes(ACCOUNT_SECRET_BYTES).toString('base64url')}`
}

/** scrypt when a person chose the secret, sha256 when the panel generated it; `algo` records which. */
export function credentialFields(secret: string, generated: boolean): Pick<AccountRecord, 'algo' | 'hash' | 'salt' | 'keylen' | 'cost' | 'short'> {
  if (generated) {
    return {
      algo: 'sha256',
      hash: hashApiToken(secret),
      ...(passwordLength(secret) < WEAK_PASSWORD_LENGTH ? { short: true } : {}),
    }
  }
  const record = hashPassword(secret)
  return {
    algo: 'scrypt',
    hash: record.hash,
    salt: record.salt,
    keylen: record.keylen,
    cost: record.cost,
    ...(record.short === true ? { short: true } : {}),
  }
}

function knownScopes(value: unknown): ApiTokenScope[] {
  return (readIds(value) ?? []).filter((scope): scope is ApiTokenScope => (API_TOKEN_SCOPES as readonly string[]).includes(scope))
}

/** The known scopes in a stored list. With none, a credential would authenticate for nothing, so it reads as `read`. */
export function readScopes(value: unknown): ApiTokenScope[] {
  const scopes = knownScopes(value)
  return scopes.length === 0 ? ['read'] : scopes
}

/** A stored temporary grant that still runs; one that ended, or that cannot be read, is no grant. */
function readTemporary(value: unknown, now = Date.now()): TemporaryScopes | undefined {
  if (!isRecord(value) || typeof value.until !== 'number' || value.until <= now)
    return undefined
  const scopes = knownScopes(value.scopes)
  return scopes.length === 0 ? undefined : { scopes, until: value.until }
}

/** The non-empty strings in a stored id list; `undefined` when there is no list. */
export function readIds(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string' && id.length > 0) : undefined
}

/** What cannot be read still counts as switched on, with nothing that opens it: damage must not drop the second step. */
function readTwoStep(value: unknown): TwoStepRecord {
  const record = isRecord(value) ? value : {}
  return {
    secret: typeof record.secret === 'string' ? record.secret : '',
    recovery: Array.isArray(record.recovery) ? record.recovery.filter(entry => typeof entry === 'string') : [],
  }
}

/**
 * The accounts, read tolerantly. A record with no scopes means `read`, an absent `enabled` means
 * enabled (a pre-0.15 account could not be disabled), and a duplicate id keeps the first.
 */
export function readAccounts(value: unknown): AccountRecord[] {
  if (!Array.isArray(value))
    return []
  const accounts: AccountRecord[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.id !== 'string' || entry.id.length === 0 || typeof entry.hash !== 'string')
      continue
    if (seen.has(entry.id))
      continue
    seen.add(entry.id)
    const workspaces = readIds(entry.workspaces)
    // Kept even when empty: `[]` is "no server", which a start or restart must refuse.
    const servers = readIds(entry.servers)
    const temporary = readTemporary(entry.temporary)
    const algo = entry.algo === 'scrypt' ? 'scrypt' : 'sha256'
    const createdAt = typeof entry.createdAt === 'number' ? entry.createdAt : (typeof entry.updatedAt === 'number' ? entry.updatedAt : 0)
    accounts.push({
      id: entry.id,
      label: typeof entry.label === 'string' && entry.label.length > 0 ? entry.label : entry.id,
      algo,
      hash: entry.hash,
      ...(algo === 'scrypt' && typeof entry.salt === 'string' ? { salt: entry.salt } : {}),
      ...(algo === 'scrypt' && typeof entry.keylen === 'number' ? { keylen: entry.keylen } : {}),
      ...(algo === 'scrypt' && isRecord(entry.cost) ? { cost: { N: Number(entry.cost.N), r: Number(entry.cost.r), p: Number(entry.cost.p) } } : {}),
      scopes: readScopes(entry.scopes),
      enabled: entry.enabled !== false,
      ...(workspaces === undefined || workspaces.length === 0 ? {} : { workspaces }),
      ...(servers === undefined ? {} : { servers }),
      ...(temporary === undefined ? {} : { temporary }),
      ...(entry.twoStep === undefined ? {} : { twoStep: readTwoStep(entry.twoStep) }),
      ...(entry.isDefault === true ? { isDefault: true } : {}),
      ...(typeof entry.initial === 'string' ? { initial: entry.initial } : {}),
      ...(entry.short === true ? { short: true } : {}),
      createdAt,
      updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : createdAt,
      ...(typeof entry.lastUsedAt === 'number' ? { lastUsedAt: entry.lastUsedAt } : {}),
    })
  }
  return accounts
}

/**
 * The accounts a pre-0.15 file implies, so an upgrade removes no access: `default` carries the password,
 * and every token becomes an account with its own id and scopes. A token whose id is the password's, or
 * is no valid account id, gets a free one. Pure, so every read before the first write gives the same ids.
 */
export function migrateLegacyAccounts(contents: SecretsFile): AccountRecord[] {
  const accounts: AccountRecord[] = []
  // Every id a token can keep is reserved first, so a renamed one never takes it.
  const taken = new Set(contents.apiTokens.map(token => token.id).filter(id => accountIdProblem(id) === null))
  const createdAt = contents.password?.updatedAt ?? Date.now()

  if (contents.password !== null) {
    const password = contents.password
    accounts.push({
      id: 'default',
      label: 'default',
      algo: 'scrypt',
      hash: password.hash,
      salt: password.salt,
      keylen: password.keylen,
      cost: password.cost,
      scopes: [...API_TOKEN_SCOPES],
      enabled: true,
      ...(password.isDefault === true ? { isDefault: true } : {}),
      ...(typeof password.initial === 'string' ? { initial: password.initial } : {}),
      ...(password.short === true ? { short: true } : {}),
      createdAt,
      updatedAt: password.updatedAt,
    })
    taken.add('default')
  }

  const idFor = (wanted: string): string => {
    const keeps = accountIdProblem(wanted) === null && !(wanted === 'default' && contents.password !== null)
    const id = keeps ? wanted : freeTokenId(wanted === 'default' ? 'default-token' : wanted, taken)
    taken.add(id)
    return id
  }

  for (const token of contents.apiTokens) {
    accounts.push({
      id: idFor(token.id),
      label: token.name,
      algo: 'sha256',
      // The token itself stays the secret: it is what a script is holding.
      hash: token.hash,
      scopes: token.scopes,
      enabled: true,
      ...(token.workspaces === undefined ? {} : { workspaces: token.workspaces }),
      createdAt: token.updatedAt,
      updatedAt: token.updatedAt,
      ...(token.lastUsedAt === undefined ? {} : { lastUsedAt: token.lastUsedAt }),
    })
  }

  // The pre-0.14 single token, unless the 0.14 list already replaced it.
  if (contents.apiToken !== null && !contents.apiTokens.some(token => token.id === 'default' || token.name === 'default')) {
    accounts.push({
      id: idFor('default'),
      label: 'default',
      algo: 'sha256',
      hash: contents.apiToken.hash,
      scopes: [...API_TOKEN_SCOPES],
      enabled: true,
      createdAt: contents.apiToken.updatedAt,
      updatedAt: contents.apiToken.updatedAt,
    })
  }

  return accounts
}
