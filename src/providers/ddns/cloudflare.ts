import type { DdnsChallengeResult, DdnsContext, DdnsProvider, DdnsRecord, DdnsResult } from '#src/providers/ddns/types'
import { failed, missingFields, succeeded } from '#src/providers/ddns/types'
import { errorMessage } from '#src/shared/error-message'

const API = 'https://api.cloudflare.com/client/v4'

interface CloudflareZone { id: string, name: string }
interface CloudflareRecord { id: string, content: string, ttl: number, proxied: boolean }
interface CloudflareEnvelope<T> { success: boolean, result: T, result_info?: { total_pages?: number }, errors?: Array<{ code: number, message: string }> }

function authHeaders(credentials: Record<string, string>): Record<string, string> | null {
  const token = (credentials.apiToken ?? '').trim()
  if (token.length > 0)
    return { Authorization: `Bearer ${token}` }
  const email = (credentials.email ?? '').trim()
  const key = (credentials.apiKey ?? '').trim()
  if (email.length > 0 && key.length > 0)
    return { 'X-Auth-Email': email, 'X-Auth-Key': key }
  return null
}

/** Cloudflare answers these for a bad token, a forbidden zone or a malformed record: retrying cannot help. */
const PERMANENT_STATUS: ReadonlySet<number> = new Set([400, 401, 403])

/** A failure raised before the record write, carrying whether trying again could help. */
class CloudflareFailure extends Error {
  constructor(message: string, readonly permanent: boolean) {
    super(message)
  }
}

async function call<T>(
  path: string,
  headers: Record<string, string>,
  context: DdnsContext,
  init: RequestInit = {},
): Promise<{ data: CloudflareEnvelope<T> | null, status: number, error: string | null, permanent: boolean }> {
  try {
    const response = await context.fetch(`${API}${path}`, {
      ...init,
      headers: { ...headers, 'Content-Type': 'application/json', ...(init.headers ?? {}) },
      signal: context.signal,
    })
    const text = await response.text()
    let parsed: CloudflareEnvelope<T>
    try {
      parsed = JSON.parse(text) as CloudflareEnvelope<T>
    }
    catch {
      return { data: null, status: response.status, error: `cloudflare answered ${response.status}: ${text.slice(0, 200)}`, permanent: PERMANENT_STATUS.has(response.status) }
    }
    if (!response.ok || parsed.success !== true) {
      const detail = (parsed.errors ?? []).map(entry => `${entry.code} ${entry.message}`).join('; ')
      return {
        data: parsed,
        status: response.status,
        error: detail.length > 0 ? detail : `HTTP ${response.status}`,
        permanent: PERMANENT_STATUS.has(response.status),
      }
    }
    return { data: parsed, status: response.status, error: null, permanent: false }
  }
  catch (error) {
    // A transport failure is worth retrying; only the provider answering "no" is not.
    return { data: null, status: 0, error: errorMessage(error), permanent: false }
  }
}

/**
 * Walks the host's parents through `GET /zones?name=`; the id is cached. A cached id is confirmed
 * before use, so a stale one (zone deleted, token swapped) falls back to the walk.
 */
async function resolveZone(
  host: string,
  headers: Record<string, string>,
  context: DdnsContext,
  cached: string | undefined,
): Promise<CloudflareZone | null> {
  if (cached !== undefined) {
    const confirmed = await call<CloudflareZone>(`/zones/${cached}`, headers, context)
    if (confirmed.error === null && confirmed.data !== null)
      return { id: cached, name: host }
    // A network failure is not evidence the id is wrong.
    if (confirmed.status === 0)
      throw new CloudflareFailure(confirmed.error ?? 'could not reach Cloudflare', false)
  }

  const labels = host.split('.')
  for (let index = 0; index <= labels.length - 2; index++) {
    const candidate = labels.slice(index).join('.')
    const { data, error, permanent } = await call<CloudflareZone[]>(`/zones?name=${encodeURIComponent(candidate)}&per_page=1`, headers, context)
    if (error !== null || data === null)
      throw new CloudflareFailure(error ?? 'could not look up the zone', permanent)
    const zone = data.result[0]
    if (zone !== undefined)
      return zone
  }
  return null
}

async function findRecord(
  zoneId: string,
  record: DdnsRecord,
  headers: Record<string, string>,
  context: DdnsContext,
  cached: string | undefined,
): Promise<{ record: CloudflareRecord | null, error: { message: string, permanent: boolean } | null }> {
  if (cached !== undefined) {
    const fetched = await call<CloudflareRecord>(`/zones/${zoneId}/dns_records/${cached}`, headers, context)
    if (fetched.error === null && fetched.data !== null)
      return { record: fetched.data.result, error: null }
    // A cached id the provider no longer knows is dropped; the list is the truth.
    if (fetched.status !== 404 && fetched.status !== 400)
      return { record: null, error: fetched.error === null ? null : { message: fetched.error, permanent: fetched.permanent } }
  }

  const listed = await call<CloudflareRecord[]>(
    `/zones/${zoneId}/dns_records?type=${record.type}&name=${encodeURIComponent(record.host)}&per_page=100`,
    headers,
    context,
  )
  if (listed.error !== null)
    return { record: null, error: { message: listed.error, permanent: listed.permanent } }
  const match = (listed.data?.result ?? []).find(entry => entry.id !== undefined)
  return { record: match ?? null, error: null }
}

export const cloudflareProvider: DdnsProvider = {
  id: 'cloudflare',
  label: 'Cloudflare',
  docsUrl: 'https://developers.cloudflare.com/api/resources/dns/subresources/records/',
  families: ['A', 'AAAA'],
  ttl: true,
  proxied: true,
  fields: [
    { key: 'apiToken', label: 'API token', hint: 'Zone → DNS → Edit (plus Zone → Zone → Read) for your zones. Preferred.', optional: true },
    { key: 'email', label: 'Account email', hint: 'Only for the legacy Global API Key.', optional: true },
    { key: 'apiKey', label: 'Global API key', hint: 'Legacy; prefer an API token.', optional: true },
  ],

  validate(credentials) {
    if (authHeaders(credentials ?? {}) !== null)
      return null
    return missingFields(credentials, ['apiToken'])
  },

  async update(record: DdnsRecord, context: DdnsContext): Promise<DdnsResult> {
    const headers = authHeaders(context.credentials)
    if (headers === null)
      return failed('cloudflare needs an API token (or the legacy email + global key)', true)

    try {
      const zone = await resolveZone(record.host, headers, context, record.cache?.zoneId)
      if (zone === null)
        return failed(`cloudflare does not have a zone for ${record.host}`, true)

      // A proxied record must be on automatic TTL; a TTL of 1 means automatic.
      const ttl = record.proxied ? 1 : record.ttl
      const found = await findRecord(zone.id, record, headers, context, record.cache?.recordId)
      if (found.error !== null)
        return failed(found.error.message, found.error.permanent)

      const existing = found.record
      if (existing !== null
        && existing.content === record.ip
        && existing.ttl === ttl
        && existing.proxied === record.proxied) {
        // Return the ids anyway, so the next real change skips the zone walk.
        return { ...succeeded(`already ${record.ip}`, false), cache: { zoneId: zone.id, recordId: existing.id } }
      }

      const cache = { zoneId: zone.id, recordId: existing?.id }
      const body = JSON.stringify({ type: record.type, name: record.host, content: record.ip, ttl, proxied: record.proxied })
      // PATCH merges, so a comment or tag somebody set by hand survives an update.
      const written = existing === null
        ? await call<CloudflareRecord>(`/zones/${zone.id}/dns_records`, headers, context, { method: 'POST', body })
        : await call<CloudflareRecord>(`/zones/${zone.id}/dns_records/${existing.id}`, headers, context, { method: 'PATCH', body })
      if (written.error !== null)
        return failed(written.error, written.permanent)

      return { ...succeeded(`set ${record.host} ${record.type} to ${record.ip}`, true), cache: { ...cache, recordId: written.data?.result?.id ?? existing?.id } }
    }
    catch (error) {
      // A classified failure keeps its verdict; anything else is treated as retryable.
      return failed(errorMessage(error), error instanceof CloudflareFailure ? error.permanent : false)
    }
  },

  /** One `_acme-challenge` TXT record, via per-record endpoints: nothing else in the zone is rewritten. */
  async challenge(record, context): Promise<DdnsChallengeResult> {
    const headers = authHeaders(context.credentials)
    if (headers === null)
      return { ok: false, message: 'cloudflare needs an API token (or the legacy email + global key)' }

    try {
      const zone = await resolveZone(record.fqdn, headers, context, undefined)
      if (zone === null)
        return { ok: false, message: `cloudflare does not have a zone for ${record.fqdn}` }

      // Every TXT at this name: only one carrying this value counts, since ACME checks the value.
      const listed = await call<CloudflareRecord[]>(
        `/zones/${zone.id}/dns_records?type=TXT&name=${encodeURIComponent(record.fqdn)}&per_page=100`,
        headers,
        context,
      )
      if (listed.error !== null)
        return { ok: false, message: listed.error }
      const matches = (listed.data?.result ?? []).filter(entry => entry.id !== undefined)
      const ours = matches.filter(entry => entry.content === record.value)

      if (record.action === 'present') {
        if (ours.length > 0)
          return { ok: true, message: `${record.fqdn} already carries this value` }
        // Another TXT at the same name is left alone. TTL 1 is Cloudflare's "automatic".
        const written = await call<CloudflareRecord>(`/zones/${zone.id}/dns_records`, headers, context, {
          method: 'POST',
          body: JSON.stringify({ type: 'TXT', name: record.fqdn, content: record.value, ttl: 1 }),
        })
        if (written.error !== null)
          return { ok: false, message: written.error }
        return { ok: true, message: `wrote the TXT record for ${record.fqdn}` }
      }

      // Only the records carrying this value: other challenges and TXT records survive.
      for (const entry of ours) {
        const removed = await call<unknown>(`/zones/${zone.id}/dns_records/${entry.id}`, headers, context, { method: 'DELETE' })
        // Already gone is the state we wanted: a retry must not fail on it.
        if (removed.error !== null && removed.status !== 404)
          return { ok: false, message: removed.error }
      }
      if (ours.length === 0)
        return { ok: true, message: `${record.fqdn} had no challenge record to remove` }
      return { ok: true, message: `removed the TXT record for ${record.fqdn}` }
    }
    catch (error) {
      return { ok: false, message: errorMessage(error) }
    }
  },
}
