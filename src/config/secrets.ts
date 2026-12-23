import type { ApiTokenScope } from '#src/shared/api-scopes'
import type { AccountView } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { logger } from '#src/helpers/logger'
import { waitForStateLock } from '#src/helpers/restore-lock'
import { API_TOKEN_SCOPES, PANEL_WIDE_SCOPES } from '#src/shared/api-scopes'
import { errorMessage } from '#src/shared/error-message'
import { passwordLength, WEAK_PASSWORD_LENGTH } from '#src/shared/password-policy'
import { isRecord } from '#src/shared/shape'
import { accountIdProblem, credentialFields, generateAccountSecret, migrateLegacyAccounts, readAccounts } from './accounts'

/** Re-exported from `#src/shared/api-scopes`, which `src/cli.ts` can import without loading state. */
export { API_TOKEN_SCOPES, type ApiTokenScope, PANEL_WIDE_SCOPES } from '#src/shared/api-scopes'

/** Node's scrypt defaults, pinned so a hash stays verifiable across versions. */
const COST = { N: 16384, r: 8, p: 1 } as const
const KEYLEN = 64
const SALT_BYTES = 16

export interface PasswordRecord {
  algo: 'scrypt'
  salt: string
  hash: string
  keylen: number
  cost: { N: number, r: number, p: number }
  updatedAt: number
  /** Set for the boot-time default, so the UI can say so and exposure stays blocked. */
  isDefault?: boolean
  /** The generated first-run password, kept (0600) only while in use. Never sent over the API. */
  initial?: string
  /** Advisory length flag recorded at hashing time. */
  short?: boolean
}

/** Tokens are high-entropy randoms, so plain SHA-256 suffices; `hint` is the readable head. */
export interface ApiTokenRecord {
  algo: 'sha256'
  hash: string
  hint: string
  updatedAt: number
}

export { accountIdProblem, generateAccountSecret } from './accounts'

export interface ScopeInfo {
  scope: ApiTokenScope
  /** `false` when a `workspaces` limit cannot narrow this scope, so granting it grants the whole panel. */
  workspaceLimited: boolean
}

/** Carries only what a UI must not re-decide: which scopes a workspace limit can narrow. */
export function scopeCatalogue(): ScopeInfo[] {
  return API_TOKEN_SCOPES.map(scope => ({
    scope,
    workspaceLimited: !(PANEL_WIDE_SCOPES as readonly string[]).includes(scope),
  }))
}

/** One named token. Only the hash is stored, and it never leaves the file. */
export interface NamedApiTokenRecord extends ApiTokenRecord {
  id: string
  name: string
  scopes: ApiTokenScope[]
  /** Absent means every workspace. An empty array would mean none, which is not a useful state. */
  workspaces?: string[]
  /** Set the first time it authenticates a request, so a stale token is visible. */
  lastUsedAt?: number
}

/**
 * One account: signs in to the panel and authenticates the API as `Bearer <id>:<secret>`.
 * A typed secret is scrypt-stretched (it may be guessable); a generated 256-bit one is SHA-256.
 */
export interface AccountRecord {
  /** Lowercase letters, digits and dashes. */
  id: string
  label: string
  algo: 'scrypt' | 'sha256'
  salt?: string
  hash: string
  keylen?: number
  cost?: ScryptCost
  scopes: ApiTokenScope[]
  /** Absent means every workspace. */
  workspaces?: string[]
  /** Absent means every server; present, the only ids a start, stop or restart may name. */
  servers?: string[]
  /** A disabled account cannot sign in and its bearer credential is refused, but it is not deleted. */
  enabled: boolean
  /** Set while this account holds the panel's boot-generated first-run secret. */
  isDefault?: boolean
  initial?: string
  /** Advisory length flag recorded at hashing time. */
  short?: boolean
  createdAt: number
  updatedAt: number
  lastUsedAt?: number
}

/** Metadata only, never the hash. `createdAt` is the record's `updatedAt`. */
export interface ApiTokenView {
  id: string
  name: string
  scopes: ApiTokenScope[]
  workspaces?: string[]
  createdAt: number
  lastUsedAt?: number
}

export interface DdnsCredentialRecord {
  provider: string
  values: Record<string, string>
}

interface SealedDdnsRecord {
  algo: 'aes-256-gcm'
  iv: string
  tag: string
  data: string
}

interface PlainDdnsRecord {
  plain: true
  provider: string
  values: Record<string, string>
}

type StoredDdnsRecord = SealedDdnsRecord | PlainDdnsRecord

interface DdnsKdfMeta {
  algo: 'scrypt'
  cost: ScryptCost
  salt: string
}

/** Global secrets live in `.hh/.control-secrets.json`, workspace ones in its `.secrets.json`; `all` is the pre-workspace shape a backup may carry. */
export type SecretsScope = 'all' | 'global' | 'workspace'

export interface SecretsFile {
  /** The credential model; the three legacy fields below are migrated into it on read. */
  accounts: AccountRecord[]
  /** Pre-0.15 password, migrated to the `default` account on read. */
  password: PasswordRecord | null
  /** Pre-0.14 single token, migrated to the `default` account on read. */
  apiToken: ApiTokenRecord | null
  /** The named tokens of 0.14, migrated into `accounts` on read. */
  apiTokens: NamedApiTokenRecord[]
  /** Bot tokens by destination id. */
  telegram: Record<string, string>
  ddns: Record<string, StoredDdnsRecord>
  ddnsKdf: DdnsKdfMeta | null
  /** Per-server secret env `{ [serverId]: { [NAME]: value } }`, workspace file only; never in the config. */
  serverEnv: Record<string, Record<string, string>>
  /** Per-job secret env, separate from `serverEnv` because a job and a server may share an id. */
  jobEnv: Record<string, Record<string, string>>
  /** Encrypts scheduled archives; global file only, absent while unset. Never archived (`secret-parts.ts`). */
  backupPassword?: string
  /** Top-level keys this release does not know, carried through a write so a newer release keeps them. */
  extra?: Record<string, unknown>
}

/** Owned by this release; `version` is retired and dropped on the next write. */
const KNOWN_SECRET_KEYS = new Set(['accounts', 'password', 'apiToken', 'apiTokens', 'telegram', 'ddns', 'ddnsKdf', 'serverEnv', 'jobEnv', 'backupPassword', 'version'])

function unknownTopLevel(parsed: unknown): Record<string, unknown> {
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
    return {}
  return Object.fromEntries(Object.entries(parsed).filter(([key]) => !KNOWN_SECRET_KEYS.has(key)))
}

/** The id the config migration gives a pre-list Telegram destination. */
export const LEGACY_TELEGRAM_ID = 'telegram'

/** So a first run is sealed rather than plaintext; set `HHOSTED_DDNS_SECRET` for real protection. */
export const DEFAULT_DDNS_SECRET = 'hh'
const DDNS_KEYLEN = 32
const DDNS_IV_BYTES = 12
const DDNS_AAD_PREFIX = 'hh-ddns-v1:'
const DDNS_SEALED_ALGO = 'aes-256-gcm'

interface ScryptCost { N: number, r: number, p: number }

function deriveKey(password: string, salt: Buffer, cost: ScryptCost, keylen: number): Buffer {
  return crypto.scryptSync(password.normalize('NFKC'), salt, keylen, { ...cost })
}

export function hashPassword(password: string, options: { now?: number, isDefault?: boolean, initial?: boolean } = {}): PasswordRecord {
  const salt = crypto.randomBytes(SALT_BYTES)
  return {
    algo: 'scrypt',
    salt: salt.toString('base64'),
    hash: deriveKey(password, salt, COST, KEYLEN).toString('base64'),
    keylen: KEYLEN,
    cost: { ...COST },
    updatedAt: options.now ?? Date.now(),
    ...(options.isDefault === true ? { isDefault: true } : {}),
    ...(options.isDefault === true && options.initial === true ? { initial: password } : {}),
    ...(passwordLength(password) < WEAK_PASSWORD_LENGTH ? { short: true } : {}),
  }
}

/** The pre-0.12 boot password. Still recognised, never created. */
const LEGACY_DEFAULT_PASSWORD = 'hh'

/** A random first-run password: 12 characters from an unambiguous alphabet, ~60 bits. */
export function generateInitialPassword(): string {
  const alphabet = 'abcdefghjkmnpqrstuvwxyz23456789'
  const bytes = crypto.randomBytes(12)
  const chars = [...bytes].map(byte => alphabet[byte % alphabet.length])
  return [chars.slice(0, 4), chars.slice(4, 8), chars.slice(8)].map(group => group.join('')).join('-')
}

export function verifyPassword(password: string, record: PasswordRecord): boolean {
  const expected = Buffer.from(record.hash, 'base64')
  let actual: Buffer
  try {
    actual = deriveKey(password, Buffer.from(record.salt, 'base64'), record.cost, record.keylen)
  }
  catch {
    return false
  }
  if (actual.length !== expected.length)
    return false
  return crypto.timingSafeEqual(actual, expected)
}

/** One throwaway scrypt, so "no such account" costs what "wrong secret" costs (no enumeration oracle). Keep in step with `verifyPassword`. */
function spendVerifyWork(secret: string): void {
  try {
    const salt = crypto.createHash('sha256').update(secret, 'utf8').digest().subarray(0, SALT_BYTES)
    deriveKey(secret.length === 0 ? 'x' : secret, salt, COST, KEYLEN)
  }
  catch {
  }
}

const API_TOKEN_PREFIX = 'hh_'
const API_TOKEN_BYTES = 32
const API_TOKEN_HINT_CHARS = 8

export function generateApiToken(): string {
  return `${API_TOKEN_PREFIX}${crypto.randomBytes(API_TOKEN_BYTES).toString('base64url')}`
}

export function hashApiToken(token: string): string {
  return crypto.createHash('sha256').update(token, 'utf8').digest('base64')
}

export function verifyApiToken(token: string, record: ApiTokenRecord): boolean {
  if (token.length === 0)
    return false
  const expected = Buffer.from(record.hash, 'base64')
  const actual = Buffer.from(hashApiToken(token), 'base64')
  // A hand-edited or truncated secrets file must not make every request throw.
  if (actual.length !== expected.length)
    return false
  return crypto.timingSafeEqual(actual, expected)
}

export function apiTokenRecord(token: string, now = Date.now()): ApiTokenRecord {
  return {
    algo: 'sha256',
    hash: hashApiToken(token),
    hint: token.slice(0, API_TOKEN_HINT_CHARS),
    updatedAt: now,
  }
}

function readDdnsValues(value: unknown): Record<string, string> {
  if (!isRecord(value))
    return {}
  const out: Record<string, string> = {}
  for (const [key, field] of Object.entries(value)) {
    if (typeof field === 'string' && field.length > 0)
      out[key] = field
  }
  return out
}

function isSealedDdns(value: unknown): value is SealedDdnsRecord {
  return isRecord(value)
    && value.algo === DDNS_SEALED_ALGO
    && typeof value.iv === 'string'
    && typeof value.tag === 'string'
    && typeof value.data === 'string'
}

function isPlainDdns(value: StoredDdnsRecord): value is PlainDdnsRecord {
  return 'plain' in value
}

/** The bot tokens by destination id; also reads the pre-list `{ botToken }` singleton. */
function readTelegramTokens(value: unknown): Record<string, string> {
  if (!isRecord(value))
    return {}
  if (typeof value.botToken === 'string')
    return value.botToken.trim().length > 0 ? { [LEGACY_TELEGRAM_ID]: value.botToken.trim() } : {}
  const tokens: Record<string, string> = {}
  for (const [id, token] of Object.entries(value)) {
    if (typeof token === 'string' && token.trim().length > 0)
      tokens[id] = token.trim()
  }
  return tokens
}

/** Sealed, or `{ provider, values }` awaiting the sealing write. A bare field map no longer reads. */
function readStoredDdns(value: unknown): Record<string, StoredDdnsRecord> {
  if (!isRecord(value))
    return {}
  const out: Record<string, StoredDdnsRecord> = {}
  for (const [accountId, entry] of Object.entries(value)) {
    if (isSealedDdns(entry)) {
      out[accountId] = entry
      continue
    }
    if (!isRecord(entry) || typeof entry.provider !== 'string' || entry.provider.length === 0)
      continue
    const values = readDdnsValues(entry.values)
    if (Object.keys(values).length === 0)
      continue
    out[accountId] = { plain: true, provider: entry.provider, values }
  }
  return out
}

/** Read tolerantly; the legacy single `apiToken` becomes `default`/`admin` so an upgrade removes no access. */
function readNamedTokens(value: unknown): NamedApiTokenRecord[] {
  if (!Array.isArray(value))
    return []
  const tokens: NamedApiTokenRecord[] = []
  const seen = new Set<string>()
  for (const entry of value) {
    if (!isRecord(entry) || typeof entry.hash !== 'string' || typeof entry.id !== 'string' || typeof entry.name !== 'string')
      continue
    if (seen.has(entry.id))
      continue
    seen.add(entry.id)
    const scopes = Array.isArray(entry.scopes)
      ? entry.scopes.filter((scope): scope is ApiTokenScope => typeof scope === 'string' && (API_TOKEN_SCOPES as readonly string[]).includes(scope))
      : []
    const workspaces = Array.isArray(entry.workspaces)
      ? entry.workspaces.filter((id): id is string => typeof id === 'string' && id.length > 0)
      : undefined
    tokens.push({
      algo: 'sha256',
      id: entry.id,
      name: entry.name,
      hash: entry.hash,
      hint: typeof entry.hint === 'string' ? entry.hint : '',
      // A hand-edit with no scopes would authenticate for nothing; `read` is the least it can mean.
      scopes: scopes.length === 0 ? ['read'] : scopes,
      updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : 0,
      ...(workspaces === undefined || workspaces.length === 0 ? {} : { workspaces }),
      ...(typeof entry.lastUsedAt === 'number' ? { lastUsedAt: entry.lastUsedAt } : {}),
    })
  }
  return tokens
}

/** Read tolerantly: anything not `{ serverId: { NAME: string } }` is dropped, not a reason to refuse the file. */
function readServerEnv(value: unknown): Record<string, Record<string, string>> {
  if (!isRecord(value))
    return {}
  const out: Record<string, Record<string, string>> = {}
  for (const [serverId, entry] of Object.entries(value)) {
    if (!isRecord(entry))
      continue
    const names: Record<string, string> = {}
    for (const [name, raw] of Object.entries(entry)) {
      if (typeof raw === 'string')
        names[name] = raw
    }
    if (Object.keys(names).length > 0)
      out[serverId] = names
  }
  return out
}

function readDdnsKdf(value: unknown): DdnsKdfMeta | null {
  if (!isRecord(value) || value.algo !== 'scrypt' || typeof value.salt !== 'string')
    return null
  const cost = isRecord(value.cost) ? value.cost : {}
  const N = Number(cost.N)
  const r = Number(cost.r)
  const p = Number(cost.p)
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p) || N < 2 || r < 1 || p < 1)
    return null
  return { algo: 'scrypt', cost: { N, r, p }, salt: value.salt }
}

function newDdnsKdf(): DdnsKdfMeta {
  return { algo: 'scrypt', cost: { ...COST }, salt: crypto.randomBytes(SALT_BYTES).toString('base64') }
}

/** The account id is the AAD, so a sealed entry cannot be moved to another account. */
function ddnsAad(accountId: string): Buffer {
  return Buffer.from(`${DDNS_AAD_PREFIX}${accountId}`, 'utf8')
}

function sealDdns(accountId: string, record: DdnsCredentialRecord, key: Buffer): SealedDdnsRecord {
  const iv = crypto.randomBytes(DDNS_IV_BYTES)
  const cipher = crypto.createCipheriv(DDNS_SEALED_ALGO, key, iv)
  cipher.setAAD(ddnsAad(accountId))
  const data = Buffer.concat([cipher.update(JSON.stringify(record), 'utf8'), cipher.final()])
  return {
    algo: DDNS_SEALED_ALGO,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: data.toString('base64'),
  }
}

/** Null when the tag does not verify: a different secret, or a file somebody edited. */
function openDdns(accountId: string, sealed: SealedDdnsRecord, key: Buffer): DdnsCredentialRecord | null {
  try {
    const decipher = crypto.createDecipheriv(DDNS_SEALED_ALGO, key, Buffer.from(sealed.iv, 'base64'))
    decipher.setAAD(ddnsAad(accountId))
    decipher.setAuthTag(Buffer.from(sealed.tag, 'base64'))
    const plain = Buffer.concat([decipher.update(Buffer.from(sealed.data, 'base64')), decipher.final()]).toString('utf8')
    const parsed = JSON.parse(plain) as Partial<DdnsCredentialRecord>
    if (typeof parsed?.provider !== 'string')
      return null
    const values = readDdnsValues(parsed.values)
    return Object.keys(values).length === 0 ? null : { provider: parsed.provider, values }
  }
  catch {
    return null
  }
}

/**
 * An account write the store refused. `ACCOUNT_EXISTS` is a conflict; `INVALID_ACCOUNT` is input a
 * person fixes by typing something else. Any other throw is the store itself failing.
 */
export type AccountErrorCode = 'ACCOUNT_EXISTS' | 'INVALID_ACCOUNT'

export class AccountError extends Error {
  constructor(message: string, readonly code: AccountErrorCode) {
    super(message)
    this.name = 'AccountError'
  }
}

/** Secrets outside the config, in a 0600 file. DDNS credentials are replayed to a third party, so they are sealed with AES-256-GCM under `HHOSTED_DDNS_SECRET`. */
export class SecretsStore {
  private cache: SecretsFile | null = null
  private cacheKey = ''
  private writing = false
  private error: string | null = null
  private ddnsKeyCache: { salt: string, key: Buffer } | null = null
  private readonly warnedAccounts = new Set<string>()
  private warnedDefaultSecret = false
  private readonly ddnsSecret: string

  constructor(private readonly file: string, ddnsSecret?: string, private readonly scope: SecretsScope = 'all') {
    const candidate = (ddnsSecret ?? process.env.HHOSTED_DDNS_SECRET ?? '').trim()
    this.ddnsSecret = candidate.length > 0 ? candidate : DEFAULT_DDNS_SECRET
  }

  /** Whether the DDNS credentials are sealed under the built-in key (`hh`), which anyone with the file can open. */
  get usingDefaultDdnsSecret(): boolean {
    return this.ddnsSecret === DEFAULT_DDNS_SECRET
  }

  get path(): string {
    return this.file
  }

  /** Re-reads whenever the file changes on disk, so another process's write takes effect without a restart. */
  load(): SecretsFile {
    const key = this.statKey()
    if (this.cache !== null && key === this.cacheKey)
      return this.cache
    this.cache = this.read()
    this.cacheKey = key
    return this.cache
  }

  private statKey(): string {
    try {
      const stats = fs.statSync(this.file)
      return `${stats.mtimeMs}:${stats.size}`
    }
    catch {
      return 'missing'
    }
  }

  /** The `default` account's password-shaped record, when it still has one. */
  get password(): PasswordRecord | null {
    const record = this.account('default')
    if (record === null || record.algo !== 'scrypt')
      return null
    if (record.salt === undefined || record.cost === undefined || record.keylen === undefined)
      return null
    return {
      algo: 'scrypt',
      salt: record.salt,
      hash: record.hash,
      keylen: record.keylen,
      cost: record.cost,
      updatedAt: record.updatedAt,
      ...(record.isDefault === true ? { isDefault: true } : {}),
      ...(typeof record.initial === 'string' ? { initial: record.initial } : {}),
      ...(record.short === true ? { short: true } : {}),
    }
  }

  get passwordUpdatedAt(): number | null {
    return this.account('default')?.updatedAt ?? null
  }

  /** Whether any account can sign in. */
  get passwordSet(): boolean {
    return this.anyAccountEnabled
  }

  get usingDefaultPassword(): boolean {
    return this.accounts.some(entry => entry.isDefault === true)
  }

  /** Advisory length flag recorded at hashing time. */
  get passwordTooShort(): boolean {
    return this.accounts.some(entry => entry.short === true)
  }

  /** The first configured token, whichever release wrote it. */
  get apiToken(): ApiTokenRecord | null {
    const contents = this.load()
    if (contents.apiToken !== null)
      return contents.apiToken
    return this.apiTokens[0] ?? null
  }

  get apiTokenSet(): boolean {
    return this.apiToken !== null || this.apiTokens.length > 0
  }

  get apiTokenHint(): string | null {
    return this.apiToken?.hint ?? this.apiTokens[0]?.hint ?? null
  }

  telegramToken(id: string): string | null {
    const token = this.load().telegram[id] ?? ''
    return token.length > 0 ? token : null
  }

  telegramTokenSet(id: string): boolean {
    return this.telegramToken(id) !== null
  }

  /** Every destination id a token is stored for — including one the config no longer declares. */
  get telegramTokenIds(): string[] {
    return Object.keys(this.load().telegram).sort()
  }

  /** The named tokens, with the pre-0.14 single token migrated in (persisted by the next write). */
  get apiTokens(): NamedApiTokenRecord[] {
    const contents = this.load()
    if (contents.apiToken === null)
      return contents.apiTokens
    if (contents.apiTokens.some(entry => entry.name === 'default'))
      return contents.apiTokens
    return [{
      ...contents.apiToken,
      id: 'default',
      name: 'default',
      scopes: ['admin'],
    }, ...contents.apiTokens]
  }

  listApiTokens(): ApiTokenView[] {
    return this.apiTokens.map(({ hash: _hash, algo: _algo, updatedAt, hint: _hint, ...rest }) => ({ ...rest, createdAt: updatedAt }))
  }

  /** Constant-time against every stored hash: every candidate is compared, so timing does not reveal which matched. */
  findApiToken(token: string): NamedApiTokenRecord | null {
    if (token.length === 0)
      return null
    let found: NamedApiTokenRecord | null = null
    for (const candidate of this.apiTokens) {
      if (verifyApiToken(token, candidate))
        found = candidate
    }
    return found
  }

  /** Returns the token once. The id is slugged from the name, and a duplicate name is refused. */
  createApiToken(input: { name: string, scopes: ApiTokenScope[], workspaces?: string[] }, now = Date.now()): { token: string, record: NamedApiTokenRecord } {
    return this.exclusive(() => {
      const name = input.name.trim()
      if (name.length === 0)
        throw new Error('a token needs a name')
      if (input.scopes.length === 0)
        throw new Error('a token needs at least one scope')
      const existing = this.apiTokens
      if (existing.some(entry => entry.name === name))
        throw new Error(`a token named "${name}" already exists`)

      const token = generateApiToken()
      const base = apiTokenRecord(token, now)
      const baseId = name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '') || 'token'
      let id = baseId
      let index = 2
      while (existing.some(entry => entry.id === id))
        id = `${baseId}-${index++}`

      const record: NamedApiTokenRecord = {
        ...base,
        id,
        name,
        scopes: [...new Set(input.scopes)],
        ...(input.workspaces === undefined || input.workspaces.length === 0 ? {} : { workspaces: [...new Set(input.workspaces)] }),
      }
      this.save({ ...this.load(), apiToken: null, apiTokens: [...existing, record] })
      return { token, record }
    })
  }

  /** `false` when no such id. */
  revokeApiToken(id: string): boolean {
    return this.exclusive(() => {
      const existing = this.apiTokens
      const next = existing.filter(entry => entry.id !== id)
      if (next.length === existing.length)
        return false
      this.save({ ...this.load(), apiToken: null, apiTokens: next })
      return true
    })
  }

  markApiTokenUsed(id: string, now = Date.now()): void {
    return this.exclusive(() => {
      const existing = this.apiTokens
      const index = existing.findIndex(entry => entry.id === id)
      if (index === -1)
        return
      const next = [...existing]
      next[index] = { ...next[index]!, lastUsedAt: now }
      this.save({ ...this.load(), apiToken: null, apiTokens: next })
    })
  }

  /** Writes the legacy single-token field. Test-only: the migration still has to read that shape. */
  setApiToken(token: string): ApiTokenRecord {
    return this.exclusive(() => {
      const record = apiTokenRecord(token)
      const existing = this.apiTokens
      const index = existing.findIndex(entry => entry.id === 'default')
      const named: NamedApiTokenRecord = index === -1
        ? { ...record, id: 'default', name: 'default', scopes: ['admin'] }
        : { ...record, id: 'default', name: existing[index]!.name, scopes: existing[index]!.scopes, ...(existing[index]!.workspaces === undefined ? {} : { workspaces: existing[index]!.workspaces }) }
      const next = index === -1 ? [...existing, named] : existing.map((entry, at) => (at === index ? named : entry))
      this.save({ ...this.load(), apiToken: null, apiTokens: next })
      return record
    })
  }

  clearApiToken(): void {
    return this.exclusive(() => {
      this.save({ ...this.load(), apiToken: null, apiTokens: this.apiTokens.filter(entry => entry.id !== 'default') })
    })
  }

  /** Every account, with the legacy credential models migrated in on read. */
  get accounts(): AccountRecord[] {
    const contents = this.load()
    if (contents.accounts.length > 0)
      return contents.accounts
    return migrateLegacyAccounts(contents)
  }

  listAccounts(): AccountView[] {
    return this.accounts.map(({ hash: _hash, algo: _algo, salt: _salt, keylen: _keylen, cost: _cost, initial: _initial, ...rest }) => ({
      ...rest,
      isDefault: rest.isDefault === true,
      short: rest.short === true,
    }))
  }

  account(id: string): AccountRecord | null {
    return this.accounts.find(entry => entry.id === id) ?? null
  }

  /** Returns the secret once. Generated (sha256) by default; a typed `secret` is scrypt-stretched. */
  createAccount(
    input: { id: string, label?: string, scopes: ApiTokenScope[], workspaces?: string[], servers?: string[], secret?: string, enabled?: boolean, isDefault?: boolean, keepInitial?: boolean },
    now = Date.now(),
  ): { account: AccountView, secret: string } {
    return this.exclusive(() => {
      const id = input.id.trim()
      const problem = accountIdProblem(id)
      if (problem !== null)
        throw new AccountError(problem, 'INVALID_ACCOUNT')
      if (input.scopes.length === 0)
        throw new AccountError('an account needs at least one scope', 'INVALID_ACCOUNT')
      const existing = this.accounts
      if (existing.some(entry => entry.id === id))
        throw new AccountError(`an account with the id "${id}" already exists`, 'ACCOUNT_EXISTS')

      const secret = input.secret ?? generateAccountSecret()
      const record: AccountRecord = {
        id,
        label: input.label?.trim() || id,
        scopes: [...new Set(input.scopes)],
        enabled: input.enabled !== false,
        createdAt: now,
        updatedAt: now,
        ...(input.workspaces === undefined || input.workspaces.length === 0 ? {} : { workspaces: [...new Set(input.workspaces)] }),
        // Only an explicit `[]` is recorded: a record with no `servers` allows every one.
        ...(input.servers === undefined ? {} : { servers: [...new Set(input.servers)] }),
        ...credentialFields(secret, input.secret === undefined),
        // The boot-generated first-run account; its secret is kept only while it is still in use.
        ...(input.isDefault === true ? { isDefault: true } : {}),
        ...(input.isDefault === true && input.keepInitial === true ? { initial: secret } : {}),
      }
      this.writeAccounts([...existing, record])
      return { account: this.listAccounts().find(entry => entry.id === id)!, secret }
    })
  }

  /** `generated` keeps a 256-bit secret on the fast hash; one a person typed is stretched. */
  setAccountSecret(id: string, secret: string, options: { generated?: boolean, now?: number } = {}): AccountRecord | null {
    return this.exclusive(() => {
      const fresh = credentialFields(secret, options.generated === true)
      const existing = this.accounts
      const index = existing.findIndex(entry => entry.id === id)
      if (index === -1)
        return null
      const record: AccountRecord = {
        ...existing[index]!,
        ...fresh,
        updatedAt: options.now ?? Date.now(),
      }
      delete record.isDefault
      delete record.initial
      // Recomputed from the new secret: the spread above would keep a stale `short: true`.
      if (fresh.short !== true)
        delete record.short
      const next = [...existing]
      next[index] = record
      this.writeAccounts(next)
      return record
    })
  }

  /** A failed answer always spends one scrypt, so timing does not reveal which ids exist. */
  verifyAccountSecret(id: string, secret: string): boolean {
    const record = this.account(id)
    if (record === null || record.enabled !== true || secret.length === 0) {
      spendVerifyWork(secret)
      return false
    }
    if (record.algo === 'scrypt') {
      if (record.salt === undefined || record.cost === undefined || record.keylen === undefined) {
        spendVerifyWork(secret)
        return false
      }
      return verifyPassword(secret, {
        algo: 'scrypt',
        salt: record.salt,
        hash: record.hash,
        keylen: record.keylen,
        cost: record.cost,
        updatedAt: record.updatedAt,
      })
    }
    if (verifyApiToken(secret, { algo: 'sha256', hash: record.hash, hint: '', updatedAt: record.updatedAt }))
      return true
    // A miss on a generated record must cost what a miss on an unknown id costs.
    spendVerifyWork(secret)
    return false
  }

  /** `false` when no such id. */
  revokeAccount(id: string): boolean {
    return this.exclusive(() => {
      const existing = this.accounts
      const next = existing.filter(entry => entry.id !== id)
      if (next.length === existing.length)
        return false
      this.writeAccounts(next)
      return true
    })
  }

  /** Returns `null` for an unknown id. */
  updateAccount(id: string, patch: { label?: string, scopes?: ApiTokenScope[], workspaces?: string[] | null, servers?: string[] | null, enabled?: boolean }, now = Date.now()): AccountRecord | null {
    return this.exclusive(() => {
      const existing = this.accounts
      const index = existing.findIndex(entry => entry.id === id)
      if (index === -1)
        return null
      const current = existing[index]!
      const next: AccountRecord = { ...current, updatedAt: now }
      if (patch.label !== undefined)
        next.label = patch.label.trim() || current.id
      if (patch.scopes !== undefined) {
        if (patch.scopes.length === 0)
          throw new AccountError('an account needs at least one scope', 'INVALID_ACCOUNT')
        next.scopes = [...new Set(patch.scopes)]
      }
      if (patch.workspaces !== undefined) {
        if (patch.workspaces === null || patch.workspaces.length === 0)
          delete next.workspaces
        else
          next.workspaces = [...new Set(patch.workspaces)]
      }
      if (patch.enabled !== undefined)
        next.enabled = patch.enabled
      // `null` deletes the key (every server again); `[]` is kept and means none. Unlike `workspaces`,
      // the two must not collapse into each other.
      if (patch.servers !== undefined) {
        if (patch.servers === null)
          delete next.servers
        else
          next.servers = [...new Set(patch.servers)]
      }
      const list = [...existing]
      list[index] = next
      this.writeAccounts(list)
      return next
    })
  }

  /** To the minute, and skipped while another writer holds the file: a request never waits on it. */
  markAccountUsed(id: string, now = Date.now()): void {
    const known = this.account(id)
    if (known === null || (known.lastUsedAt !== undefined && Math.abs(now - known.lastUsedAt) < 60_000))
      return
    this.exclusive(() => {
      this.writeAccounts(this.accounts.map(entry => entry.id === id ? { ...entry, lastUsedAt: now } : entry), { touchUpdatedAt: false })
    }, 0)
  }

  get initialAccount(): AccountRecord | null {
    return this.accounts.find(entry => entry.isDefault === true && typeof entry.initial === 'string' && entry.initial.length > 0) ?? null
  }

  get initialPassword(): string | null {
    const record = this.accounts.find(entry => entry.isDefault === true)
    if (record === undefined)
      return null
    if (typeof record.initial === 'string' && record.initial.length > 0)
      return record.initial
    // A home from before 0.12 is still on the shared default.
    return this.verifyAccountSecret(record.id, LEGACY_DEFAULT_PASSWORD) ? LEGACY_DEFAULT_PASSWORD : null
  }

  get accountCount(): number {
    return this.accounts.length
  }

  get anyAccountEnabled(): boolean {
    return this.accounts.some(entry => entry.enabled)
  }

  /** One writer for every mutation, clearing the legacy fields so a migration cannot resurrect a revoked credential. */
  private writeAccounts(accounts: AccountRecord[], options: { touchUpdatedAt?: boolean } = {}): void {
    void options
    this.save({ ...this.load(), accounts, password: null, apiToken: null, apiTokens: [] })
  }

  /** For encrypting a scheduled archive only; every view uses `backupPasswordSet`. */
  get backupPassword(): string | null {
    return this.load().backupPassword ?? null
  }

  get backupPasswordSet(): boolean {
    return this.backupPassword !== null
  }

  /** Kept exactly as typed (never trimmed): a restore has to type the same characters. */
  setBackupPassword(password: string | null): void {
    return this.exclusive(() => {
      if (this.scope === 'workspace')
        throw new Error('the backup password belongs to the panel — a workspace secrets file cannot hold it')
      this.save({ ...this.load(), backupPassword: password === null || password.length === 0 ? undefined : password })
    })
  }

  setTelegramToken(id: string, token: string | null): void {
    return this.exclusive(() => {
      const trimmed = token?.trim() ?? ''
      const current = { ...this.load().telegram }
      if (trimmed.length > 0)
        current[id] = trimmed
      else
        delete current[id]
      this.save({ ...this.load(), telegram: current })
    })
  }

  /** Drops every token whose destination is gone, so a deleted target leaves nothing behind. */
  forgetTelegramTokens(keep: readonly string[]): void {
    return this.exclusive(() => {
      const allowed = new Set(keep)
      const current = this.load().telegram
      const next = Object.fromEntries(Object.entries(current).filter(([id]) => allowed.has(id)))
      if (Object.keys(next).length !== Object.keys(current).length)
        this.save({ ...this.load(), telegram: next })
    })
  }

  get ddnsAccountIds(): string[] {
    return Object.keys(this.load().ddns)
  }

  /** Null when nothing is stored, the provider differs, or the secret cannot open it. */
  getDdnsCredentials(accountId: string, provider: string): DdnsCredentialRecord | null {
    const stored = this.load().ddns[accountId]
    if (stored === undefined)
      return null
    const record = this.openStored(accountId, stored)
    if (record === null)
      return null
    return record.provider === provider ? record : null
  }

  /** One server's secret environment, for the spawn only; a view uses `serverEnvNames()`. */
  serverEnv(serverId: string): Record<string, string> {
    return { ...this.load().serverEnv[serverId] ?? {} }
  }

  /** One job's secret environment, a separate map from a server's. */
  jobEnv(jobId: string): Record<string, string> {
    return { ...this.load().jobEnv[jobId] ?? {} }
  }

  /** The names that have a value — all a view may show. Sorted. */
  serverEnvNames(serverId: string): string[] {
    return Object.keys(this.load().serverEnv[serverId] ?? {}).sort()
  }

  /** A replacement, not a merge. Names are validated again here, the last point before a child's env is built. */
  setServerEnv(serverId: string, values: Record<string, string>): void {
    this.setEnvOf('serverEnv', 'a server', serverId, values)
  }

  setJobEnv(jobId: string, values: Record<string, string>): void {
    this.setEnvOf('jobEnv', 'a job', jobId, values)
  }

  unsetServerEnv(serverId: string, names: readonly string[]): void {
    this.unsetEnvOf('serverEnv', serverId, names)
  }

  unsetJobEnv(jobId: string, names: readonly string[]): void {
    this.unsetEnvOf('jobEnv', jobId, names)
  }

  forgetServerEnv(serverId: string): void {
    this.forgetEnvOf('serverEnv', serverId)
  }

  forgetJobEnv(jobId: string): void {
    this.forgetEnvOf('jobEnv', jobId)
  }

  renameServerEnv(from: string, to: string): void {
    this.renameEnvOf('serverEnv', from, to)
  }

  private setEnvOf(map: 'serverEnv' | 'jobEnv', what: string, id: string, values: Record<string, string>): void {
    return this.exclusive(() => {
      // The panel-wide secrets file must never gain a workspace's values.
      if (this.scope === 'global')
        throw new Error(`${what}'s secret environment belongs to its workspace — a global secrets file cannot hold one`)
      const clean: Record<string, string> = {}
      for (const [name, value] of Object.entries(values)) {
        if (!/^[A-Z_]\w*$/i.test(name))
          throw new Error(`"${name}" is not an environment-variable name: a letter or underscore, then letters, digits or underscores`)
        clean[name] = value
      }
      const current = this.load()
      this.save({ ...current, [map]: { ...current[map], [id]: clean } })
    })
  }

  private unsetEnvOf(map: 'serverEnv' | 'jobEnv', id: string, names: readonly string[]): void {
    return this.exclusive(() => {
      const current = this.load()
      const existing = { ...current[map][id] ?? {} }
      for (const name of names)
        delete existing[name]
      const next = { ...current[map] }
      if (Object.keys(existing).length === 0)
        delete next[id]
      else
        next[id] = existing
      this.save({ ...current, [map]: next })
    })
  }

  private forgetEnvOf(map: 'serverEnv' | 'jobEnv', id: string): void {
    return this.exclusive(() => {
      const current = this.load()
      if (current[map][id] === undefined)
        return
      const next = { ...current[map] }
      delete next[id]
      this.save({ ...current, [map]: next })
    })
  }

  private renameEnvOf(map: 'serverEnv' | 'jobEnv', from: string, to: string): void {
    return this.exclusive(() => {
      const current = this.load()
      const values = current[map][from]
      if (values === undefined)
        return
      const next = { ...current[map] }
      delete next[from]
      next[to] = values
      this.save({ ...current, [map]: next })
    })
  }

  /** An empty field is dropped, so clearing every field forgets the account. */
  setDdnsCredentials(accountId: string, provider: string, credentials: Record<string, string>): void {
    return this.exclusive(() => {
      const current = this.load()
      const values = readDdnsValues(credentials)
      const ddns = { ...current.ddns }
      if (Object.keys(values).length === 0)
        delete ddns[accountId]
      else
        ddns[accountId] = { plain: true, provider, values }
      this.save({ ...current, ddns })
    })
  }

  clearDdnsCredentials(accountId: string): void {
    return this.exclusive(() => {
      const current = this.load()
      if (current.ddns[accountId] === undefined)
        return
      const ddns = { ...current.ddns }
      delete ddns[accountId]
      this.save({ ...current, ddns })
    })
  }

  /** Keeps only the accounts a config still declares; returns how many were dropped. */
  pruneDdnsCredentials(keep: Iterable<string>): number {
    return this.exclusive(() => {
      const wanted = new Set(keep)
      const current = this.load()
      const removed = Object.keys(current.ddns).filter(id => !wanted.has(id))
      if (removed.length === 0)
        return 0
      const ddns = { ...current.ddns }
      for (const id of removed) delete ddns[id]
      this.save({ ...current, ddns })
      return removed.length
    })
  }

  private openStored(accountId: string, stored: StoredDdnsRecord): DdnsCredentialRecord | null {
    if (isPlainDdns(stored))
      return { provider: stored.provider, values: stored.values }

    const kdf = this.load().ddnsKdf
    if (kdf === null) {
      this.warnOnce(accountId, 'the file carries no key parameters')
      return null
    }
    const record = openDdns(accountId, stored, this.ddnsKey(kdf))
    if (record === null)
      this.warnOnce(accountId, `the entry could not be opened — is HHOSTED_DDNS_SECRET still the one it was sealed with?`)
    return record
  }

  private ddnsKey(kdf: DdnsKdfMeta): Buffer {
    if (this.ddnsKeyCache?.salt === kdf.salt)
      return this.ddnsKeyCache.key
    const key = deriveKey(this.ddnsSecret, Buffer.from(kdf.salt, 'base64'), kdf.cost, DDNS_KEYLEN)
    this.ddnsKeyCache = { salt: kdf.salt, key }
    return key
  }

  private warnOnce(accountId: string, reason: string): void {
    if (this.warnedAccounts.has(accountId))
      return
    this.warnedAccounts.add(accountId)
    logger.warn(`ddns: cannot read the credentials for "${accountId}" — ${reason}`)
  }

  /** A file that exists but cannot be parsed; read as absent, a truncated file would be overwritten with defaults. */
  get configError(): string | null {
    this.load()
    return this.error
  }

  private read(): SecretsFile {
    this.error = null
    const empty: SecretsFile = { accounts: [], password: null, apiToken: null, apiTokens: [], telegram: {}, ddns: {}, ddnsKdf: null, serverEnv: {}, jobEnv: {} }
    if (!fs.existsSync(this.file))
      return this.inScope(empty)
    let text: string
    try {
      text = readStateFile(this.file)
    }
    catch (error) {
      this.error = `cannot read ${this.file}: ${errorMessage(error)}`
      return this.inScope(empty)
    }
    try {
      const parsed = JSON.parse(text) as Partial<SecretsFile>
      return this.inScope({
        password: parsed?.password ?? null,
        accounts: readAccounts((parsed as { accounts?: unknown })?.accounts),
        apiToken: parsed?.apiToken?.hash ? parsed.apiToken : null,
        apiTokens: readNamedTokens((parsed as { apiTokens?: unknown })?.apiTokens),
        telegram: readTelegramTokens(parsed?.telegram),
        ddns: readStoredDdns(parsed?.ddns),
        ddnsKdf: readDdnsKdf((parsed as { ddnsKdf?: unknown })?.ddnsKdf),
        serverEnv: readServerEnv(parsed?.serverEnv),
        jobEnv: readServerEnv(parsed?.jobEnv),
        ...(typeof parsed?.backupPassword === 'string' && parsed.backupPassword.length > 0 ? { backupPassword: parsed.backupPassword } : {}),
        extra: unknownTopLevel(parsed),
      })
    }
    catch (error) {
      this.error = `${this.file} is not readable JSON (${errorMessage(error)}) — it was left untouched`
      return this.inScope(empty)
    }
  }

  private inScope(contents: SecretsFile): SecretsFile {
    if (this.scope === 'global')
      return { ...contents, telegram: {}, ddns: {}, ddnsKdf: null, serverEnv: {}, jobEnv: {} }
    if (this.scope === 'workspace')
      return { ...contents, accounts: [], password: null, apiToken: null, apiTokens: [], backupPassword: undefined }
    return contents
  }

  /**
   * Runs one read-modify-write on what is on disk now. The panel and the CLI write the same file, and
   * a write built on an older read would bring back a credential the other had just replaced.
   */
  private exclusive<T>(work: () => T, waitMs = 2000): T {
    if (this.writing)
      return work()
    const lock = waitForStateLock(path.dirname(this.file), 'secrets.lock', 'write secrets', waitMs)
    if (lock === null)
      throw new Error(`another process is writing ${this.file} — try again in a moment`)
    this.writing = true
    this.cache = null
    try {
      return work()
    }
    finally {
      this.writing = false
      lock.release()
    }
  }

  private save(contents: SecretsFile): void {
    // Refuse to write over a file this store could not parse, or the first write would wipe it.
    if (this.configError !== null)
      throw new Error(`refusing to write ${this.file}: ${this.error}`)

    const sealed = this.sealStored(this.inScope(contents))
    const { extra, ...known } = sealed
    writeFileAtomic(this.file, `${JSON.stringify({ ...known, ...extra }, null, 2)}\n`, { mode: 0o600 })
    this.cache = sealed
  }

  /** Any write seals the entries still sitting in the clear, so the file never keeps both. */
  private sealStored(contents: SecretsFile): SecretsFile {
    const plain = Object.entries(contents.ddns)
      .filter((entry): entry is [string, PlainDdnsRecord] => isPlainDdns(entry[1]))
    if (plain.length === 0)
      return contents

    // Warned on write, so a panel with no DDNS accounts stays quiet.
    if (this.usingDefaultDdnsSecret && !this.warnedDefaultSecret) {
      this.warnedDefaultSecret = true
      logger.warn(`ddns: credentials are sealed under the built-in key — set HHOSTED_DDNS_SECRET to protect them if this state directory is ever copied or committed (docs/DDNS.md)`)
    }

    const kdf = contents.ddnsKdf ?? newDdnsKdf()
    const key = this.ddnsKey(kdf)
    const ddns = { ...contents.ddns }
    for (const [accountId, record] of plain)
      ddns[accountId] = sealDdns(accountId, { provider: record.provider, values: record.values }, key)
    return { ...contents, ddns, ddnsKdf: kdf }
  }
}
