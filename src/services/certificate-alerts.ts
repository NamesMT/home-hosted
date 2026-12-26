import type { ServedCertificate } from '#src/services/proxy-certificates/certificates'
import type { AlertItem, StandingAlertsOptions } from '#src/services/standing-alerts'
import type { TlsStatus } from '#src/shared/contracts'
import { logger } from '#src/helpers/logger'
import { reasonLine, StandingAlerts } from '#src/services/standing-alerts'
import { errorMessage } from '#src/shared/error-message'

const HOUR_MS = 60 * 60_000
const DAY_MS = 24 * HOUR_MS
const CHECK_MS = 10 * 60_000
/** Two weeks to act. The engine renews with a third of the lifetime left (30 days of 90), so it has failed for two by then. */
const THRESHOLD_MS = 14 * DAY_MS
/** Short-lived certificates: half of what is left when the engine starts renewing. */
const THRESHOLD_SHARE = 1 / 6
/** An engine that was off (a machine back from a holiday) renews within minutes; only what stays is news. */
const RENEWAL_GRACE_MS = HOUR_MS
/** Keeps a message with many certificates inside a chat's size limit. */
const LISTED = 5

function shortList(entries: string[], separator = ', '): string {
  const unique = [...new Set(entries)]
  return unique.length <= LISTED ? unique.join(separator) : `${unique.slice(0, LISTED).join(separator)}${separator}and ${unique.length - LISTED} more`
}

export function expiresSoon(certificate: Pick<ServedCertificate, 'notAfter' | 'lifetimeMs'>, now: number): boolean {
  return certificate.notAfter - now < Math.min(THRESHOLD_MS, certificate.lifetimeMs * THRESHOLD_SHARE)
}

function when(notAfter: number, now: number): string {
  const left = Math.abs(notAfter - now)
  const span = left >= DAY_MS ? `${Math.floor(left / DAY_MS)} d` : `${Math.max(1, Math.floor(left / HOUR_MS))} h`
  return notAfter > now ? `expires in ${span}` : `expired ${span} ago`
}

/** The panel's own pair, or `null` when none can be read. */
export function panelCertificate(status: TlsStatus): ServedCertificate | null {
  if (status.validFrom === null || status.validTo === null)
    return null
  const notAfter = Date.parse(status.validTo)
  return { id: 'panel', source: 'panel', notAfter, lifetimeMs: notAfter - Date.parse(status.validFrom), failure: null }
}

function describe(certificate: ServedCertificate, names: string[], now: number): AlertItem {
  const start = `${shortList(names)}: ${when(certificate.notAfter, now)}`
  switch (certificate.source) {
    case 'engine':
      return {
        label: shortList(names),
        names,
        detail: reasonLine(`${start}, and automatic renewal is not working: ${certificate.failure ?? 'the engine log holds no recent reason'}`),
        hint: 'Check that the name points to this machine and that ports 80 and 443 (or the DNS-01 account) reach it; the Reverse Proxy page shows the engine log.',
      }
    case 'uploaded':
      return { label: shortList(names), names, detail: reasonLine(start), hint: 'Upload a renewed certificate on the Reverse Proxy page, under Uploaded certificates.' }
    case 'panel':
      return { label: shortList(names), names, detail: reasonLine(start), hint: 'Upload a renewed certificate for the panel under Global settings → TLS.' }
  }
}

/** One message per certificate that nears its end unrenewed, and one when its names are safe again. */
export class CertificateAlerts {
  private readonly alerts: StandingAlerts
  private checkedAt: number | null = null
  /** Certificates past the threshold at the last look, with when that was first seen and the names. */
  private readonly seen = new Map<string, { since: number, names: string[] }>()

  constructor(private readonly options: Pick<StandingAlertsOptions, 'file' | 'announce'> & {
    /** Each name that needs a certificate, with the one serving it; `null` while it has none. */
    served: () => Map<string, ServedCertificate | null>
  }) {
    this.alerts = new StandingAlerts({
      file: options.file,
      announce: options.announce,
      failed: items => ({
        serverId: 'certificate',
        label: 'Certificate',
        reason: 'certificate-expiring',
        detail: [shortList(items.map(item => item.detail), '\n'), ...new Set(items.flatMap(item => item.hint ?? []))].join('\n'),
      }),
      recovered: items => ({
        serverId: 'certificate',
        label: 'Certificate',
        reason: 'certificate-renewed',
        detail: `renewed: ${shortList(items.flatMap(item => item.names))}`,
      }),
    })
  }

  async tick(now = Date.now()): Promise<void> {
    if (this.checkedAt === null || Math.abs(now - this.checkedAt) >= CHECK_MS) {
      this.checkedAt = now
      try {
        this.check(this.options.served(), now)
      }
      catch (error) {
        logger.warn(`the certificate expiry check failed: ${errorMessage(error)}`)
      }
    }
    await this.alerts.tick(now)
  }

  private check(served: Map<string, ServedCertificate | null>, now: number): void {
    // Per certificate, not per route: several names on one certificate are one problem.
    const expiring = new Map<string, { certificate: ServedCertificate, names: string[] }>()
    for (const [name, certificate] of served) {
      if (certificate === null || !expiresSoon(certificate, now))
        continue
      const entry = expiring.get(certificate.id) ?? { certificate, names: [] }
      entry.names.push(name)
      expiring.set(certificate.id, entry)
    }

    for (const [id, { certificate, names }] of expiring) {
      const since = this.seen.get(id)?.since ?? now
      this.seen.set(id, { since, names })
      if (certificate.source !== 'engine' || now - since >= RENEWAL_GRACE_MS)
        this.alerts.set(id, describe(certificate, names, now))
    }

    for (const id of new Set([...this.seen.keys(), ...this.alerts.standing().keys()])) {
      if (!expiring.has(id))
        this.settle(id, served, now)
    }
  }

  /** What became of a certificate that no longer reads as expiring: renewed or replaced, gone, or merely not readable. */
  private settle(id: string, served: Map<string, ServedCertificate | null>, now: number): void {
    const names = (this.alerts.standing().get(id)?.names ?? this.seen.get(id)?.names ?? []).filter(name => served.has(name))
    if (names.length === 0) {
      this.alerts.forget(id)
      this.seen.delete(id)
      return
    }
    // The engine deletes a long-expired certificate, which is not a renewal.
    const safe = names.every((name) => {
      const certificate = served.get(name)
      return certificate !== null && certificate !== undefined && !expiresSoon(certificate, now)
    })
    if (!safe)
      return
    this.alerts.set(id, null)
    this.seen.delete(id)
  }
}
