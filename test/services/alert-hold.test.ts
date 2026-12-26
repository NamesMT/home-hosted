import type { NotificationEvent } from '#src/services/notifications'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SecretsStore } from '#src/config/secrets'
import { isQuiet } from '#src/services/alert-hold'
import { NotificationService } from '#src/services/notifications'
import { notificationsSchema } from '#src/shared/contracts'

const at = (time: string, day = 10): number => new Date(2026, 5, day, Number(time.slice(0, 2)), Number(time.slice(3))).getTime()

const dirs: string[] = []
const sent: Array<{ to: string, title: string, message: string, reason: string }> = []
let refuse = false

beforeEach(() => {
  sent.length = 0
  refuse = false
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    if (refuse)
      return new Response('no', { status: 500 })
    sent.push({ to: new URL(url).pathname.slice(1), ...JSON.parse(String(init.body)) as object } as never)
    return new Response('ok')
  })
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function makeService(notifications: Record<string, unknown> = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-hold-'))
  dirs.push(dir)
  const hook = (id: string, more: object = {}) => ({ kind: 'webhook', id, url: `https://x.example/${id}`, useOwnSettings: false, ...more })
  const config = notificationsSchema({ defaults: { cooldownMs: 0, onRecovered: true }, destinations: [hook('a')], ...notifications })
  if (config instanceof type.errors)
    throw new Error(config.summary)
  const troubled = new Set<string>()
  const open = () => new NotificationService(new SecretsStore(path.join(dir, 'secrets.json')), () => config, () => false, { file: path.join(dir, 'held.json'), needsAttention: id => troubled.has(id) })
  return { open, service: open(), config, troubled, hook }
}

const event = (reason: NotificationEvent['reason'], serverId = 'web', detail = 'HTTP 502'): NotificationEvent => ({ serverId, label: serverId, reason, detail, workspaceId: 'default' })

describe('isQuiet', () => {
  it('covers a range within a day and one past midnight, end excluded', () => {
    const night = { from: '22:00', to: '07:00' }
    expect(['21:59', '22:00', '00:30', '06:59', '07:00'].map(time => isQuiet(night, at(time)))).toEqual([false, true, true, true, false])
    const noon = { from: '12:00', to: '13:30' }
    expect(['11:59', '12:00', '13:29', '13:30'].map(time => isQuiet(noon, at(time)))).toEqual([false, true, true, false])
    expect(isQuiet(undefined, at('00:00'))).toBe(false)
    expect(isQuiet({ from: '08:00', to: '08:00' }, at('08:00')), 'equal ends, written by hand').toBe(false)
  })
})

describe('quiet hours', () => {
  const quietHours = { from: '22:00', to: '07:00' }

  it.each([
    ['during a snooze', '03:00', '02:30'],
    ['before the summary goes out', '07:00', undefined],
  ])('do not call a server failing that recovered %s', async (_when, recovery, snoozed) => {
    const { service } = makeService({ quietHours })
    vi.setSystemTime(at('02:00'))
    await service.dispatch(event('unhealthy'))
    if (snoozed !== undefined) {
      vi.setSystemTime(at(snoozed))
      service.snooze('web', at('06:00'))
    }
    vi.setSystemTime(at(recovery))
    await service.dispatch(event('recovered'))
    vi.setSystemTime(at('07:01'))
    await service.tick()
    expect(sent.at(-1)).toMatchObject({ reason: 'quiet-summary', message: expect.stringContaining('recovered since') })
  })

  it('hold what can wait and send it as one message, once', async () => {
    const { service, hook } = makeService({ quietHours, destinations: [{ kind: 'webhook', id: 'a', url: 'https://x.example/a', useOwnSettings: false }, { kind: 'webhook', id: 'b', url: 'https://x.example/b', useOwnSettings: true, cooldownMs: 0, onUnhealthy: false }] })
    expect(hook).toBeDefined()
    for (const time of ['23:10', '23:40']) {
      vi.setSystemTime(at(time))
      await service.dispatch(event('unhealthy'))
    }
    vi.setSystemTime(at('23:50'))
    await service.dispatch(event('recovered', 'web', 'HTTP 200'))
    vi.setSystemTime(at('02:00', 11))
    expect(await service.announce({ serverId: 'backup', label: 'Backup', reason: 'backup-failed', detail: 'disk full\nmore' })).toBe('sent')
    await service.tick(at('06:59', 11))
    expect(sent).toEqual([])
    expect(service.quiet()).toEqual({ quietHours, held: 3 })

    await service.tick(at('07:00', 11))
    expect(sent.map(message => [message.to, message.reason])).toEqual([['a', 'quiet-summary'], ['b', 'quiet-summary']])
    expect(sent[0]!.message.split('\n')).toEqual([
      '23:40 web (web) health check failing ×2, recovered since: HTTP 502',
      '23:50 web (web) recovered: HTTP 200',
      '02:00 Backup (backup) failed: disk full; more',
    ])
    expect(sent[1]!.message, 'only what this destination wants').toBe('02:00 Backup (backup) failed: disk full; more')
    await service.tick(at('07:01', 11))
    expect(sent).toHaveLength(2)
  })

  it('tell every alert, in as many messages as they need', async () => {
    const { service } = makeService({ quietHours })
    for (let i = 0; i < 40; i++) {
      vi.setSystemTime(at(`23:${String(i + 10)}`))
      await service.dispatch(event('unhealthy', `web-${i}`, 'x'.repeat(100)))
    }
    for (let minute = 0; minute < 10; minute++) await service.tick(at(`07:0${minute}`, 11))
    expect(sent.every(message => message.message.length <= 1800)).toBe(true)
    expect(sent.flatMap(message => message.message.split('\n')).map(line => line.split(' ')[1])).toEqual(Array.from({ length: 40 }, (_, i) => `web-${i}`))
    expect(service.quiet().held).toBeUndefined()
  })

  it('keep two certificates apart, and what only a failing destination wants', async () => {
    const own = { kind: 'webhook', useOwnSettings: true, cooldownMs: 0 }
    const { service } = makeService({ quietHours, destinations: [{ ...own, id: 'a', url: 'https://x.example/a', onUnhealthy: false }, { ...own, id: 'b', url: 'https://x.example/b', onCertificate: false }] })
    vi.setSystemTime(at('23:00'))
    for (const detail of ['a.example expires\nb.example expires', 'c.example expires'])
      await service.announce({ serverId: 'proxy', label: 'Certificate', reason: 'certificate-expiring', detail })
    await service.dispatch(event('unhealthy'))
    const post = globalThis.fetch
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.endsWith('/a') ? Promise.resolve(new Response('no', { status: 500 })) : post(url, init))
    await service.tick(at('07:00', 11))
    expect(sent.map(message => message.to)).toEqual(['b'])
    expect(service.quiet().held, 'b does not want the certificates').toBe(2)
    vi.stubGlobal('fetch', post)
    await service.tick(at('07:01', 11))
    expect(sent[1]!.message.split('\n').map(line => line.split(': ')[1])).toEqual(['a.example expires; b.example expires', 'c.example expires'])
    expect(sent).toHaveLength(2)
  })

  it('say that trouble is over though nobody asks for recoveries, and count as told', async () => {
    const { service } = makeService({ quietHours, defaults: { cooldownMs: 0, onRecovered: false, onForcedRestart: true } })
    vi.setSystemTime(at('23:00'))
    await service.dispatch(event('unhealthy'))
    await service.dispatch(event('unhealthy', 'api'))
    await service.dispatch(event('recovered'))
    vi.setSystemTime(at('07:00', 11))
    await service.tick()
    expect(sent[0]!.message.split('\n')).toEqual(['23:00 web (web) health check failing, recovered since: HTTP 502', '23:00 api (api) health check failing: HTTP 502'])
    for (const id of ['web', 'api']) {
      service.snooze(id, at('09:00', 11))
      await service.dispatch(event('restart-ok', id))
    }
    expect(sent.slice(1).map(message => message.message.split('\n')[0]), 'only the one still thought ill').toEqual(['api (api) restarted and healthy again'])
  })

  it('give a destination that fails once all of them, and one that never answers three tries', async () => {
    const { service } = makeService({ quietHours, destinations: ['a', 'b'].map(id => ({ kind: 'webhook', id, url: `https://x.example/${id}`, useOwnSettings: false })) })
    vi.setSystemTime(at('23:00'))
    for (let i = 0; i < 20; i++) await service.dispatch(event('unhealthy', `web-${i}`, 'x'.repeat(100)))
    const post = globalThis.fetch
    let calls = 0
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.endsWith('/a') && ++calls === 2 ? Promise.resolve(new Response('no', { status: 500 })) : post(url, init))
    for (let minute = 0; minute < 20; minute++) await service.tick(at(`07:${10 + minute}`, 11))
    for (const to of ['a', 'b']) expect(sent.filter(message => message.to === to).flatMap(message => message.message.split('\n')), to).toHaveLength(20)

    vi.setSystemTime(at('23:00', 11))
    await service.dispatch(event('unhealthy'))
    vi.stubGlobal('fetch', (url: string, init: RequestInit) => url.endsWith('/a') ? Promise.resolve(new Response('no', { status: 500 })) : post(url, init))
    for (let minute = 0; minute < 20; minute++) await service.tick(at(`07:${10 + minute}`, 12))
    expect(service.quiet().held).toBeUndefined()
  })

  it('do not report trouble a cooldown still held after its recovery', async () => {
    vi.useFakeTimers()
    const { service } = makeService({ quietHours, defaults: { cooldownMs: 120_000, onRecovered: true } })
    vi.setSystemTime(at('21:59'))
    for (const reason of ['unhealthy', 'recovered', 'unhealthy'] as const) await service.dispatch(event(reason))
    vi.setSystemTime(at('22:00'))
    await service.dispatch(event('recovered'))
    await vi.advanceTimersByTimeAsync(300_000)
    await service.tick(at('07:00', 11))
    expect(sent.at(-1)!.message).toBe('22:00 web (web) recovered: HTTP 502')
  })

  it('send at once what cannot wait, and everything outside the hours', async () => {
    const { service } = makeService({ quietHours })
    vi.setSystemTime(at('23:00'))
    await service.dispatch(event('crash'))
    await service.announce(event('access'))
    vi.setSystemTime(at('12:00'))
    await service.dispatch(event('unhealthy'))
    expect(sent.map(message => message.reason)).toEqual(['crash', 'access', 'unhealthy'])
  })

  it('outlive a restart, and try again when nobody could be told', async () => {
    const { open } = makeService({ quietHours })
    vi.setSystemTime(at('23:00'))
    await open().dispatch(event('unhealthy'))
    const next = open()
    refuse = true
    await next.tick(at('07:00', 11))
    expect(next.quiet().held).toBe(1)
    refuse = false
    await next.tick(at('07:01', 11))
    expect(sent, 'not every half minute').toEqual([])
    await next.tick(at('07:06', 11))
    expect(sent).toHaveLength(1)
    expect(open().quiet().held).toBeUndefined()
  })

  it('answer that nobody wants an alert, rather than holding it', async () => {
    const { service } = makeService({ quietHours, destinations: [] })
    vi.setSystemTime(at('23:00'))
    expect(await service.announce(event('backup-failed'))).toBe('unwanted')
    expect(service.quiet().held).toBeUndefined()
  })
})

describe('a snoozed server', () => {
  it('says nothing, then tells the trouble that still stands', async () => {
    const { service, troubled } = makeService()
    vi.setSystemTime(at('10:00'))
    service.snooze('web', at('11:00'))
    service.snooze('api', at('11:00'))
    service.snooze('gone', at('11:00'))
    for (const id of ['web', 'api', 'other']) await service.dispatch(event('crash', id))
    expect(sent.map(message => message.message)).toEqual([expect.stringContaining('other')])
    service.forget('gone')
    troubled.add('web')
    await service.tick(at('10:59'))
    expect(sent).toHaveLength(1)
    vi.setSystemTime(at('11:00'))
    await service.tick()
    await vi.waitFor(() => expect(sent).toHaveLength(2))
    expect(sent[1]!.message).toBe('web (web) gave up restarting\nHTTP 502\nstill so, now that its snooze has ended')
    expect(service.snoozedUntil('web')).toBeUndefined()
  })

  it('forgets trouble that ended by itself, and never silences the panel\'s own alerts', async () => {
    const { service, troubled } = makeService()
    vi.setSystemTime(at('10:00'))
    service.snooze('web', at('11:00'))
    await service.dispatch(event('unhealthy'))
    await service.dispatch(event('recovered'))
    troubled.add('web')
    service.resume('web')
    await service.dispatch({ serverId: 'web', label: 'Host', reason: 'host', detail: 'disk full' })
    expect(sent.map(message => message.reason)).toEqual(['host'])
  })

  it('tells that earlier trouble is over, and of a deploy that failed though the old version runs', async () => {
    const { service } = makeService()
    vi.setSystemTime(at('10:00'))
    await service.dispatch(event('unhealthy'))
    service.snooze('web', at('11:00'))
    await service.dispatch(event('deploy', 'web', 'step 1 failed'))
    await service.dispatch(event('unhealthy'))
    expect(sent).toHaveLength(1)
    await service.dispatch(event('recovered'))
    expect(sent.map(message => message.reason)).toEqual(['unhealthy', 'recovered'])
    service.resume('web')
    await vi.waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]!.message).toBe('web (web) deploy failed\nstep 1 failed\nwhile it was snoozed')
  })

  it('tells a crash and a failed deploy both, and lets a forced restart close the trouble', async () => {
    const { service, troubled } = makeService()
    vi.setSystemTime(at('10:00'))
    await service.dispatch(event('unhealthy'))
    service.snooze('web', at('11:00'))
    await service.dispatch(event('restart-ok'))
    await service.dispatch(event('restart-ok'))
    expect(sent.map(message => message.reason), 'once').toEqual(['unhealthy', 'restart-ok'])
    await service.dispatch(event('crash'))
    await service.dispatch(event('deploy'))
    troubled.add('web')
    service.resume('web')
    await vi.waitFor(() => expect(sent).toHaveLength(4))
    expect(sent.slice(2).map(message => message.reason).sort()).toEqual(['crash', 'deploy'])
  })

  it('stays snoozed after a restart', () => {
    const { open } = makeService()
    vi.setSystemTime(at('10:00'))
    open().snooze('web', at('11:00'))
    expect(open().snoozedUntil('web')).toBe(at('11:00'))
    vi.setSystemTime(at('11:00'))
    expect(open().snoozedUntil('web')).toBeUndefined()
  })
})
