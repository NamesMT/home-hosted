import type { AnnounceOutcome, NotificationEvent } from '#src/services/notifications'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BackupAlerts } from '#src/services/backup-alerts'
import { announceAll, reasonLine } from '#src/services/standing-alerts'

const MINUTE = 60_000
let dir = ''
let events: NotificationEvent[] = []
let outcome: AnnounceOutcome = 'sent'

beforeEach(() => {
  vi.useFakeTimers({ now: Date.UTC(2026, 0, 1), toFake: ['Date'] })
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-alerts-'))
  events = []
  outcome = 'sent'
})

afterEach(() => {
  vi.useRealTimers()
  fs.rmSync(dir, { recursive: true, force: true })
})

/** A panel start: the same record, nothing in memory. */
function start(): BackupAlerts {
  return new BackupAlerts({
    file: path.join(dir, '.alerts', 'backup.json'),
    announce: async (event) => {
      events.push(event)
      return outcome
    },
  })
}

function reasons(): string[] {
  return events.map(event => event.reason)
}

async function later(alerts: BackupAlerts, ms: number): Promise<void> {
  vi.setSystemTime(Date.now() + ms)
  await alerts.tick()
}

describe('scheduled backup alerts', () => {
  it('sends one failure and one recovery, across restarts', async () => {
    let alerts = start()
    alerts.report('archive', 'ENOSPC: no space left')
    await alerts.tick()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({ reason: 'backup-failed', label: 'Scheduled backup' })
    expect(events[0]!.detail).toContain('ENOSPC: no space left')
    expect(events[0]!.detail).toContain('Global settings → Backups')

    alerts.report('archive', 'another reason')
    await later(alerts, 24 * 60 * MINUTE)
    alerts = start()
    await alerts.tick()
    alerts.report('archive', 'ENOSPC: no space left')
    await alerts.tick()
    expect(reasons(), 'still failing after a restart is no news').toEqual(['backup-failed'])

    alerts = start()
    alerts.report('archive', null)
    await alerts.tick()
    alerts.report('archive', null)
    await later(alerts, MINUTE)
    expect(reasons()).toEqual(['backup-failed', 'backup-recovered'])

    alerts.report('archive', 'again')
    await alerts.tick()
    expect(reasons()).toEqual(['backup-failed', 'backup-recovered', 'backup-failed'])
  })

  it('says nothing about a schedule that works', async () => {
    const alerts = start()
    alerts.report('archive', null)
    await alerts.tick()
    expect(events).toEqual([])
  })

  it('retries a message that did not arrive, ever more slowly, and counts it once it did', async () => {
    outcome = 'failed'
    const alerts = start()
    alerts.report('archive', 'x')
    await alerts.tick()
    await later(alerts, MINUTE)
    expect(events, 'not every tick').toHaveLength(1)
    await later(alerts, 5 * MINUTE)
    expect(events).toHaveLength(2)
    await later(alerts, 5 * MINUTE)
    expect(events, 'the second wait is longer').toHaveLength(2)
    outcome = 'sent'
    await later(alerts, 5 * MINUTE)
    await later(alerts, 24 * 60 * MINUTE)
    expect(events).toHaveLength(3)
  })

  it('announces no recovery for a failure nobody was told about', async () => {
    outcome = 'unwanted'
    const alerts = start()
    alerts.report('archive', 'x')
    await alerts.tick()
    alerts.report('archive', null)
    outcome = 'sent'
    await later(alerts, 60 * MINUTE)
    expect(reasons()).toEqual(['backup-failed'])
  })

  it('tracks parts apart, so a good archive does not close a failed copy', async () => {
    const alerts = start()
    alerts.report('archive', null)
    alerts.report('copy to nas', 'timed out')
    await alerts.tick()
    expect(events[0]!.detail).toContain('copy to nas: timed out')
    alerts.report('archive', null)
    await alerts.tick()
    expect(events).toHaveLength(1)
    alerts.report('copy to nas', null)
    await alerts.tick()
    expect(reasons()).toEqual(['backup-failed', 'backup-recovered'])
  })

  it('closes the alert silently when the schedule is switched off', async () => {
    const alerts = start()
    alerts.report('archive', 'x')
    await alerts.tick()
    alerts.forget()
    await alerts.tick()
    expect(events).toHaveLength(1)
    const next = start()
    next.report('archive', 'x')
    await next.tick()
    expect(events, 'a schedule switched on again starts afresh').toHaveLength(2)
  })

  it('starts empty from a damaged record', async () => {
    fs.mkdirSync(path.join(dir, '.alerts'))
    fs.writeFileSync(path.join(dir, '.alerts', 'backup.json'), '{ "standing": { "archive": 3')
    const alerts = start()
    alerts.report('archive', 'x')
    await alerts.tick()
    expect(events).toHaveLength(1)
  })
})

describe('what leaves the machine', () => {
  it('is one line without URL credentials or query strings', () => {
    expect(reasonLine('PUT failed\n  https://me:pw@s3.test/b?X-Sig=abc (403)')).toBe('PUT failed https://***@s3.test/b?*** (403)')
    expect(reasonLine('x'.repeat(1000)).length).toBe(300)
  })

  it('counts as sent when any workspace delivered it', async () => {
    const notifier = (result: AnnounceOutcome) => ({ announce: async () => result })
    const event = {} as NotificationEvent
    expect(await announceAll([notifier('failed'), notifier('sent')], event)).toBe('sent')
    expect(await announceAll([notifier('failed'), notifier('unwanted')], event)).toBe('failed')
    expect(await announceAll([], event)).toBe('unwanted')
  })
})
