import type { AccountRecord } from '#src/config/secrets'
import type { AuditRecord } from '#src/services/audit-log'
import type { AnnounceOutcome, NotificationEvent } from '#src/services/notifications'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { networkOf } from '#src/helpers/network-of'
import { AccessAlerts } from '#src/services/access-alerts'
import { controlSchema, proxyConfigSchema } from '#src/shared/contracts'

const START = Date.UTC(2026, 0, 1)
let dir = ''
let now = START
let events: NotificationEvent[] = []
let outcome: AnnounceOutcome = 'sent'
let accounts: AccountRecord[] = []
let audit: AuditRecord[] = []
let readable = true
let control = controlSchema.assert({})
let proxy = proxyConfigSchema.assert({})

function account(id: string, extra: Partial<AccountRecord> = {}): AccountRecord {
  return { id, label: id, algo: 'sha256', hash: `hash-of-${id}`, scopes: ['read'], enabled: true, createdAt: 1, updatedAt: 1, ...extra }
}

function start(): AccessAlerts {
  return new AccessAlerts({
    file: path.join(dir, 'access.json'),
    announce: async (event) => {
      events.push(event)
      return outcome
    },
    current: () => readable ? { accounts, control, proxy } : null,
    recentChanges: () => audit,
  })
}

async function pass(alerts: AccessAlerts, seconds = 15): Promise<void> {
  for (let step = 0; step < seconds; step += 5) await alerts.tick(now += 5000)
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-access-alerts-'))
  now = START
  events = []
  outcome = 'sent'
  accounts = [account('owner', { scopes: ['admin'] })]
  audit = []
  readable = true
  control = controlSchema.assert({})
  proxy = proxyConfigSchema.assert({})
})

afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

describe('access alerts', () => {
  it('takes what it first sees as the starting point, and stays silent while nothing changes', async () => {
    await pass(start())
    accounts = [{ ...accounts[0]!, lastUsedAt: 5, updatedAt: 9, label: 'renamed' }]
    await pass(start())
    expect(events).toEqual([])
  })

  it('names what changed and who asked, in one message', async () => {
    const alerts = start()
    await pass(alerts)
    accounts = [
      { ...accounts[0]!, hash: 'another' },
      account('bot', { scopes: ['read', 'config'], temporary: { scopes: ['admin'], until: now + 3_600_000 } }),
    ]
    await alerts.tick(now += 5000)
    control = controlSchema.assert({ host: 'lan', auth: { enabled: false } })
    proxy = proxyConfigSchema.assert({ enabled: true, routes: [{ id: 'shop', host: 'shop.example.com', target: 'external', url: 'http://user:hunter2@10.0.0.5:80' }] })
    audit = [
      { at: new Date(now).toISOString(), actor: 'user', via: 'ui', account: 'owner', action: 'PATCH /api/proxy', outcome: 'ok' },
      { at: new Date(now).toISOString(), actor: 'agent', via: 'api', account: 'other', action: 'POST /api/servers/:id/start', outcome: 'ok' },
      { at: new Date(START - 60_000).toISOString(), actor: 'user', via: 'cli', action: 'cli account edit', outcome: 'ok' },
    ]
    await pass(alerts)

    expect(events).toHaveLength(1)
    const { detail } = events[0]!
    expect(detail).toContain('account "owner" has a new secret')
    expect(detail).toContain('account "bot" was created with read, config, and temporary admin until 2026-')
    expect(detail).toMatch(/panel address bind: "?local"? → "?lan"?/)
    expect(detail).toContain('panel sign-in enabled: true → false')
    expect(detail).toContain('proxy route "shop" was added: shop.example.com to http://***@10.0.0.5:80')
    expect(detail).toContain('asked for by owner (ui)\n')
    expect(detail).not.toMatch(/hunter2|another|hash-of/)
    expect(fs.readFileSync(path.join(dir, 'access.json'), 'utf8')).not.toContain('hash-of')
  })

  it('does not name a request from before the last quiet look', async () => {
    const alerts = start()
    await pass(alerts)
    audit = [{ at: new Date(now).toISOString(), actor: 'user', via: 'ui', account: 'alice', action: 'PATCH /api/settings/workspace', outcome: 'ok', durationMs: 5 }]
    await pass(alerts, 60)
    proxy = proxyConfigSchema.assert({ enabled: true })
    await pass(alerts)
    expect(events[0]!.detail).toContain('reverse proxy enabled: false → true')
    expect(events[0]!.detail).not.toContain('alice')
  })

  it('announces temporary access once, and not its natural end', async () => {
    const alerts = start()
    await pass(alerts)
    const until = now + 60_000
    accounts = [account('owner', { scopes: ['admin'] }), account('bot', { temporary: { scopes: ['admin'], until } })]
    await pass(alerts)
    accounts = [accounts[0]!, account('bot', { temporary: { scopes: ['admin'], until: until + 60_000 } })]
    await pass(alerts)
    expect(events.at(-1)!.detail).toContain('account "bot" has temporary admin until 2026-')
    now = until + 120_000
    accounts = [accounts[0]!, account('bot')]
    await pass(alerts)
    expect(events).toHaveLength(2)
  })

  it('notices what changed while the panel was off, but not an unreadable file', async () => {
    await pass(start())
    accounts = [...accounts, account('intruder', { scopes: ['admin'] })]
    readable = false
    const alerts = start()
    await pass(alerts)
    expect(events).toEqual([])
    readable = true
    await pass(alerts)
    expect(events[0]!.detail).toContain('account "intruder" was created with admin')
  })

  it('tells of an account used from a new network once, across restarts', async () => {
    const alerts = start()
    await pass(alerts)
    const own = Object.values(os.networkInterfaces()).flat().map(entry => entry!.address)
    for (const ip of [null, ...own, '127.0.0.1', '::1', '203.0.113.7', '203.0.113.99']) alerts.used('owner', ip)
    await pass(alerts)
    expect(events).toHaveLength(1)
    expect(events[0]!.detail).toContain('account "owner" was used from 203.0.113.7, a network')
    expect(events[0]!.detail).not.toContain('asked for by')
    const again = start()
    again.used('owner', '::ffff:203.0.113.50')
    await pass(again)
    expect(events).toHaveLength(1)
  })

  it('is not kept waiting by more news, and never drops a change for it', async () => {
    const alerts = start()
    await pass(alerts)
    accounts = [...accounts, account('intruder', { scopes: ['admin'] })]
    for (let step = 0; step < 100; step++) {
      alerts.used('owner', `203.0.${step}.7`)
      await alerts.tick(now += 5000)
    }
    expect(events[0]!.detail).toContain('account "intruder" was created with admin')
    expect(events[0]!.detail).toMatch(/"owner" was used from \d networks it was not used from before, among them 203\.0\.0\.7, /)
  })

  it('tells of an account that keeps changing networks less and less often', async () => {
    const alerts = start()
    await pass(alerts)
    for (let round = 0; round < 2; round++) {
      for (let step = 0; step < 144; step++) {
        alerts.used('constructor', `10.0.${step}.7`)
        accounts = [account('constructor')]
        await pass(alerts, 600)
      }
    }
    expect(events.length).toBeGreaterThan(5)
    expect(events.length).toBeLessThan(12)
  })

  it('tells of another authenticator app, without storing its key', async () => {
    accounts = [account('owner', { twoStep: { secret: 'FIRSTKEY', recovery: ['a'] } })]
    const alerts = start()
    await pass(alerts)
    accounts = [account('owner', { twoStep: { secret: 'FIRSTKEY', recovery: [] } })]
    await pass(alerts)
    expect(events).toEqual([])
    accounts = [account('owner', { twoStep: { secret: 'SECONDKEY', recovery: ['b'] } })]
    await pass(alerts)
    expect(events[0]!.detail).toContain('account "owner" has a new authenticator app')
    expect(fs.readFileSync(path.join(dir, 'access.json'), 'utf8')).not.toMatch(/FIRSTKEY|SECONDKEY/)
  })

  it('names the newest network, and shows it among many changes', async () => {
    const alerts = start()
    await pass(alerts)
    for (let step = 1; step <= 4; step++) alerts.used('owner', `203.0.${step}.7`)
    accounts = [...accounts, ...Array.from({ length: 12 }, (_, index) => account(`extra-${index}`))]
    await pass(alerts)
    expect(events[0]!.detail).toMatch(/^account "owner" was used from 4 networks .* among them 203\.0\.1\.7, 203\.0\.2\.7, 203\.0\.4\.7$/m)
    expect(events[0]!.detail).toContain('and 3 more')
  })

  it('still tells where an account was used from once that account is gone', async () => {
    const alerts = start()
    await pass(alerts)
    accounts = [...accounts, account('brief')]
    await alerts.tick(now += 5000)
    alerts.used('brief', '198.51.100.66')
    accounts = [account('owner', { scopes: ['admin'] })]
    await pass(alerts)
    expect(events[0]!.detail).toContain('account "brief" was used from 198.51.100.66')
    expect(events[0]!.detail).toContain('account "brief" was removed')
  })

  it('tries again at once for an account it had nothing to tell about', async () => {
    const alerts = start()
    await pass(alerts)
    outcome = 'failed'
    accounts = [...accounts, account('other')]
    await pass(alerts, 3600)
    const tried = events.length
    outcome = 'sent'
    alerts.used('owner', '203.0.113.7')
    await pass(alerts)
    expect(events).toHaveLength(tried + 1)
  })

  it('says how many lines it could not keep', async () => {
    const alerts = start()
    await pass(alerts)
    outcome = 'failed'
    for (let step = 0; step < 60; step++) {
      accounts = [...accounts, account(`extra-${step}`)]
      await alerts.tick(now += 5000)
    }
    outcome = 'sent'
    await pass(start(), 86_400)
    expect(events.at(-1)!.detail).toContain('account "extra-0" was created')
    expect(events.at(-1)!.detail).toContain('and 50 more')
  })

  it('keeps an undelivered message over a restart, and drops one nobody wants', async () => {
    const alerts = start()
    await pass(alerts)
    outcome = 'failed'
    alerts.used('owner', '203.0.113.7')
    await pass(alerts, 60)
    expect(events, 'it waits before trying again').toHaveLength(1)
    outcome = 'sent'
    await pass(start())
    expect(events).toHaveLength(2)

    outcome = 'unwanted'
    now += 3_600_000
    const next = start()
    next.used('owner', '198.51.100.1')
    await pass(next)
    outcome = 'sent'
    await pass(start())
    expect(events).toHaveLength(3)
  })
})

describe('networkOf', () => {
  it.each([
    [null, null],
    ['127.0.1.1', null],
    ['::1', null],
    ['not an address', null],
    ['192.168.1.20', '192.168.1.0/24'],
    ['::ffff:192.168.1.20', '192.168.1.0/24'],
    ['2001:DB8:0:1:aaaa::9', '2001:db8:0:1::/64'],
    ['2001:db8::9', '2001:db8:0:0::/64'],
    ['fe80::1%eth0', 'fe80:0:0:0::/64'],
  ])('%s → %s', (ip, network) => expect(networkOf(ip)).toBe(network))
})
