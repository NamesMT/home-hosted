import type { AnnounceOutcome, NotificationEvent } from '#src/services/notifications'
import type { ServedCertificate } from '#src/services/proxy-certificates/certificates'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CertificateAlerts, panelCertificate } from '#src/services/certificate-alerts'

const HOUR = 60 * 60_000
const DAY = 24 * HOUR
let dir = ''
let events: NotificationEvent[] = []
let served = new Map<string, ServedCertificate | null>()
let outcome: AnnounceOutcome = 'sent'

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ['Date'] })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-cert-alerts-'))
  events = []
  served = new Map()
  outcome = 'sent'
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A panel start: the same record, nothing in memory. */
function start(): CertificateAlerts {
  return new CertificateAlerts({
    file: path.join(dir, 'certificates.json'),
    served: () => served,
    announce: async (event) => {
      events.push(event)
      return outcome
    },
  })
}

function certificate(source: ServedCertificate['source'], id: string, leftMs: number, lifetimeMs = 90 * DAY): ServedCertificate {
  return { id, source, notAfter: Date.now() + leftMs, lifetimeMs, failure: null }
}

/** Ticks every ten minutes, as the check does. */
async function pass(alerts: CertificateAlerts, ms: number): Promise<void> {
  const end = Date.now() + ms
  while (Date.now() < end) {
    vi.setSystemTime(Math.min(end, Date.now() + 10 * 60_000))
    await alerts.tick()
  }
}

function reasons(): string[] {
  return events.map(event => event.reason)
}

describe('certificate alerts', () => {
  it('sends one message for one certificate on several routes, and one when it is replaced, across restarts', async () => {
    const pair = certificate('uploaded', 'uploaded:shop', 15 * DAY)
    served = new Map([['shop.example.com', pair], ['www.example.com', pair]])
    let alerts = start()
    await alerts.tick()
    expect(events, 'fifteen days is not yet news').toEqual([])

    await pass(alerts, 2 * DAY)
    expect(reasons()).toEqual(['certificate-expiring'])
    expect(events[0]!.detail).toContain('shop.example.com, www.example.com: expires in 13 d')
    expect(events[0]!.detail).toContain('Reverse Proxy page')

    alerts = start()
    await pass(alerts, 14 * DAY)
    expect(events, 'nor do a restart and the expiry itself repeat it').toHaveLength(1)

    alerts = start()
    const renewed = certificate('uploaded', 'uploaded:other', 90 * DAY)
    served = new Map([['shop.example.com', renewed], ['www.example.com', renewed]])
    await pass(alerts, HOUR)
    expect(reasons()).toEqual(['certificate-expiring', 'certificate-renewed'])
    expect(events[1]!.detail).toBe('renewed: shop.example.com, www.example.com')
  })

  it('stays quiet through a normal renewal of any lifetime', async () => {
    const alerts = start()
    for (const lifetime of [90 * DAY, 45 * DAY, 6 * DAY, 12 * HOUR]) {
      served = new Map([['a.example.com', certificate('engine', 'engine:a.example.com', lifetime, lifetime)]])
      // The engine renews with a third left, on a check some minutes later.
      await pass(alerts, lifetime * 0.68)
    }
    expect(events).toEqual([])
  })

  it('gives an engine that was off an hour to renew, then says why it did not', async () => {
    const overdue = { ...certificate('engine', 'engine:a.example.com', 5 * DAY), failure: 'HTTP 403 unauthorized' }
    served = new Map([['a.example.com', overdue]])
    const alerts = start()
    await alerts.tick()
    await pass(alerts, 50 * 60_000)
    expect(events).toEqual([])
    await pass(alerts, 20 * 60_000)
    expect(reasons()).toEqual(['certificate-expiring'])
    expect(events[0]!.detail).toContain('automatic renewal is not working: HTTP 403 unauthorized')
  })

  it('says nothing when the engine renews within that hour', async () => {
    served = new Map([['a.example.com', certificate('engine', 'engine:a.example.com', -DAY)]])
    const alerts = start()
    await alerts.tick()
    served = new Map([['a.example.com', certificate('engine', 'engine:a.example.com', 90 * DAY)]])
    await pass(alerts, 3 * HOUR)
    expect(events).toEqual([])
  })

  it('says nothing about a name that never had a certificate', async () => {
    served = new Map([['a.example.com', null]])
    await pass(start(), 30 * DAY)
    expect(events).toEqual([])
  })

  it('does not call it renewed when the engine merely deleted the expired certificate', async () => {
    served = new Map([['a.example.com', certificate('engine', 'engine:a.example.com', DAY)]])
    const alerts = start()
    await pass(alerts, 2 * HOUR)
    served = new Map([['a.example.com', null]])
    await pass(alerts, 2 * HOUR)
    expect(reasons()).toEqual(['certificate-expiring'])
    served = new Map([['a.example.com', certificate('engine', 'engine:a.example.com', 90 * DAY)]])
    await pass(alerts, HOUR)
    expect(reasons()).toEqual(['certificate-expiring', 'certificate-renewed'])
  })

  it('closes the alert silently when no route needs the certificate any more', async () => {
    served = new Map([['a.example.com', certificate('uploaded', 'uploaded:a', DAY)]])
    const alerts = start()
    await alerts.tick()
    served = new Map()
    await pass(alerts, HOUR)
    expect(reasons()).toEqual(['certificate-expiring'])
  })

  it('puts certificates found together in one bounded message', async () => {
    served = new Map(Array.from({ length: 40 }, (_, index) => [`h${index}.example.com`, certificate('uploaded', `uploaded:${index}`, DAY)]))
    await start().tick()
    expect(events).toHaveLength(1)
    expect(events[0]!.detail).toContain('and 35 more')
    expect(events[0]!.detail.match(/Upload a renewed/g)).toHaveLength(1)
  })
})

describe('the panel\'s own pair', () => {
  it('is watched by its validity window, and absent when unreadable', () => {
    const status = { enabled: true, certPresent: true, subject: null, issuer: null, validFrom: '2026-01-01T00:00:00.000Z', validTo: '2026-01-11T00:00:00.000Z', daysRemaining: 10, fingerprint: null, keyMatches: true, error: null }
    expect(panelCertificate(status)).toMatchObject({ id: 'panel', source: 'panel', lifetimeMs: 10 * DAY })
    expect(panelCertificate({ ...status, validTo: null })).toBeNull()
  })
})
