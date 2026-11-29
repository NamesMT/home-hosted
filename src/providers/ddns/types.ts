import type { DdnsProviderField, DdnsRecordType } from '#src/shared/contracts'
import { Buffer } from 'node:buffer'

/** Provider ids the panel may have cached (a Cloudflare zone, a record), so the next pass skips lookups. */
export interface DdnsRecordCache {
  zoneId?: string
  recordId?: string
}

export interface DdnsRecord {
  host: string
  type: DdnsRecordType
  ip: string
  /** The registered domain, when pinned; providers that need a zone otherwise guess. */
  zone?: string
  /** Seconds; `1` is "automatic" where the provider supports it. */
  ttl: number
  proxied: boolean
  cache?: DdnsRecordCache
}

export type DdnsFetch = (input: string, init?: RequestInit) => Promise<Response>

export interface DdnsContext {
  credentials: Record<string, string>
  fetch: DdnsFetch
  signal?: AbortSignal
}

export interface DdnsResult {
  ok: boolean
  /** False when the provider already served exactly this address. */
  changed: boolean
  message: string
  error?: string
  /** The provider refused in a way retrying cannot fix (bad credentials, unknown host, abuse block). */
  permanent?: boolean
  cache?: DdnsRecordCache
}

export interface DdnsProvider {
  id: string
  label: string
  docsUrl: string
  families: DdnsRecordType[]
  fields: DdnsProviderField[]
  /** The provider honours a per-record TTL. */
  ttl: boolean
  /** The provider has a proxy/CDN flag (Cloudflare). */
  proxied: boolean
  /** Non-null when the stored credentials cannot drive this provider yet. */
  validate: (credentials: Record<string, string> | null) => string | null
  /** Keeps one address record current. Absent for a provider that only answers DNS-01 challenges. */
  update?: (record: DdnsRecord, context: DdnsContext) => Promise<DdnsResult>
  /** Present when these credentials can write the temporary `TXT` record of an ACME DNS-01 challenge. */
  challenge?: (record: DdnsChallengeRecord, context: DdnsContext) => Promise<DdnsChallengeResult>
}

/** One `_acme-challenge` TXT record, as the ACME server asked for it. */
export interface DdnsChallengeRecord {
  fqdn: string
  value: string
  action: 'present' | 'cleanup'
}

export interface DdnsChallengeResult {
  ok: boolean
  message: string
}

export function succeeded(message: string, changed: boolean): DdnsResult {
  return { ok: true, changed, message }
}

export function failed(error: string, permanent = false): DdnsResult {
  return { ok: false, changed: false, message: error, error, ...(permanent ? { permanent: true } : {}) }
}

/**
 * The result of a provider's write: a non-ok response is an error with its body, an ok one a change.
 * The message names the record.
 */
export async function wrote(response: Response, record: DdnsRecord): Promise<DdnsResult> {
  if (!response.ok) {
    /**
     * 401 and 403 are permanent: the same credential will be rejected again. A 429, 5xx or 404 may be
     * temporary and is retried.
     */
    const rejected = response.status === 401 || response.status === 403
    return failed(await errorText(response), rejected)
  }
  return succeeded(`set ${record.host} ${record.type} to ${record.ip}`, true)
}

export function missingFields(credentials: Record<string, string> | null, keys: string[]): string | null {
  const missing = keys.filter(key => (credentials?.[key] ?? '').trim().length === 0)
  return missing.length === 0 ? null : `set ${missing.join(', ')}`
}

export function basicAuth(user: string, password: string): string {
  return `Basic ${Buffer.from(`${user}:${password}`, 'utf8').toString('base64')}`
}

/** A provider error body is useful, but never worth throwing over. */
export async function errorText(response: Response, limit = 300): Promise<string> {
  try {
    const text = (await response.text()).replace(/\s+/g, ' ').trim()
    return text.length === 0 ? `HTTP ${response.status}` : `HTTP ${response.status}: ${text.slice(0, limit)}`
  }
  catch {
    return `HTTP ${response.status}`
  }
}

const NORMALIZE_DOTS = /\.$/

export function normalizeHost(host: string): string {
  return host.trim().toLowerCase().replace(NORMALIZE_DOTS, '')
}
