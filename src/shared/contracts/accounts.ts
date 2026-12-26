/** Accounts: one credential that signs in to the panel and authenticates the API. */
import { type } from 'arktype'
import { TEMPORARY_ACCESS_MAX_MINUTES } from '#src/shared/api-scopes'
import { lazy } from '#src/shared/lazy'

/** Must match `API_TOKEN_SCOPES` (`#src/config/secrets`), which the guard reads; `test/shared/contracts.test.ts` pins the two. */
export const apiTokenScopeSchema = lazy(() => type.enumerated('read', 'logs', 'lifecycle', 'config', 'proxy', 'apps', 'admin'))

/** Signing in takes an id and a secret; the lengths are sanity caps, not policy. */
export const loginSchema = lazy(() => type({
  id: '1 <= string <= 64',
  secret: '1 <= string <= 512',
  /** From the authenticator app, or a recovery code; asked for with `SECOND_STEP_REQUIRED`. */
  code: '1 <= string <= 64?',
}).onUndeclaredKey('reject'))
export type LoginRequest = typeof loginSchema.infer

/** Any non-empty secret is allowed; only a sanity cap on the length. */
export const passwordValueSchema = lazy(() => type('1 <= string <= 512'))

/** Changing your own secret, proving the current one. */
export const accountSecretSchema = lazy(() => type({
  currentSecret: passwordValueSchema,
  newSecret: passwordValueSchema,
}).onUndeclaredKey('reject'))
export type AccountSecretRequest = typeof accountSecretSchema.infer

/** Starting two-step sign-in for the signed-in account. */
export const twoStepStartSchema = lazy(() => type({ currentSecret: passwordValueSchema }).onUndeclaredKey('reject'))

/** What the app needs, as text and as the `otpauth:` address a QR code holds. Nothing is on until a code confirms it. */
export const twoStepSetupSchema = lazy(() => type({ secret: 'string', uri: 'string' }))
export type TwoStepSetup = typeof twoStepSetupSchema.infer

export const twoStepConfirmSchema = lazy(() => type({ code: '1 <= string <= 64' }).onUndeclaredKey('reject'))

/** Shown once; each opens the account one time without the app. */
export const recoveryCodesSchema = lazy(() => type({ recoveryCodes: 'string[]' }))

export const twoStepEndSchema = lazy(() => type({ currentSecret: passwordValueSchema, code: '1 <= string <= 64' }).onUndeclaredKey('reject'))

export const accountViewSchema = lazy(() => type({
  'id': 'string',
  'label': 'string',
  'scopes': apiTokenScopeSchema.array(),
  'workspaces?': 'string[]',
  /**
   * The server ids a credential may start, stop, restart or deploy and read the logs and usage of, inside the workspaces it may use.
   * Absent means every server; present and empty means none — a credential that may only diagnose.
   */
  'servers?': 'string[]',
  /** Extra scopes held until `until` (ms); absent when there are none, and once they ended. */
  'temporary?': { scopes: apiTokenScopeSchema.array(), until: 'number' },
  /** Signing in also takes a code, and the bearer credential is refused; absent when off. */
  'twoStep?': 'boolean',
  'enabled': 'boolean',
  'isDefault': 'boolean',
  /** Advisory length flag recorded at hashing time. */
  'short': 'boolean',
  'createdAt': 'number',
  'updatedAt': 'number',
  'lastUsedAt?': 'number',
}).onDeepUndeclaredKey('ignore'))
export type AccountView = typeof accountViewSchema.infer

/** One scope; `workspaceLimited` is `false` for a scope a workspace limit cannot narrow (`proxy`, `admin`). */
export const scopeInfoSchema = lazy(() => type({
  scope: apiTokenScopeSchema,
  workspaceLimited: 'boolean',
}))

export const accountListSchema = lazy(() => type({
  'accounts': accountViewSchema.array(),
  /** Optional for an older panel. */
  'scopes?': scopeInfoSchema.array(),
}))

export const accountIdBodySchema = lazy(() => type({ account: accountViewSchema }))

/** Absent `secret` means the panel generates one and shows it once. */
export const accountCreateSchema = lazy(() => type({
  'id': '1 <= string <= 64',
  'label?': '1 <= string <= 120',
  'scopes': apiTokenScopeSchema.array().atLeastLength(1),
  'workspaces?': 'string[]',
  'servers?': 'string[]',
  'secret?': passwordValueSchema,
}).onUndeclaredKey('reject'))
export type AccountCreateRequest = typeof accountCreateSchema.infer

/** Ids are immutable. */
export const accountPatchSchema = lazy(() => type({
  'label?': '1 <= string <= 120',
  'scopes?': apiTokenScopeSchema.array().atLeastLength(1),
  'workspaces?': type('string[]').or(type('null')),
  /** `null` clears the narrowing (every server is allowed again); `[]` allows none. */
  'servers?': type('string[]').or(type('null')),
  'enabled?': 'boolean',
  /** Extra scopes for a while, replacing any still running; `null` ends them now. */
  'temporary?': type({
    scopes: apiTokenScopeSchema.array().atLeastLength(1),
    minutes: type('number.integer').atLeast(1).atMost(TEMPORARY_ACCESS_MAX_MINUTES),
  }).onUndeclaredKey('reject').or(type('null')),
}).onUndeclaredKey('reject'))
export type AccountPatchRequest = typeof accountPatchSchema.infer

/** The create answer: the account, and its secret **once**. */
export const accountCreatedBodySchema = lazy(() => type({
  account: accountViewSchema,
  secret: 'string',
}))
