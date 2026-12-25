import type { AddressInfo } from 'node:net'
import type { NotificationEvent, NotificationReason } from '#src/services/notifications'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SecretsStore } from '#src/config/secrets'
import { forgetBots, formatTelegramMessage, getBot } from '#src/providers/telegram'
import { parseHeaders, sendWebhook, targetProblem } from '#src/providers/webhook'
import { NotificationService } from '#src/services/notifications'
import { notificationsSchema } from '#src/shared/contracts'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

afterEach(() => {
  vi.unstubAllGlobals()
  forgetBots()
})

const BOT_TOKEN = '123456:notification-test-token'
const OVERRIDE_TOKEN = '654321:override-test-token'

function stubApi(token: string, method: string, impl: (...args: unknown[]) => unknown): void {
  const api = getBot(token).api as unknown as Record<string, unknown>
  api[method] = impl
}

function row(service: NotificationService, id = 'tg') {
  const found = service.destinations().find(entry => entry.id === id)
  if (found === undefined)
    throw new Error(`no destination ${id}`)
  return found
}

function flush(): Promise<void> {
  return new Promise(resolve => setImmediate(resolve))
}

async function makeService(options: {
  telegram?: Record<string, unknown> | false
  token?: string
  id?: string
  defaults?: Record<string, unknown>
} = {}) {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-notify-'))
  dirs.push(dir)

  const id = options.id ?? 'tg'
  // useOwnSettings is on by default so these cases drive the destination's own toggles.
  const destinations = options.telegram === false
    ? []
    : [{ kind: 'telegram', id, chatId: '', useOwnSettings: true, ...(options.telegram ?? {}) }]

  const notifications = notificationsSchema({ defaults: options.defaults ?? {}, destinations })
  if (notifications instanceof type.errors)
    throw new Error(notifications.summary)
  const secrets = new SecretsStore(path.join(dir, 'secrets.json'))
  if (options.token !== undefined)
    secrets.setTelegramToken(id, options.token)

  return new NotificationService(secrets, () => notifications)
}

const crash: NotificationEvent = { serverId: 'web', label: 'Web', reason: 'crash', detail: 'gave up' }

describe('notification policy', () => {
  /**
   * A held state change (a flap inside its cooldown) parks a timer. It must not park the caller, and it
   * must not quiet a different server: the cooldown key carries the server id.
   */
  it('settles a dispatch while a state change is held, and still sends another server', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '1', cooldownMs: 120_000 }, token: 'token' })
    const sent: string[] = []
    stubApi('token', 'sendMessage', async (...args: unknown[]) => {
      sent.push(String(args[1]))
    })

    await service.dispatch({ serverId: 'web', label: 'Web', reason: 'unhealthy', detail: 'slow' })
    // Within the window: the opposite state change is held for the timer rather than sent.
    await service.dispatch({ serverId: 'web', label: 'Web', reason: 'recovered', detail: 'ok' })
    await flush()

    // A different server is a different cooldown key, so its crash goes out at once.
    const settled = await Promise.race([
      service.dispatch({ serverId: 'api', label: 'Api', reason: 'crash', detail: 'gave up' }),
      new Promise(resolve => setTimeout(resolve, 2000, 'hung')),
    ])
    expect(settled, 'dispatch must settle while another event is held').not.toBe('hung')
    await flush()
    expect(sent.some(text => text.includes('Api'))).toBe(true)
  })

  it('stays silent while notifications are switched off', async () => {
    const service = await makeService({ telegram: { enabled: false, chatId: '1' }, token: 'token' })
    expect(service.shouldNotify(crash)).toBe(false)
    expect(await service.dispatch(crash)).toBe(false)
  })

  it('respects the per-reason toggles', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '1', onCrash: false }, token: 'token' })
    expect(service.shouldNotify(crash)).toBe(false)
    expect(service.shouldNotify({ ...crash, reason: 'unhealthy' })).toBe(true)
  })

  it('applies a cooldown per server and reason', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '1', cooldownMs: 60000 }, token: 'token' })
    stubApi('token', 'sendMessage', async () => ({}))

    expect(service.shouldNotify(crash)).toBe(true)
    expect(await service.dispatch(crash)).toBe(true)
    const now = Date.now()

    expect(service.shouldNotify(crash, now + 1000)).toBe(false)
    expect(service.shouldNotify(crash, now + 61000)).toBe(true)
    expect(service.shouldNotify({ ...crash, reason: 'unhealthy' }, now + 1000)).toBe(true)
    expect(service.shouldNotify({ ...crash, serverId: 'api' }, now + 1000)).toBe(true)
  })

  it('reports a missing token or chat id without attempting a send', async () => {
    const noToken = await makeService({ telegram: { enabled: true, chatId: '1' } })
    expect(await noToken.sendTest('tg')).toEqual({ ok: false, error: 'no bot token configured for this destination' })

    const noChat = await makeService({ telegram: { enabled: true, chatId: '' }, token: 'token' })
    expect(await noChat.sendTest('tg')).toEqual({ ok: false, error: 'no chat id configured' })
  })

  it('exposes the telegram status without leaking the token', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '42' }, token: 'super-secret-token' })
    const status = row(service)
    expect(status.chatId).toBe('42')
    expect(status.tokenSet).toBe(true)
    expect(JSON.stringify(service.destinations()), 'the token never reaches the page').not.toContain('super-secret-token')
  })
})

describe('telegram formatting', () => {
  it('escapes html so a log line cannot break the message', () => {
    const message = formatTelegramMessage('title <script>', ['a & b > c'])
    expect(message).toContain('title &lt;script&gt;')
    expect(message).toContain('a &amp; b &gt; c')
    expect(message).not.toContain('<script>')
  })

  it('skips empty lines', () => {
    expect(formatTelegramMessage('t', ['', 'kept'])).toBe('<b>t</b>\n• kept')
  })
})

describe('reason toggles', () => {
  it('maps every reason onto its own switch', async () => {
    const cases: Array<[NotificationReason, string]> = [
      ['crash', 'onCrash'],
      ['rss', 'onCrash'],
      ['unhealthy', 'onUnhealthy'],
      ['forced-restart', 'onForcedRestart'],
      ['restart-ok', 'onForcedRestart'],
      ['recovered', 'onRecovered'],
      ['host', 'onHost'],
      ['host-recovered', 'onHost'],
      ['backup-failed', 'onBackup'],
      ['backup-recovered', 'onBackup'],
      ['certificate-expiring', 'onCertificate'],
      ['certificate-renewed', 'onCertificate'],
      ['access', 'onAccess'],
    ]

    for (const [reason, toggle] of cases) {
      const off = await makeService({ telegram: { enabled: true, chatId: '1', [toggle]: false }, token: BOT_TOKEN })
      expect(off.shouldNotify({ ...crash, reason }), `${reason} with ${toggle} off`).toBe(false)

      const on = await makeService({ telegram: { enabled: true, chatId: '1', [toggle]: true }, token: BOT_TOKEN })
      expect(on.shouldNotify({ ...crash, reason }), `${reason} with ${toggle} on`).toBe(true)
    }
  })

  it('leaves recovery notices opt-in, so a flapping server does not narrate itself', async () => {
    const defaults = await makeService({ telegram: { enabled: true, chatId: '1' }, token: BOT_TOKEN })

    expect(defaults.shouldNotify(crash)).toBe(true)
    expect(defaults.shouldNotify({ ...crash, reason: 'recovered' })).toBe(false)
  })
})

describe('panel alerts', () => {
  it('announces past the cooldown, and tells a failed send from one nobody wants', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '1', cooldownMs: 600_000 }, token: BOT_TOKEN })
    const event: NotificationEvent = { serverId: 'backup', label: 'Scheduled backup', reason: 'backup-failed', detail: 'disk full' }
    const send = vi.fn().mockResolvedValue({ ok: true })
    stubApi(BOT_TOKEN, 'sendMessage', send)
    expect(await service.announce(event)).toBe('sent')
    expect(await service.announce(event), 'one per change of state is the caller\'s job').toBe('sent')
    expect(send).toHaveBeenCalledTimes(2)

    send.mockRejectedValue(new Error('offline'))
    expect(await service.announce(event)).toBe('failed')

    const off = await makeService({ telegram: { enabled: true, chatId: '1', onBackup: false }, token: BOT_TOKEN })
    expect(await off.announce(event)).toBe('unwanted')
  })
})

describe('telegram delivery', () => {
  it('reports whether a bot token is stored, per destination', async () => {
    expect(row(await makeService()).tokenSet).toBe(false)
    expect(row(await makeService({ token: BOT_TOKEN })).tokenSet).toBe(true)
  })

  it('sends an alert once and then suppresses the flap', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '42', cooldownMs: 60_000 }, token: BOT_TOKEN })
    const sent: unknown[][] = []
    stubApi(BOT_TOKEN, 'sendMessage', (...args) => {
      sent.push(args)
      return Promise.resolve({ ok: true })
    })

    expect(await service.dispatch(crash)).toBe(true)
    expect(sent).toHaveLength(1)
    expect(sent[0]![0]).toBe('42')
    expect(sent[0]![1]).toContain('server down')
    expect(sent[0]![1]).toContain('Web (web) gave up restarting')
    expect(row(service).lastResult).toBe('sent')

    expect(await service.dispatch(crash)).toBe(false)
    expect(sent).toHaveLength(1)
  })

  it('records why a delivery was refused instead of pretending it was sent', async () => {
    const noChat = await makeService({ telegram: { enabled: true, chatId: '' }, token: BOT_TOKEN })
    expect(await noChat.dispatch(crash)).toBe(false)
    expect(row(noChat).lastResult).toBe('no chat id configured')

    const noToken = await makeService({ telegram: { enabled: true, chatId: '42' } })
    expect(await noToken.dispatch(crash)).toBe(false)
    expect(row(noToken).lastResult).toBe('no bot token configured for this destination')
  })

  it('records a provider failure rather than throwing at the supervisor', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '42' }, token: BOT_TOKEN })
    stubApi(BOT_TOKEN, 'sendMessage', () => {
      // grammY rejects with a plain object, so the shape is the thing under test.
      // eslint-disable-next-line no-throw-literal
      throw { error_code: 403, description: 'bot was blocked by the user' }
    })

    expect(await service.dispatch(crash)).toBe(false)
    expect(row(service).lastResult).toBe('bot was blocked by the user (403)')
  })

  it('never lets a failed fire-and-forget notification reject the caller', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '42' }, token: BOT_TOKEN })
    stubApi(BOT_TOKEN, 'sendMessage', () => {
      throw new Error('network down')
    })

    expect(() => service.notify(crash)).not.toThrow()
    await flush()
    expect(row(service).lastResult).toBe('network down')
  })

  it('sends the test message, honouring an override', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '42' }, token: BOT_TOKEN })
    const sent: unknown[][] = []
    const record = (...args: unknown[]): Promise<{ ok: boolean }> => {
      sent.push(args)
      return Promise.resolve({ ok: true })
    }
    stubApi(BOT_TOKEN, 'sendMessage', record)
    stubApi(OVERRIDE_TOKEN, 'sendMessage', record)

    expect(await service.sendTest('tg')).toEqual({ ok: true })
    expect(sent[0]![0]).toBe('42')
    expect(sent[0]![1]).toContain('home-hosted test')
    expect(row(service).lastResult).toBe('test message sent')

    expect(await service.sendTest('tg', { chatId: '99' })).toEqual({ ok: true })
    expect(sent[1]![0]).toBe('99')
  })

  it('tries an unsaved bot token, as the route advertises', async () => {
    // No token stored, so this passes only if the botToken override is honoured.
    const service = await makeService({ telegram: { enabled: true, chatId: '42' } })
    const sent: unknown[][] = []
    stubApi(OVERRIDE_TOKEN, 'sendMessage', (...args) => {
      sent.push(args)
      return Promise.resolve({ ok: true })
    })

    expect(await service.sendTest('tg')).toEqual({ ok: false, error: 'no bot token configured for this destination' })
    expect(await service.sendTest('tg', { botToken: OVERRIDE_TOKEN }), 'the override is used').toEqual({ ok: true })
    expect(sent[0]![0]).toBe('42')
  })

  it('records a refused test message', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '42' }, token: BOT_TOKEN })
    stubApi(BOT_TOKEN, 'sendMessage', () => {
      throw new Error('chat not found')
    })

    expect(await service.sendTest('tg')).toEqual({ ok: false, error: 'chat not found' })
    expect(row(service).lastResult).toBe('chat not found')
  })

  it('lists the chats the bot can see, and reports a failure', async () => {
    const service = await makeService({ telegram: { enabled: true, chatId: '42' }, token: BOT_TOKEN })
    stubApi(BOT_TOKEN, 'getUpdates', () => Promise.resolve([
      { update_id: 1, message: { chat: { id: 7, title: 'Group' } } },
    ]))

    expect(await service.detectChats('tg')).toEqual({ ok: true, chats: [{ id: 7, title: 'Group' }] })
    expect(row(service).lastResult).toBe('1 chat(s) found')

    const noToken = await makeService()
    expect(await noToken.detectChats('tg')).toEqual({ ok: false, chats: [], error: 'no bot token configured for this destination' })

    stubApi(BOT_TOKEN, 'getUpdates', () => {
      // eslint-disable-next-line no-throw-literal
      throw { error_code: 401, description: 'Unauthorized' }
    })
    expect((await service.detectChats('tg')).ok).toBe(false)
    expect(row(service).lastResult).toBe('Unauthorized (401)')
  })

  it('verifies a token without sending anything', async () => {
    const service = await makeService()
    stubApi(BOT_TOKEN, 'getMe', () => Promise.resolve({ id: 1, is_bot: true, first_name: 'HH', username: 'hh_bot' }))

    expect(await service.verifyToken(BOT_TOKEN)).toEqual({ ok: true, username: 'hh_bot' })
  })
})

describe('the webhook transport', () => {
  function recordingFetch(status = 200, body = '') {
    const calls: Array<{ url: URL, init: RequestInit }> = []
    const impl = (async (input: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: new URL(String(input)), init: init ?? {} })
      return new Response(body, { status })
    }) as unknown as typeof fetch
    return { calls, impl }
  }

  const event = { title: '🔴 server down', message: 'Web (web) gave up restarting\ngave up', reason: 'crash', serverId: 'web', label: 'Web' }

  it('posts JSON that Slack and Discord can both read', async () => {
    const { calls, impl } = recordingFetch()
    const result = await sendWebhook(
      { url: 'https://hooks.example.com/x', method: 'POST', format: 'json', headers: '' },
      event,
      impl,
    )

    expect(result.ok).toBe(true)
    expect(calls[0]!.url.href).toBe('https://hooks.example.com/x')
    expect((calls[0]!.init.headers as Record<string, string>)['content-type']).toBe('application/json')

    const sent = JSON.parse(String(calls[0]!.init.body)) as Record<string, unknown>
    expect(sent.text, 'Slack reads text').toBe('🔴 server down\nWeb (web) gave up restarting\ngave up')
    expect(sent.content, 'Discord reads content').toBe(sent.text)
    expect(sent.reason).toBe('crash')
    expect(sent.server).toBe('web')
  })

  it('publishes to ntfy from configuration alone: a plain body and header-carried fields', async () => {
    const { calls, impl } = recordingFetch()
    const result = await sendWebhook({
      url: 'https://ntfy.sh/hh-alerts',
      method: 'POST',
      format: 'text',
      // No emoji: header values are bytes, and a stub fetch would hide the throw.
      headers: 'Title: server down\nPriority: high\nAuthorization: Bearer tk_123',
    }, event, impl)

    expect(result.ok).toBe(true)
    expect(calls[0]!.url.href).toBe('https://ntfy.sh/hh-alerts')
    const headers = calls[0]!.init.headers as Record<string, string>
    expect(headers.Title, 'ntfy reads the title from a header').toBe('server down')
    expect(headers.Priority).toBe('high')
    expect(headers.Authorization).toBe('Bearer tk_123')
    expect(headers['content-type']).toBe('text/plain; charset=utf-8')
    expect(calls[0]!.init.body).toBe('Web (web) gave up restarting\ngave up')
  })

  it('parses headers on the first colon only, so a token containing one survives', () => {
    const { headers, errors } = parseHeaders('Authorization: Bearer a:b:c\n# a comment\n\nTitle: hi')
    expect(errors).toEqual([])
    expect(headers.Authorization).toBe('Bearer a:b:c')
    expect(headers.Title).toBe('hi')

    expect(parseHeaders('not a header').errors).toHaveLength(1)
  })

  it('expands an env placeholder in the URL and the header values', async () => {
    const { calls, impl } = recordingFetch()
    process.env.HH_TEST_WEBHOOK_TOKEN = 'secret-from-env'
    const open = '$'
    const tokenRef = `Bearer ${open}{HH_TEST_WEBHOOK_TOKEN}`
    try {
      await sendWebhook({
        url: 'https://hooks.example.com/hook',
        method: 'POST',
        format: 'json',
        headers: `Authorization: ${tokenRef}`,
      }, event, impl)
    }
    finally {
      delete process.env.HH_TEST_WEBHOOK_TOKEN
    }

    expect((calls[0]!.init.headers as Record<string, string>).Authorization).toBe('Bearer secret-from-env')
  })

  it('names an unexpanded URL placeholder instead of "fetch failed"', async () => {
    const open = '$'
    const { calls, impl } = recordingFetch()
    const result = await sendWebhook(
      { url: `https://${open}{HH_NOT_SET_ANYWHERE}/x`, method: 'POST', format: 'json', headers: '' },
      event,
      impl,
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('unexpanded placeholder')
    expect(calls, 'nothing was attempted').toHaveLength(0)
  })

  it('names an unexpanded header placeholder instead of sending it literally', async () => {
    const open = '$'
    const { calls, impl } = recordingFetch()
    const result = await sendWebhook(
      { url: 'https://hooks.example.com/x', method: 'POST', format: 'json', headers: `Authorization: Bearer ${open}{HH_NOT_SET_ANYWHERE}` },
      event,
      impl,
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('Authorization')
    expect(result.error).toContain('unexpanded placeholder')
    expect(calls, 'nothing was attempted').toHaveLength(0)
    expect(targetProblem({ url: 'https://hooks.example.com/x', headers: `Authorization: Bearer ${open}{HH_NOT_SET_ANYWHERE}` }))
      .toContain('unexpanded placeholder')
  })

  it('refuses a URL that is not http(s), and an unusable header line', async () => {
    const { calls, impl } = recordingFetch()
    for (const url of ['file:///tmp/x', 'javascript:alert(1)', 'not a url']) {
      expect(targetProblem({ url, headers: '' }), url).toMatch(/http or https|not valid/)
    }
    const bad = await sendWebhook({ url: 'https://x.example/y', method: 'POST', format: 'json', headers: 'oops' }, event, impl)
    expect(bad.ok).toBe(false)
    expect(bad.error).toContain('Name: value')
    expect(calls, 'nothing was attempted').toHaveLength(0)
  })

  it('reports the status and body a receiver answered with', async () => {
    const failing = recordingFetch(500, 'boom')
    const result = await sendWebhook(
      { url: 'https://x.example/y', method: 'POST', format: 'json', headers: '' },
      event,
      failing.impl,
    )
    expect(result.ok).toBe(false)
    expect(result.error).toContain('answered 500')
    expect(result.error).toContain('boom')
  })

  it('honours PUT, for a receiver that only accepts it', async () => {
    const { calls, impl } = recordingFetch()
    await sendWebhook({ url: 'https://x.example/y', method: 'PUT', format: 'json', headers: '' }, event, impl)
    expect(calls[0]!.init.method).toBe('PUT')
  })

  it('lets a header of any casing replace the default instead of joining it', async () => {
    for (const [headers, expected] of [
      ['Content-Type: application/json', 'application/json'],
      ['content-type: application/x-www-form-urlencoded', 'application/x-www-form-urlencoded'],
      ['CONTENT-TYPE: text/csv', 'text/csv'],
    ] as const) {
      const { calls, impl } = recordingFetch()
      const result = await sendWebhook({ url: 'https://x.example/y', method: 'POST', format: 'json', headers }, event, impl)
      expect(result.ok, headers).toBe(true)
      const sent = calls[0]!.init.headers as Record<string, string>
      const names = Object.keys(sent).filter(name => name.toLowerCase() === 'content-type')
      expect(names, headers).toHaveLength(1)
      expect(sent[names[0]!], headers).toBe(expected)
    }
  })

  it('refuses a header HTTP cannot carry, naming the line', async () => {
    const problem = (headers: string) => targetProblem({ url: 'https://x.example/y', headers })

    expect(problem('Bad Name: x')).toContain('not a valid header name')
    expect(problem('Ünïcode: x')).toContain('not a valid header name')
    expect(problem('Title: 🔴 server down')).toMatch(/header cannot carry/)
    expect(problem('Title: home-hosted: alerts')).toBeNull()
    expect(problem('Title: Serveur arrêté')).toBeNull()
    expect(problem('Title:')).toBeNull()
    expect(problem('X-Note: a\tb')).toBeNull()
    const open = '$'
    expect(problem(`Authorization: Bearer ${open}{HH_R7_UNSET}`)).toContain('unexpanded placeholder')

    const { calls, impl } = recordingFetch()
    const refused = await sendWebhook(
      { url: 'https://x.example/y', method: 'POST', format: 'json', headers: 'Title: 🔴 server down' },
      event,
      impl,
    )
    expect(refused.ok).toBe(false)
    expect(refused.error).toContain('Title')
    expect(calls, 'nothing was attempted').toHaveLength(0)
  })
})

describe('a list of destinations', () => {
  async function makeService(destinations: Array<Record<string, unknown>>) {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-notify-hooks-'))
    dirs.push(dir)
    const config = notificationsSchema({ destinations })
    if (config instanceof type.errors)
      throw new Error(config.summary)
    const secrets = new SecretsStore(path.join(dir, 'secrets.json'))
    return new NotificationService(secrets, () => config)
  }

  const phone = { kind: 'webhook', id: 'phone', url: 'https://ntfy.sh/a', format: 'text', headers: 'Title: x', useOwnSettings: true }
  const chat = { kind: 'webhook', id: 'chat', url: 'https://hooks.example.com/b', useOwnSettings: true }

  it('treats every configured destination as its own target', async () => {
    const service = await makeService([phone, chat])
    expect(service.targetsFor(crash).map(target => target.id)).toEqual(['phone', 'chat'])
    expect(service.destinations().map(status => status.id)).toEqual(['phone', 'chat'])
  })

  it('lets one destination be switched off for a reason without silencing the others', async () => {
    const service = await makeService([{ ...phone, onCrash: false }, chat])
    expect(service.targetsFor(crash).map(target => target.id), 'the phone wants no crash alerts').toEqual(['chat'])
  })

  it('throttles per destination, so one going quiet does not silence another', async () => {
    const service = await makeService([{ ...phone, cooldownMs: 60_000 }, { ...chat, cooldownMs: 0 }])
    vi.stubGlobal('fetch', async () => new Response('ok'))
    expect(service.targetsFor(crash)).toHaveLength(2)

    expect(await service.dispatch(crash)).toBe(true)
    const now = Date.now()
    expect(
      service.targetsFor(crash, now + 1).map(target => target.id),
      'the phone is inside its window, the chat is not',
    ).toEqual(['chat'])
    expect(service.targetsFor(crash, now + 120_000), 'both are past it').toHaveLength(2)
  })

  it('skips a destination that is disabled, without touching the others', async () => {
    const service = await makeService([{ ...phone, enabled: false }, chat])
    expect(service.targetsFor(crash).map(target => target.id)).toEqual(['chat'])
    expect(service.shouldNotify(crash)).toBe(true)
  })

  it('inherits the general block when useOwnSettings is off', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-notify-inherit-'))
    dirs.push(dir)
    const config = notificationsSchema({
      defaults: { onCrash: false, onHost: true, cooldownMs: 5_000 },
      destinations: [{ kind: 'webhook', id: 'phone', url: 'https://ntfy.sh/a', useOwnSettings: false, onCrash: true }],
    })
    if (config instanceof type.errors)
      throw new Error(config.summary)
    const service = new NotificationService(new SecretsStore(path.join(dir, 'secrets.json')), () => config)

    expect(service.targetsFor(crash), 'the general block says no crashes').toEqual([])
    expect(service.effectivePolicy(config.destinations[0]!).cooldownMs).toBe(5_000)
  })

  it('follows the general block when it changes, without touching the destination', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-notify-inherit2-'))
    dirs.push(dir)
    let defaults = { onCrash: true, onUnhealthy: true, onForcedRestart: true, onRecovered: false, onHost: true, onDdns: true, cooldownMs: 0 }
    const config = notificationsSchema({
      defaults,
      destinations: [{ kind: 'webhook', id: 'phone', url: 'https://ntfy.sh/a', useOwnSettings: false }],
    })
    if (config instanceof type.errors)
      throw new Error(config.summary)
    const service = new NotificationService(new SecretsStore(path.join(dir, 'secrets.json')), () => config)

    expect(service.shouldNotify(crash)).toBe(true)
    defaults = { ...defaults, onCrash: false }
    const updated = notificationsSchema({ defaults, destinations: config.destinations })
    if (updated instanceof type.errors)
      throw new Error(updated.summary)
    const following = new NotificationService(new SecretsStore(path.join(dir, 's2.json')), () => updated)
    expect(following.shouldNotify(crash)).toBe(false)
  })

  it('gives back the window when a send failed, so the next alert is not silenced', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-notify-cooldown-'))
    dirs.push(dir)

    let delivered = 0
    let down = true
    const server = http.createServer((_req, res) => {
      if (down) {
        res.statusCode = 503
        res.end('receiver is rebooting')
        return
      }
      delivered += 1
      res.setHeader('content-type', 'application/json')
      res.end('{"ok":true}')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    try {
      const config = notificationsSchema({
        destinations: [{
          kind: 'webhook',
          id: 'phone',
          url: `http://127.0.0.1:${port}/alerts`,
          useOwnSettings: true,
          onCrash: true,
          cooldownMs: 300_000,
        }],
      })
      if (config instanceof type.errors)
        throw new Error(config.summary)
      const service = new NotificationService(new SecretsStore(path.join(dir, 'secrets.json')), () => config)

      expect(await service.dispatch(crash), 'the first send was refused by the receiver').toBe(false)
      expect(row(service, 'phone').lastResult).toContain('503')
      expect(delivered, 'nothing arrived').toBe(0)

      down = false
      expect(service.shouldNotify(crash), 'a failed send must leave no window').toBe(true)
      expect(await service.dispatch(crash), 'so the next one goes out').toBe(true)
      expect(delivered, 'the receiver heard the second crash').toBe(1)
      expect(service.shouldNotify(crash, Date.now() + 1_000), 'the delivered send armed its window').toBe(false)
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })
})

describe('a state change the cooldown swallowed', () => {
  async function withReceiver(body: (url: string, received: () => string[]) => Promise<void>): Promise<void> {
    const reasons: string[] = []
    const server = http.createServer((req, res) => {
      let raw = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { raw += chunk })
      req.on('end', () => {
        reasons.push((JSON.parse(raw) as { reason: string }).reason)
        res.setHeader('content-type', 'application/json')
        res.end('{"ok":true}')
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      await body(`http://127.0.0.1:${(server.address() as AddressInfo).port}/alerts`, () => [...reasons])
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  }

  async function service(url: string, showWorkspace?: () => boolean): Promise<NotificationService> {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-notify-trailing-'))
    dirs.push(dir)
    const config = notificationsSchema({
      destinations: [{ kind: 'webhook', id: 'phone', url, format: 'json', useOwnSettings: true, onRecovered: true, cooldownMs: 300 }],
    })
    if (config instanceof type.errors)
      throw new Error(config.summary)
    return new NotificationService(new SecretsStore(path.join(dir, 'secrets.json')), () => config, showWorkspace)
  }

  const unhealthy: NotificationEvent = { serverId: 'web', label: 'Web', reason: 'unhealthy', detail: 'down' }
  const recovered: NotificationEvent = { ...unhealthy, reason: 'recovered', detail: 'up' }

  it('sends the state the server is left in once the window ends', async () => {
    await withReceiver(async (url, received) => {
      const notifications = await service(url)
      await notifications.dispatch(unhealthy)
      await notifications.dispatch(recovered)
      expect(await notifications.dispatch(unhealthy), 'inside the window').toBe(false)
      expect(received()).toEqual(['unhealthy', 'recovered'])

      await new Promise(resolve => setTimeout(resolve, 600))
      expect(received(), 'the receiver must not be left reading "recovered"').toEqual(['unhealthy', 'recovered', 'unhealthy'])
    })
  })

  it('sends nothing held back once disposed', async () => {
    await withReceiver(async (url, received) => {
      const notifications = await service(url)
      await notifications.dispatch(unhealthy)
      await notifications.dispatch(recovered)
      await notifications.dispatch(unhealthy)
      notifications.dispose()

      await new Promise(resolve => setTimeout(resolve, 600))
      expect(received(), 'a removed workspace must not send later').toEqual(['unhealthy', 'recovered'])
    })
  })

  it('names the workspace in the body, and in the text once the panel has more than one', async () => {
    const bodies: Array<Record<string, unknown>> = []
    const server = http.createServer((req, res) => {
      let raw = ''
      req.setEncoding('utf8')
      req.on('data', (chunk: string) => { raw += chunk })
      req.on('end', () => {
        bodies.push(JSON.parse(raw) as Record<string, unknown>)
        res.end('{"ok":true}')
      })
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/alerts`
      let many = false
      const notifications = await service(url, () => many)
      await notifications.dispatch({ ...unhealthy, workspaceId: 'media' })
      many = true
      await notifications.dispatch({ ...unhealthy, serverId: 'api', label: 'Api', workspaceId: 'media' })
      expect(bodies.map(body => body.workspaceId)).toEqual(['media', 'media'])
      expect(bodies[0]!.message).toContain('Web (web)')
      expect(bodies[1]!.message).toContain('Api (media/api)')
    }
    finally {
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('stays quiet when the flap ends in the state the receiver already has', async () => {
    await withReceiver(async (url, received) => {
      const notifications = await service(url)
      await notifications.dispatch(unhealthy)
      await notifications.dispatch(recovered)
      await notifications.dispatch(unhealthy)
      await notifications.dispatch(recovered)

      await new Promise(resolve => setTimeout(resolve, 600))
      expect(received()).toEqual(['unhealthy', 'recovered'])
    })
  })
})
