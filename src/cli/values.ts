/** Flag values several commands read the same way. Each refuses in its own words. */
import { API_TOKEN_SCOPES } from '#src/shared/api-scopes'

/** `a, b,,c` as its non-empty parts. */
export function commaList(raw: string): string[] {
  return raw.split(',').map(part => part.trim()).filter(part => part.length > 0)
}

/** A port typed in full as decimal digits (`parseInt` would read `1e3` as 1), or `null`. */
export function decimalPort(raw: string): number | null {
  const text = raw.trim()
  const port = /^\d+$/.test(text) ? Number(text) : 0
  return port >= 1 && port <= 65_535 ? port : null
}

/** `--scope` as a list without repeats, or why it is refused. An empty one never means "every scope". */
export function scopeList(raw: unknown): string[] | { error: string } {
  const scopes = [...new Set(typeof raw === 'string' ? commaList(raw) : [])]
  if (scopes.length === 0)
    return { error: '--scope needs at least one scope, for example `--scope read`' }
  const unknown = scopes.filter(scope => !(API_TOKEN_SCOPES as readonly string[]).includes(scope))
  if (unknown.length > 0)
    return { error: `unknown scope${unknown.length === 1 ? '' : 's'}: ${unknown.join(', ')} — expected any of ${API_TOKEN_SCOPES.join(', ')}` }
  return scopes
}
