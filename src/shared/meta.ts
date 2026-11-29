import type { AuthIdentity } from '#src/services/auth'
import type { CredentialKind, CredentialView } from './contracts'

/** Which credential answered, and what each kind is refused — shared by `/api/session` and `/api/meta`. */

/**
 * The moves that would let a stolen API token replace the panel's owner; each is a `SESSION_REQUIRED`
 * refusal in `src/api/`. A token is still **full admin** — never describe this list as less authority.
 */
const REFUSED_TO_TOKEN: readonly string[] = [
  'password.clear',
  'password.first',
  'auth.disable',
  'token.generate',
  'token.revoke',
  'ui.install',
  'restore.credentials',
]

/** A session, and this machine with auth unarmed, are refused nothing: the CLI can do all of it anyway. */
export function credentialRefusals(kind: CredentialKind): string[] {
  return kind === 'token' ? [...REFUSED_TO_TOKEN] : []
}

/** `local` is auth unarmed and a loopback peer, admitted only because the caller is this machine. */
export function credentialOf(identity: AuthIdentity, apiTokenHint: string | null): CredentialView {
  if (identity.method === 'cookie')
    return { kind: 'session' }
  if (identity.method === 'token') {
    // The readable head is the fallback for a token migrated from the single pre-0.14 one.
    const name = identity.account?.label ?? apiTokenHint
    return name === null || name === undefined ? { kind: 'token' } : { kind: 'token', name }
  }
  return { kind: 'local' }
}
