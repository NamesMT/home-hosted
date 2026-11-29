import type { DdnsChallengeRecord, DdnsChallengeResult, DdnsContext, DdnsProvider } from '#src/providers/ddns/types'
import { normalizeHost } from '#src/providers/ddns/types'
import { splitHost } from '#src/providers/ddns/zone'
import { errorMessage } from '#src/shared/error-message'

/**
 * Namecheap through its XML API, the only way to write a `TXT` record there. `setHosts` replaces the
 * whole record set, so a challenge is a read-modify-write of the zone — a separate provider with its
 * own credentials, so nobody reaches that by accident.
 */

const ENDPOINT = 'https://api.namecheap.com/xml.response'

/** The most host records one `setHosts` call can carry; a larger zone is refused rather than truncated. */
const RECORD_LIMIT = 150

const CHALLENGE_TTL = 60

export interface NamecheapRecord {
  name: string
  type: string
  address: string
  mxPref: string
  ttl: string
}

interface ApiReply {
  status: string
  errors: string[]
  body: string
}

const XML_ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: '\'' }

/** Values read back must be unescaped, or every rewrite would turn `a&b` into `a&amp;b`. */
function decodeXml(value: string): string {
  return value.replace(/&(#X?[0-9a-f]+|[a-z]+);/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(hex ? body.slice(2) : body.slice(1), hex ? 16 : 10)
      return Number.isInteger(code) && code >= 0 && code <= 0x10_FF_FF ? String.fromCodePoint(code) : whole
    }
    return XML_ENTITIES[body.toLowerCase()] ?? whole
  })
}

function attr(tagText: string, name: string): string {
  const match = new RegExp(`${name}="([^"]*)"`, 'i').exec(tagText)
  return decodeXml(match?.[1] ?? '').trim()
}

export function parseHosts(body: string): NamecheapRecord[] {
  const records: NamecheapRecord[] = []
  const pattern = /<Host\b([^>]*?)(?:\/>|>)/gi
  let match = pattern.exec(body)
  while (match !== null) {
    const attributes = match[1] ?? ''
    records.push({
      name: attr(attributes, 'Name'),
      type: attr(attributes, 'Type'),
      address: attr(attributes, 'Address'),
      mxPref: attr(attributes, 'MXPref') || '10',
      ttl: attr(attributes, 'TTL') || '1800',
    })
    match = pattern.exec(body)
  }
  return records
}

/** The errors a failed reply carries, as one sentence, from both `<Error Number>` and `<ErrN>` shapes. */
export function describeErrors(body: string): string {
  const errors: string[] = []
  // The number is kept: `docs/DDNS.md` names codes such as 1017105.
  const numbered = /<Error[^>]*\sNumber\s*=\s*"([^"]*)"[^>]*>([\s\S]*?)<\/Error>/gi
  for (const match of body.matchAll(numbered)) {
    const text = (match[2] ?? '').trim()
    if (text.length === 0)
      continue
    const code = (match[1] ?? '').trim()
    errors.push(code.length > 0 && !text.includes(code) ? `${text} (error ${code})` : text)
  }
  const pattern = /<Err\d+>([\s\S]*?)<\/Err\d+>/gi
  for (const match of body.matchAll(pattern)) {
    const text = (match[1] ?? '').trim()
    if (text.length > 0 && !errors.some(existing => existing.includes(text)))
      errors.push(text)
  }
  return errors.length > 0 ? errors.join('; ') : 'the API refused the request'
}

function credentials(store: Record<string, string>): { apiUser: string, apiKey: string, userName: string, clientIp: string } | null {
  const apiUser = (store.apiUser ?? '').trim()
  const apiKey = (store.apiKey ?? '').trim()
  const userName = (store.userName ?? '').trim() || apiUser
  const clientIp = (store.clientIp ?? '').trim()
  if (apiUser.length === 0 || apiKey.length === 0 || clientIp.length === 0)
    return null
  return { apiUser, apiKey, userName, clientIp }
}

/** The numeric codes from `<Error Number="…">` elements (e.g. `1011102`, invalid API key). */
export function errorCodes(body: string): string[] {
  return [...body.matchAll(/<Error[^>]*\sNumber\s*=\s*"([^"]*)"/gi)].map(match => (match[1] ?? '').trim()).filter(code => code.length > 0)
}

/** One XML call. Namecheap answers HTTP 200 whatever happened, so the body decides. */
async function call(command: string, params: Record<string, string>, context: DdnsContext): Promise<ApiReply | CallFailure> {
  const auth = credentials(context.credentials)
  if (auth === null)
    return { message: 'namecheap needs the API user, the API key and the whitelisted client IP', codes: [] }

  const query = new URLSearchParams({
    ApiUser: auth.apiUser,
    ApiKey: auth.apiKey,
    UserName: auth.userName,
    ClientIp: auth.clientIp,
    Command: command,
    ...params,
  })

  try {
    const response = await context.fetch(`${ENDPOINT}?${query.toString()}`, { signal: context.signal })
    const body = await response.text()
    if (!response.ok && !body.includes('<ApiResponse'))
      return { message: `namecheap answered HTTP ${response.status}`, codes: [] }
    const status = /<ApiResponse[^>]*Status="([^"]*)"/i.exec(body)?.[1] ?? ''
    if (status.toUpperCase() !== 'OK')
      return { message: describeErrors(body), codes: errorCodes(body) }
    return { status, errors: [], body }
  }
  catch (error) {
    return { message: errorMessage(error), codes: [] }
  }
}

function apexParts(zone: string): { SLD: string, TLD: string } {
  const apex = normalizeHost(zone)
  const dot = apex.indexOf('.')
  if (dot < 0)
    return { SLD: apex, TLD: '' }
  return { SLD: apex.slice(0, dot), TLD: apex.slice(dot + 1) }
}

interface CallFailure {
  message: string
  codes: string[]
}

const isFailure = (reply: unknown): reply is CallFailure => typeof reply === 'object' && reply !== null && 'message' in reply

/**
 * A failed call as a result, carrying Namecheap's number in the sentence. No `permanent`: this
 * provider is DNS-01 only, and `acme-challenge.ts` never reads one.
 */
function refuse(failure: CallFailure): DdnsChallengeResult {
  return { ok: false, message: failure.message }
}

async function readHosts(zone: string, context: DdnsContext): Promise<{ records: NamecheapRecord[] } | CallFailure> {
  const reply = await call('namecheap.domains.dns.getHosts', { ...apexParts(zone) }, context)
  if (isFailure(reply))
    return reply
  return { records: parseHosts(reply.body) }
}

async function writeHosts(zone: string, records: NamecheapRecord[], context: DdnsContext): Promise<CallFailure | null> {
  const params: Record<string, string> = { ...apexParts(zone) }
  records.forEach((record, index) => {
    const at = index + 1
    params[`HostName${at}`] = record.name
    params[`RecordType${at}`] = record.type
    params[`Address${at}`] = record.address
    params[`TTL${at}`] = record.ttl
    // Sending MXPref back unchanged keeps an MX record's preference from being reset.
    params[`MXPref${at}`] = record.mxPref
  })

  const reply = await call('namecheap.domains.dns.setHosts', params, context)
  return isFailure(reply) ? reply : null
}

function challengeName(fqdn: string, zone: string): string {
  const normalized = normalizeHost(fqdn)
  const apex = normalizeHost(zone)
  if (normalized === apex)
    return '@'
  return normalized.endsWith(`.${apex}`) ? normalized.slice(0, -(apex.length + 1)) : normalized
}

export const namecheapApiProvider: DdnsProvider = {
  id: 'namecheap-api',
  label: 'Namecheap (API)',
  docsUrl: 'https://www.namecheap.com/support/api/methods/domains-dns/set-hosts/',
  // DNS-01 only: address updates belong to the Dynamic DNS provider.
  families: ['A'],
  ttl: true,
  proxied: false,
  fields: [
    { key: 'apiUser', label: 'API user', hint: 'Dashboard → Profile → Tools → Namecheap API Access. Usually your account name.', optional: false },
    { key: 'apiKey', label: 'API key', hint: 'Shown once when API access is enabled.', optional: false },
    { key: 'userName', label: 'User name', hint: 'Leave empty unless the API user differs from the account.', optional: true },
    { key: 'clientIp', label: 'Whitelisted IP', hint: 'The public IPv4 this panel calls from. It must be whitelisted under API Access, and error 1017105 means it is not.', optional: false },
  ],

  validate(store) {
    if (credentials(store ?? {}) !== null)
      return null
    const missing = ['apiUser', 'apiKey', 'clientIp'].filter(key => (store?.[key] ?? '').trim().length === 0)
    return missing.length === 0 ? null : `set ${missing.join(', ')}`
  },

  /** `setHosts` replaces everything, so this is a read-modify-write of the whole zone. */
  async challenge(record: DdnsChallengeRecord, context: DdnsContext): Promise<DdnsChallengeResult> {
    const { zone } = splitHost(record.fqdn)
    const read = await readHosts(zone, context)
    if (isFailure(read))
      return refuse(read)

    const hosts = read.records
    const name = challengeName(record.fqdn, zone)
    const isChallenge = (host: NamecheapRecord) => host.type.toUpperCase() === 'TXT' && host.name.toLowerCase() === name.toLowerCase()
    // Scoped by value, not just name: another challenge for the same host (or someone's TXT) must survive.
    const isOurs = (host: NamecheapRecord) => isChallenge(host) && host.address === record.value

    if (record.action === 'present') {
      if (hosts.some(isOurs))
        return { ok: true, message: `${record.fqdn} already carries this value` }
      if (hosts.length >= RECORD_LIMIT) {
        return {
          ok: false,
          message: `namecheap's setHosts takes at most ${RECORD_LIMIT} host records per call and ${zone} has ${hosts.length}, so the panel cannot rewrite this zone to add a challenge record`,
        }
      }
      const failure = await writeHosts(zone, [...hosts, {
        name,
        type: 'TXT',
        address: record.value,
        mxPref: '10',
        ttl: String(CHALLENGE_TTL),
      }], context)
      if (failure !== null)
        return refuse(failure)
      return { ok: true, message: `added a TXT record for ${record.fqdn} (rewrote ${hosts.length} others)` }
    }

    const kept = hosts.filter(host => !isOurs(host))
    if (kept.length === hosts.length)
      return { ok: true, message: `${record.fqdn} had no challenge record to remove` }
    const failure = await writeHosts(zone, kept, context)
    if (failure !== null)
      return refuse(failure)
    return { ok: true, message: `removed the TXT record for ${record.fqdn} (rewrote ${kept.length} others)` }
  },
}
