import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AuthRequiredError,
  backupDownloadUrl,
  clearProxyCertificate,
  createAccount,
  createBackup,
  createBackupBody,
  ddnsView,
  deleteBackup,
  disableAuth,
  failureMessage,
  fetchJobLog,
  fetchProxy,
  fetchServerUsage,
  fetchSession,
  fetchSettings,
  fetchWslTemperature,
  installProxyEngine,
  installWslTemperature,
  login,
  logout,
  patchProxy,
  proxyAction,
  removeWslTemperature,
  restoreBody,
  restoreStoredBackup,
  retryProxyCertificate,
  revertProxy,
  revertUi,
  revokeAccount,
  setJobSecrets,
  setMySecret,
  startProxy,
  stopProxy,
  uploadProxyCertificate,
  uploadUi,
} from '#src/shared/api-client'
import { makeFixture, makeView } from '../api/fixture'

afterEach(() => {
  vi.unstubAllGlobals()
})

function stub(body: unknown, status = 200): ReturnType<typeof vi.fn> {
  const mock = vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', mock)
  return mock
}

function lastCall(mock: ReturnType<typeof vi.fn>): [string, RequestInit | undefined] {
  return mock.mock.calls.at(-1) as unknown as [string, RequestInit | undefined]
}

// Captured from the fixture, not hand-written, so it pins the client rather than a guess at the contract.
const proxyPayload = {
  config: {
    email: '',
    engine: 'caddy',
    dns01: {
      resolvers: [],
      enabled: false,
    },
    certificates: [],
    routes: [],
    httpsPort: 443,
    httpPort: 80,
    enabled: false,
    staging: false,
  },
  engine: {
    id: 'caddy',
    installed: false,
    version: null,
    source: null,
    path: null,
    bytes: null,
    error: null,
  },
  engines: [
    {
      id: 'caddy',
      label: 'Caddy',
      docsUrl: 'https://caddyserver.com/docs/',
      releaseUrl: 'https://github.com/caddyserver/caddy/releases',
      acme: true,
      internalCa: true,
      dns01: true,
      tcp: false,
    },
  ],
  status: {
    state: 'off',
    pid: null,
    urls: [],
    certExpiryDays: null,
    since: null,
    lastError: null,
  },
  routes: [],
  certificates: [],
  dnsAccounts: [],
} as const

describe('request', () => {
  it('parses a JSON body and sends the JSON content type', async () => {
    const mock = stub({ ok: true })
    await expect(fetchSettings()).resolves.toEqual({ ok: true })
    const [, init] = lastCall(mock)
    expect(init?.headers).toMatchObject({ 'Content-Type': 'application/json' })
  })

  it('handles an empty body without throwing on the parse', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 200 })))
    await expect(logout()).resolves.toBeNull()
  })

  it('reports the status of a failure whose body is not JSON, rather than a SyntaxError', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('404 Not Found', { status: 404 })))
    await expect(fetchSettings()).rejects.toThrow('request failed with 404')
    vi.stubGlobal('fetch', vi.fn(async () => new Response('not json at all', { status: 500 })))
    await expect(disableAuth()).rejects.toThrow('request failed with 500')
  })

  it('turns the envelope into an Error, and the bare `error` field too', async () => {
    stub({ message: 'nope', code: 'X', detail: null }, 400)
    await expect(fetchSettings()).rejects.toThrow('nope')
    stub({ error: 'bare shape' }, 403)
    await expect(fetchSettings()).rejects.toThrow('bare shape')
    stub({ detail: null }, 500)
    await expect(fetchSettings()).rejects.toThrow('request failed with 500')
  })

  it('throws AuthRequiredError for the 401 the SPA routes on', async () => {
    stub({ message: 'authentication required', code: 'AUTH_REQUIRED', detail: null }, 401)
    await expect(fetchSession()).rejects.toBeInstanceOf(AuthRequiredError)
  })
})

/** A DetailedError answers `{ message, code, detail }`; a lifecycle refusal answers `{ ok: false, error }` (409). */
describe('failureMessage', () => {
  it('prefers the thrown-error envelope', () => {
    expect(failureMessage({ message: 'body: port must be 1..65535', code: 'INVALID_INPUT', detail: null }, 400))
      .toBe('body: port must be 1..65535')
  })

  it('reads the lifecycle envelope, which carries `error` and no `message`', () => {
    expect(failureMessage({ ok: false, error: 'port 3000 is already in use (pid 2409394)', code: 'ACTION_FAILED' }, 409))
      .toBe('port 3000 is already in use (pid 2409394)')
    expect(failureMessage({ ok: false, error: 'server "web" is disabled', code: 'ACTION_FAILED' }, 409))
      .toBe('server "web" is disabled')
  })

  it('falls back to the status when there is no sentence to show', () => {
    expect(failureMessage(null, 502)).toBe('request failed with 502')
    expect(failureMessage({}, 409)).toBe('request failed with 409')
    expect(failureMessage({ error: '' }, 409)).toBe('request failed with 409')
  })
})

describe('the ddns contract is validated at the boundary', () => {
  it('accepts what the panel actually sends and rejects a payload that is not one', async () => {
    const created = await makeFixture({ views: [makeView('web')] })
    try {
      const real = await (await created.app.request('/api/ddns')).json()
      await expect(ddnsView(real)).resolves.toMatchObject({ credentials: [] })
      await expect(ddnsView({ nonsense: true })).rejects.toThrow(/ddns contract mismatch/)
      await expect(ddnsView(null)).rejects.toThrow(/ddns contract mismatch/)
    }
    finally {
      await created.cleanup()
    }
  })
})

describe('the proxy contract is validated at the boundary', () => {
  it('accepts a real payload and rejects a malformed one', async () => {
    stub(proxyPayload)
    await expect(fetchProxy()).resolves.toMatchObject({ status: { state: 'off' } })
    stub({ nonsense: true })
    await expect(fetchProxy()).rejects.toThrow(/proxy contract mismatch/)
  })

  it('builds the action URL and the certificate URLs', async () => {
    let mock = stub(proxyPayload)
    await startProxy(); expect(lastCall(mock)[0]).toBe('/api/proxy/start')
    mock = stub(proxyPayload)
    await stopProxy(); expect(lastCall(mock)[0]).toBe('/api/proxy/stop')
    mock = stub(proxyPayload)
    await revertProxy(); expect(lastCall(mock)[0]).toBe('/api/proxy/revert')
    mock = stub(proxyPayload)
    // A route id, not a certificate id: the retry is per route.
    await retryProxyCertificate('a/b'); expect(lastCall(mock)[0]).toBe('/api/proxy/routes/a%2Fb/retry-certificate')
    mock = stub(proxyPayload)
    await clearProxyCertificate('x'); expect(lastCall(mock)[1]?.method).toBe('DELETE')
  })

  it('sends a patch body and the engine version', async () => {
    let mock = stub(proxyPayload)
    await patchProxy({ enabled: true })
    expect(lastCall(mock)[1]?.method).toBe('PATCH')
    expect(lastCall(mock)[1]?.body).toBe(JSON.stringify({ enabled: true }))
    mock = stub(proxyPayload)
    await installProxyEngine('1.2.3')
    expect(lastCall(mock)[1]?.body).toBe(JSON.stringify({ version: '1.2.3' }))
  })

  it('sends a certificate as a JSON body, and a UI as multipart', async () => {
    const mock = stub(proxyPayload)
    await uploadProxyCertificate('id', 'label', 'CERT', 'KEY')
    expect(lastCall(mock)[1]?.method).toBe('PUT')
    expect(JSON.parse(String(lastCall(mock)[1]?.body))).toMatchObject({ label: 'label', certificate: 'CERT' })

    // A `FormData` body must not carry the JSON content type — the runtime sets the boundary.
    const mock2 = vi.fn(async () => new Response(JSON.stringify({ ok: true, meta: null, ui: {} }), { status: 200 }))
    vi.stubGlobal('fetch', mock2)
    await uploadUi(new File(['x'], 'ui.zip'))
    const init = lastCall(mock2)[1]
    expect(init?.body).toBeInstanceOf(FormData)
    expect(init?.headers).toBeUndefined()
  })

  it('rejects a certificate the schema refuses, before sending it', async () => {
    // The label may be empty (the schema defaults it); a certificate or key may not.
    const ok = stub(proxyPayload)
    await expect(uploadProxyCertificate('id', '', 'CERT', 'KEY')).resolves.toBeDefined()
    expect(ok, 'an empty label is valid').toHaveBeenCalledTimes(1)

    const mock = vi.fn()
    vi.stubGlobal('fetch', mock)
    await expect(uploadProxyCertificate('id', 'label', '', 'KEY')).rejects.toThrow()
    expect(mock, 'a body without a certificate must not reach the server').not.toHaveBeenCalled()
  })
})

describe('auth and backups', () => {
  it('sends currentSecret, and refuses to send a change without it', async () => {
    let mock = stub({ ok: true })
    expect(() => setMySecret(undefined, 'new-one')).toThrow()
    expect(mock, 'the panel would refuse it').not.toHaveBeenCalled()
    mock = stub({ ok: true })
    await setMySecret('old-one', 'new-one')
    expect(JSON.parse(String(lastCall(mock)[1]?.body))).toEqual({ currentSecret: 'old-one', newSecret: 'new-one' })
  })

  it('creates and revokes an account through its own routes', async () => {
    const created = stub({ account: { id: 'teammate' }, secret: 'hh_generated' })
    await createAccount({ id: 'teammate', scopes: ['read'] })
    expect(lastCall(created)[0]).toBe('/api/auth/accounts')
    expect(lastCall(created)[1]?.method).toBe('POST')

    const revoked = stub({ ok: true })
    await revokeAccount('a b')
    expect(lastCall(revoked)[0], 'the id is encoded into the path').toBe('/api/auth/accounts/a%20b')
    expect(lastCall(revoked)[1]?.method).toBe('DELETE')
  })

  it('validates the body shape before sending it', async () => {
    const mock = stub({ authenticated: true })
    await expect(login('default', 'a-good-password')).resolves.toBeDefined()
    expect(mock).toHaveBeenCalledTimes(1)

    const fresh = vi.fn(async () => new Response(JSON.stringify({ message: 'invalid account id or secret', code: 'LOGIN_FAILED', detail: null }), { status: 401 }))
    vi.stubGlobal('fetch', fresh)
    // Throws synchronously: the schema check runs before any promise exists.
    expect(() => login('default', '')).toThrow('secret')
    expect(() => login('', 'a-good-password')).toThrow('id')
    expect(fresh, 'neither reached the server').not.toHaveBeenCalled()
  })

  it('encodes names in a URL and a delete', async () => {
    expect(backupDownloadUrl('a b.zip')).toBe('/api/backups/a%20b.zip/download')
    const mock = stub({ ok: true })
    await deleteBackup('a/b.zip')
    expect(lastCall(mock)[0]).toBe('/api/backups/a%2Fb.zip')
    expect(lastCall(mock)[1]?.method).toBe('DELETE')
  })

  it('asks for a job log with only the filters it was given', async () => {
    const mock = stub({ jobId: 'backup', enabled: true, sizeBytes: 0, files: [], lines: [] })
    await fetchJobLog('backup', {}, null)
    expect(lastCall(mock)[0]).toBe('/api/jobs/backup/log')

    await fetchJobLog('a b', { tail: 100, stream: 'stderr', search: 'boom' }, null)
    const url = lastCall(mock)[0]
    expect(url).toContain('/api/jobs/a%20b/log?')
    expect(url).toContain('tail=100')
    expect(url).toContain('stream=stderr')
    expect(url).toContain('search=boom')

    // An empty string is not a filter: the route reads it as one matching nothing, so it is omitted.
    await fetchJobLog('backup', { search: '', stream: '' }, null)
    expect(lastCall(mock)[0]).toBe('/api/jobs/backup/log')
  })

  /** Both stores are one file, so a call on the wrong route would seem to work and write a key nothing reads. */
  it('writes a job\'s secret values through its own route', async () => {
    const mock = stub({ ok: true })
    await setJobSecrets('a/b', { set: { TOKEN: 'x' }, unset: ['OLD'] }, null)
    expect(lastCall(mock)[0]).toBe('/api/jobs/a%2Fb/secrets')
    expect(lastCall(mock)[1]?.method).toBe('PUT')
    expect(JSON.parse(lastCall(mock)[1]?.body as string)).toEqual({ set: { TOKEN: 'x' }, unset: ['OLD'] })
  })

  it('carries only the restore options that were given', async () => {
    expect(restoreBody({})).toEqual({})
    expect(restoreBody({ password: '' })).toEqual({})
    expect(restoreBody({ password: 'p', include: ['a'] })).toEqual({ password: 'p', include: ['a'] })
  })

  it('sends a restore selection in either direction, and refuses an empty one', async () => {
    expect(restoreBody({ exclude: ['global:secrets'] })).toEqual({ exclude: ['global:secrets'] })
    expect(restoreBody({ include: ['workspace:default'], exclude: ['workspace:default:secrets'] }))
      .toEqual({ include: ['workspace:default'], exclude: ['workspace:default:secrets'] })
    expect(() => restoreBody({ include: [] })).toThrow('nothing is selected')
    expect(() => restoreBody({ exclude: [] })).toThrow('nothing is excluded')

    const mock = stub({ items: [] })
    await restoreStoredBackup('x.zip', true, { exclude: ['global:secrets'] })
    expect(JSON.parse(String(lastCall(mock)[1]?.body))).toEqual({ name: 'x.zip', exclude: ['global:secrets'] })
  })

  it('sends a create selection in either direction, and refuses an empty one', async () => {
    const mock = stub({ file: { name: 'x.zip' } })
    await createBackup({ exclude: ['global:secrets'] })
    expect(lastCall(mock)[0]).toBe('/api/backups')
    expect(lastCall(mock)[1]?.method).toBe('POST')
    expect(JSON.parse(String(lastCall(mock)[1]?.body))).toEqual({ exclude: ['global:secrets'] })

    expect(createBackupBody({ password: '', include: ['a'], exclude: ['a:b'] })).toEqual({ include: ['a'], exclude: ['a:b'] })

    expect(() => createBackupBody({ include: [] })).toThrow('nothing is selected')
    expect(() => createBackupBody({ exclude: [] })).toThrow('nothing is excluded')
  })

  it('turns the guard off with DELETE, keeping the accounts', async () => {
    const mock = stub({ ok: true })
    await disableAuth()
    expect(lastCall(mock)[0]).toBe('/api/auth/password')
    expect(lastCall(mock)[1]?.method).toBe('DELETE')
  })

  it('reverts a UI with DELETE', async () => {
    const mock = stub({ ok: true, removed: true, ui: {} })
    await revertUi()
    expect(lastCall(mock)[1]?.method).toBe('DELETE')
  })

  it('exposes proxyAction for each verb', async () => {
    const mock = stub(proxyPayload)
    await proxyAction('apply')
    expect(lastCall(mock)[0]).toBe('/api/proxy/apply')
  })
})

/** The `download` query is consent: without it the panel answers `needsDownload` instead of installing a binary. */
describe('the WSL temperature bridge', () => {
  const status = { wsl: true, supported: true, configured: false, scriptWritten: false, libraryPresent: false, scriptPath: null }

  it('asks for the state', async () => {
    const mock = vi.fn(async () => new Response(JSON.stringify(status), { status: 200 }))
    vi.stubGlobal('fetch', mock)
    await expect(fetchWslTemperature()).resolves.toMatchObject({ supported: true })
    expect(lastCall(mock)[0]).toBe('/api/host/temperature')
  })

  it('posts without consent by default, and with it only when asked', async () => {
    const mock = vi.fn(async () => new Response(JSON.stringify(status), { status: 200 }))
    vi.stubGlobal('fetch', mock)

    await installWslTemperature()
    const [plainUrl, plainInit] = lastCall(mock)
    expect(plainUrl, 'no consent must mean no download query').toBe('/api/host/temperature')
    expect(plainInit?.method).toBe('POST')

    await installWslTemperature({ download: true })
    expect(lastCall(mock)[0], 'consent travels as the query the route reads').toBe('/api/host/temperature?download=true')
  })

  it('deletes through the same path', async () => {
    const mock = vi.fn(async () => new Response(JSON.stringify(status), { status: 200 }))
    vi.stubGlobal('fetch', mock)
    await removeWslTemperature()
    const [url, init] = lastCall(mock)
    expect(url).toBe('/api/host/temperature')
    expect(init?.method).toBe('DELETE')
  })
})

describe('fetchServerUsage', () => {
  const answer = (status: number, body: unknown): void => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })))
  }

  it('asks for the window in the workspace named, and takes a newer panel\'s extra fields', async () => {
    const body = { bucketMs: 300_000, from: 0, to: 1, points: [], events: [{ ts: 1, type: 'something-new' }], extra: true }
    answer(200, body)
    await expect(fetchServerUsage('web', 168, 'media')).resolves.toMatchObject({ events: [{ type: 'something-new' }] })
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe('/api/servers/web/usage?hours=168&workspace=media')
  })

  it('answers null from a panel without the route, and still says when a server is unknown', async () => {
    answer(404, { code: 'NOT_FOUND', message: 'no route' })
    await expect(fetchServerUsage('web', 24)).resolves.toBeNull()
    answer(404, { code: 'UNKNOWN_SERVER', message: 'unknown server "web"' })
    await expect(fetchServerUsage('web', 24)).rejects.toThrow('unknown server')
    answer(500, { message: 'broken' })
    await expect(fetchServerUsage('web', 24)).rejects.toThrow('broken')
  })
})
