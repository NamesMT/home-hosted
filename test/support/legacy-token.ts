import { hashApiToken } from '#src/config/secrets'

/** An API token as releases before 0.15 stored it, for the upgrade tests. */
export function legacyTokenRecord(token: string, updatedAt = Date.now()): { algo: 'sha256', hash: string, hint: string, updatedAt: number } {
  return { algo: 'sha256', hash: hashApiToken(token), hint: token.slice(0, 8), updatedAt }
}
