import type { SseMessage } from '#src/client'
import type { Fixture } from './fixture'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createClient, HomeHostedError, readEventStream } from '#src/client'
import { generateAccountSecret, SecretsStore } from '#src/config/secrets'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0)) await created.cleanup()
})

async function clientFor(options: Parameters<typeof makeFixture>[0] = {}) {
  const created = await makeFixture({ password: 'a-good-password', ...options })
  fixtures.push(created)
  const secret = generateAccountSecret()
  new SecretsStore(path.join(created.dir, '.hh', '.control-secrets.json'), undefined, 'global')
    .createAccount({ id: 'script', label: 'script', scopes: ['read', 'lifecycle', 'config', 'admin'], secret })
  const token = `script:${secret}`
  const client = createClient({
    baseUrl: 'http://127.0.0.1:3999/',
    token,
    fetch: (input, init) => Promise.resolve(created.app.request(input instanceof Request ? input : String(input), init)),
  })
  return { created, client }
}

describe('home-hosted/client', () => {
  it('refuses to send a token over plain http to another host, unless told to', () => {
    const token = 'hh_x'
    expect(() => createClient({ baseUrl: 'http://192.168.1.10:3999', token })).toThrow(/allowInsecureToken/)
    expect(() => createClient({ baseUrl: 'http://panel.example.com', token })).toThrow(/plain http/)
    expect(() => createClient({ baseUrl: 'https://panel.example.com', token })).not.toThrow()
    expect(() => createClient({ baseUrl: 'http://localhost:3999', token })).not.toThrow()
    expect(() => createClient({ baseUrl: 'http://[::1]:3999', token })).not.toThrow()
    expect(() => createClient({ baseUrl: 'http://192.168.1.10:3999', token, allowInsecureToken: true })).not.toThrow()
    expect(() => createClient({ baseUrl: 'http://192.168.1.10:3999' })).not.toThrow()
  })

  it('calls a typed route with the token attached', async () => {
    const { client } = await clientFor({ views: [makeView('web')] })
    const { servers } = await client.json(client.api.servers.$get({ query: {} }))
    expect(servers.map(server => server.id)).toEqual(['web'])
  })

  it('reaches routes outside /api through rpc', async () => {
    const { client } = await clientFor()
    const health = await client.json(client.rpc.healthz.$get())
    expect(health.status).toBe('ok')
  })

  it('turns the error envelope into a HomeHostedError', async () => {
    const { client } = await clientFor()
    const failure = await client.json(client.api.servers[':id'].$get({ param: { id: 'ghost' }, query: {} })).catch((error: unknown) => error)
    expect(failure).toBeInstanceOf(HomeHostedError)
    expect(failure).toMatchObject({ status: 404, code: 'UNKNOWN_SERVER' })
  })

  it('streams typed frames, the full state first', async () => {
    const { client } = await clientFor({ views: [makeView('web')] })
    const controller = new AbortController()
    const stream = client.events({ logs: false, signal: controller.signal })
    const frame = (await stream.next()).value as SseMessage | undefined
    controller.abort()
    await stream.return(undefined)
    expect(frame?.type).toBe('hello')
    if (frame?.type === 'hello')
      expect(frame.state.workspaces[0]?.servers.map(server => server.id)).toEqual(['web'])
  })

  it('parses multi-line and split SSE frames', async () => {
    const chunks = ['event: log\ndata: {"a":', '1}\n\n: comment\n', 'data: x\ndata: y\n\n']
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk))
        controller.close()
      },
    })
    const frames = []
    for await (const frame of readEventStream(body)) frames.push(frame)
    expect(frames).toEqual([{ event: 'log', data: '{"a":1}' }, { event: 'message', data: 'x\ny' }])
  })

  /** The stream never ends on its own, like a real panel's, so only an explicit `cancel()` settles it. */
  it('cancels the stream when the consumer stops reading early', async () => {
    let cancelled = false
    let pulls = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1
        if (pulls === 1)
          controller.enqueue(new TextEncoder().encode('event: hello\ndata: {"type":"hello"}\n\n'))
        return new Promise<void>(() => {})
      },
      cancel() {
        cancelled = true
      },
    })

    const stream = readEventStream(body)
    const first = await stream.next()
    expect(first.done).toBe(false)
    expect(first.value.event).toBe('hello')
    await stream.return(undefined)

    expect(cancelled, 'leaving the loop early must close the body, or the socket outlives the reader').toBe(true)
  })
})

describe('home-hosted/client events reconnect', () => {
  it('reconnects with backoff and resumes from the last frame id', async () => {
    const seen: Array<{ since: string | null, attempt: number }> = []
    const bodies = [
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('id: 7\nevent: log\ndata: {"type":"log","ts":1,"workspaceId":"default","serverId":"web","lines":[]}\n\n'))
          controller.close()
        },
      }),
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new TextEncoder().encode('id: 8\nevent: log\ndata: {"type":"log","ts":2,"workspaceId":"default","serverId":"web","lines":[]}\n\n'))
        },
      }),
    ]

    let calls = 0
    const client = createClient({
      baseUrl: 'http://127.0.0.1:3999',
      fetch: (input) => {
        const url = new URL(String(input))
        seen.push({ since: url.searchParams.get('since'), attempt: calls })
        const body = bodies[Math.min(calls, bodies.length - 1)]!
        calls += 1
        return Promise.resolve(new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }))
      },
      retryDelayMs: async () => {},
    })

    const stream = client.events({ reconnect: true, logs: true })
    const ids: number[] = []
    for await (const frame of stream) {
      if (frame.type === 'log' && frame.id !== undefined)
        ids.push(frame.id)
      if (ids.length >= 2)
        break
    }

    expect(calls, 'a dropped stream must be reopened').toBe(2)
    expect(seen[0]!.since, 'the first connection has nothing to resume from').toBeNull()
    expect(seen[1]!.since, 'the retry must resume from the last frame it consumed').toBe('7')
    expect(ids, 'both runs deliver their frames, each with the id the stream assigned').toEqual([7, 8])
  })

  it('starts the backoff over after a connection that delivered frames, however it ended', async () => {
    const frame = 'id: 7\nevent: log\ndata: {"type":"log","ts":1,"workspaceId":"default","serverId":"web","lines":[]}\n\n'
    const down = () => Promise.reject(new TypeError('fetch failed'))
    const stream = (text: string, end: 'drop' | 'close') => () => {
      let sent = false
      return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          if (!sent && text.length > 0) {
            sent = true
            controller.enqueue(new TextEncoder().encode(text))
          }
          else if (end === 'drop') {
            controller.error(new TypeError('terminated'))
          }
          else {
            controller.close()
          }
        },
      }), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
    }
    const answers = [down, down, stream(frame, 'drop'), down, stream(frame, 'close'), stream('', 'close'), down]
    const waits: number[] = []
    const controller = new AbortController()
    const client = createClient({
      baseUrl: 'http://127.0.0.1:3999',
      fetch: () => answers[waits.length]!(),
      retryDelayMs: async (attempt) => {
        waits.push(attempt)
        if (waits.length === answers.length)
          controller.abort()
      },
    })
    for await (const _ of client.events({ reconnect: true, signal: controller.signal })) { /* read to the end */ }
    expect(waits).toEqual([1, 2, 1, 2, 1, 2, 3])
  })

  it('stops on a credential refusal instead of retrying it', async () => {
    let calls = 0
    // A real abort keeps the test from hanging if the refusal guard is removed: it fails on the count instead.
    const controller = new AbortController()
    const client = createClient({
      baseUrl: 'http://127.0.0.1:3999',
      fetch: () => {
        calls += 1
        return Promise.resolve(new Response(JSON.stringify({ message: 'authentication required', code: 'AUTH_REQUIRED' }), { status: 401, headers: { 'content-type': 'application/json' } }))
      },
      retryDelayMs: async () => {
        controller.abort()
      },
    })

    const outcome = await client.events({ reconnect: true, signal: controller.signal })
      .next()
      .then(() => null)
      .catch((error: unknown) => error)

    expect(calls, 'a 401 must not be retried').toBe(1)
    expect(outcome, 'the refusal surfaces to the caller').toBeInstanceOf(HomeHostedError)
    expect(outcome).toMatchObject({ status: 401 })
  }, 10_000)

  it('stops when the panel says the credential is gone', async () => {
    let calls = 0
    const client = createClient({
      baseUrl: 'http://127.0.0.1:3999',
      fetch: () => {
        calls += 1
        return Promise.resolve(new Response(JSON.stringify({ message: 'authentication required', code: 'AUTH_REQUIRED' }), { status: 401, headers: { 'content-type': 'application/json' } }))
      },
      retryDelayMs: async () => {},
    })

    const failure = await client.events({ reconnect: true })
      .next()
      .then(() => null)
      .catch((error: unknown) => error)

    expect(failure, 'a refused credential must surface, not be retried away').toBeInstanceOf(HomeHostedError)
    expect(failure).toMatchObject({ status: 401, code: 'AUTH_REQUIRED' })
    expect(calls, 'a 401 is not retried').toBe(1)
  })

  it('stops on any permanent 4xx, and retries only 408 and 429', async () => {
    for (const [status, code, retried] of [[403, 'TOKEN_SCOPE', false], [404, 'UNKNOWN_WORKSPACE', false], [400, 'INVALID_INPUT', false], [429, 'LOGIN_THROTTLED', true], [408, 'HTTP_EXCEPTION', true]] as const) {
      let calls = 0
      const client = createClient({
        baseUrl: 'http://127.0.0.1:3999',
        fetch: () => {
          calls += 1
          return Promise.resolve(new Response(JSON.stringify({ message: 'no', code }), { status: calls >= 3 ? 401 : status, headers: { 'content-type': 'application/json' } }))
        },
        retryDelayMs: async () => {},
      })
      const failure = await client.events({ reconnect: true }).next().then(() => null).catch((error: unknown) => error)
      expect(failure, String(status)).toBeInstanceOf(HomeHostedError)
      expect(calls, `${status} ${retried ? 'is' : 'is not'} retried`).toBe(retried ? 3 : 1)
    }
  })

  it('does not reconnect unless asked', async () => {
    let calls = 0
    const client = createClient({
      baseUrl: 'http://127.0.0.1:3999',
      fetch: () => {
        calls += 1
        return Promise.resolve(new Response(new ReadableStream<Uint8Array>({ start: c => c.close() }), { status: 200, headers: { 'content-type': 'text/event-stream' } }))
      },
      retryDelayMs: async () => {},
    })

    const frames = []
    for await (const frame of client.events())
      frames.push(frame)
    expect(frames).toEqual([])
    expect(calls).toBe(1)
  })
})
