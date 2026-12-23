import { afterEach, describe, expect, it, vi } from 'vitest'
import { endpointAnswers, waitForEndpoint } from '#src/shared/endpoint'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('waitForEndpoint', () => {
  it('returns as soon as the endpoint answers, without waiting out the timeout', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)

    const started = Date.now()
    await expect(waitForEndpoint('http://127.0.0.1:3999', 5_000)).resolves.toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(Date.now() - started, 'it must not sleep after a success').toBeLessThan(1_000)
  })

  it('asks a route that needs no session, so it works before signing in', async () => {
    // Typed explicitly: `vi.fn` infers an empty parameter tuple from the arrow, so indexing the
    // recorded calls does not typecheck.
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async () => new Response('{}', { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    await waitForEndpoint('http://127.0.0.1:3999')
    const [url, init] = fetchMock.mock.calls[0] ?? []
    expect(url).toBe('http://127.0.0.1:3999/api/auth/session')
    // `no-store`: a cached 200 from before the move would make this return immediately and wrongly.
    expect(init?.cache).toBe('no-store')
  })

  it('takes a hidden answer from another origin, and only there', async () => {
    const fetchMock = vi.fn<(input: string, init?: RequestInit) => Promise<Response>>(async () => ({ ok: false, type: 'opaque' }) as Response)
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('location', { origin: 'http://127.0.0.1:3999' })
    expect(await endpointAnswers('http://127.0.0.1:4000')).toBe(true)
    expect(fetchMock.mock.calls[0]?.[1]?.mode).toBe('no-cors')

    fetchMock.mockResolvedValue(new Response('', { status: 503 }))
    expect(await endpointAnswers('http://127.0.0.1:3999')).toBe(false)
    expect(fetchMock.mock.calls[1]?.[1]?.mode).toBeUndefined()
  })

  it('gives up after the timeout when the endpoint never answers', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('ECONNREFUSED') }))
    const started = Date.now()
    await expect(waitForEndpoint('http://127.0.0.1:3999', 300)).resolves.toBe(false)
    expect(Date.now() - started).toBeGreaterThanOrEqual(250)
    // Fail fast here rather than hang until vitest's own timeout.
  }, 5_000)
})
