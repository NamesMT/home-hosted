import type net from 'node:net'
import type { Runtime } from '#src/helpers/daemon'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest'

const originalHome = process.env.HHOSTED_HOME
const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-daemon-'))
process.env.HHOSTED_HOME = home

const { clearRuntime, isProcessAlive, newToken, probeRuntime, readRuntime, requestControl, requestShutdown, writeRuntime } = await import('#src/helpers/daemon')
const { runtimeSchema } = await import('#src/config/schema')

const servers: http.Server[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
})

afterAll(async () => {
  if (originalHome === undefined)
    delete process.env.HHOSTED_HOME
  else
    process.env.HHOSTED_HOME = originalHome
  await fs.promises.rm(home, { recursive: true, force: true })
})

const runFile = path.join(home, '.hh', 'run.json')

function validRuntime(overrides: Partial<Runtime> = {}): Runtime {
  return {
    version: '0.6.2',
    pid: process.pid,
    url: 'http://127.0.0.1:3999',
    probeUrl: 'http://127.0.0.1:3999',
    protocol: 'http',
    port: 3999,
    bindHost: '127.0.0.1',
    startedAt: Date.now(),
    projectDir: home,
    dataRoot: home,
    configPath: path.join(home, '.hh', 'default', 'servers.config.json'),
    logFile: path.join(home, '.hh', '.logs', 'home-hosted.log'),
    token: 'a-token',
    ...overrides,
  }
}

async function listener(status: number, options: { hang?: boolean, body?: string, onRequest?: (req: http.IncomingMessage) => void } = {}): Promise<string> {
  const server = http.createServer((req, res) => {
    options.onRequest?.(req)
    if (options.hang === true)
      return
    res.statusCode = status
    res.setHeader('content-type', 'application/json')
    res.end(options.body ?? 'x')
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as net.AddressInfo
  return `http://127.0.0.1:${address.port}`
}

describe('runtimeSchema', () => {
  it('accepts exactly the same JSON as the CLI reader for every field and boundary', async () => {
    const { isRuntimeRecord } = await import('#src/helpers/runtime-record')
    const valid = validRuntime()
    const samples: unknown[] = [valid, null, [], 1, {}, 'text', { ...valid, extra: true }]
    for (const key of Object.keys(valid)) {
      for (const value of [undefined, null, false, {}, [], '', 'x', '1', -1, 0, 1, 1.5, 65535, 65536, 1e20])
        samples.push(JSON.parse(JSON.stringify({ ...valid, [key]: value })))
    }
    for (const sample of samples)
      expect(isRuntimeRecord(sample), JSON.stringify(sample)).toBe(runtimeSchema.allows(sample))
  })

  it('accepts what the daemon writes', () => {
    expect(runtimeSchema(validRuntime())).not.toBeInstanceOf(type.errors)
  })

  it('rejects a file missing the parts `down` needs', () => {
    for (const key of ['token', 'probeUrl', 'pid', 'port'] as const) {
      const broken: Record<string, unknown> = { ...validRuntime() }
      delete broken[key]
      expect(runtimeSchema(broken), key).toBeInstanceOf(type.errors)
    }
  })

  it('rejects an out-of-range port and a token that is empty', () => {
    expect(runtimeSchema(validRuntime({ port: 70000 }))).toBeInstanceOf(type.errors)
    expect(runtimeSchema(validRuntime({ token: '' }))).toBeInstanceOf(type.errors)
  })

  it('rejects an undeclared key, so a foreign run.json is not mistaken for ours', () => {
    expect(runtimeSchema({ ...validRuntime(), unexpected: true })).toBeInstanceOf(type.errors)
  })
})

describe('run.json round trip', () => {
  it.each(['', '{"pid":'])('recovers interrupted run.lock content %j only after a grace period', (fragment) => {
    const lock = path.join(home, '.hh', 'run.lock')
    fs.mkdirSync(path.dirname(lock), { recursive: true })
    fs.writeFileSync(lock, fragment)
    const runtime = validRuntime()
    expect(() => writeRuntime(runtime)).toThrow()
    fs.utimesSync(lock, new Date(0), new Date(0))
    writeRuntime(runtime)
    expect(readRuntime()).toEqual(runtime)
    expect(fs.existsSync(lock)).toBe(false)
    clearRuntime(runtime)
  })

  it('refuses to overwrite a competing launch or rebind its listener', () => {
    const first = validRuntime()
    const other = { ...first, token: newToken() }
    writeRuntime(first)
    expect(() => writeRuntime(other, null)).toThrow()
    expect(() => writeRuntime(other, other)).toThrow()
    expect(readRuntime()).toEqual(first)
    clearRuntime(first)
  })

  it('leaves a replacement record alone, even after the same PID is reused', () => {
    const first = validRuntime()
    const replacement = { ...first, token: newToken() }
    writeRuntime(replacement)
    expect(clearRuntime(first)).toBe(false)
    expect(readRuntime()).toEqual(replacement)
    expect(clearRuntime({ ...replacement, startedAt: first.startedAt - 1 })).toBe(false)
    expect(clearRuntime({ ...replacement, pid: first.pid + 1 })).toBe(false)
    expect(clearRuntime(replacement)).toBe(true)
  })

  it('writes the file 0600, reads it back, and clears it', () => {
    const runtime = validRuntime({ token: newToken() })
    writeRuntime(runtime)

    expect(readRuntime()).toEqual(runtime)
    // Windows has no POSIX mode bits: `stat` reports 0o666 for any writable file.
    if (process.platform !== 'win32')
      expect(fs.statSync(runFile).mode & 0o777).toBe(0o600)

    clearRuntime(runtime)
    expect(readRuntime()).toBeNull()
    expect(fs.existsSync(runFile)).toBe(false)
  })

  it('reads a corrupt or foreign file as "no daemon" instead of throwing', () => {
    fs.mkdirSync(path.dirname(runFile), { recursive: true })
    fs.writeFileSync(runFile, 'not json')
    expect(readRuntime()).toBeNull()

    fs.writeFileSync(runFile, JSON.stringify({ pid: 1 }))
    expect(readRuntime()).toBeNull()
  })

  it('clearing a file that is not there is not an error', () => {
    fs.rmSync(runFile, { force: true })
    expect(() => clearRuntime(validRuntime())).not.toThrow()
  })
})

describe('newToken', () => {
  it('is long, url-safe and never repeats', () => {
    const token = newToken()
    expect(token).toMatch(/^[\w-]+$/)
    expect(token.length).toBeGreaterThanOrEqual(32)
    expect(newToken()).not.toBe(token)
  })
})

describe('isProcessAlive', () => {
  it('is true for this process and false for a reaped one', () => {
    expect(isProcessAlive(process.pid)).toBe(true)

    const child = spawnSync(process.execPath, ['-e', ''], { encoding: 'utf8' })
    expect(child.pid).toBeGreaterThan(0)
    expect(isProcessAlive(child.pid!)).toBe(false)
  })
})

describe('signal identity', () => {
  it('refuses a new birth time even inside the startup clock tolerance', async () => {
    const { inspectRuntime } = await import('#src/helpers/daemon')
    const runtime = validRuntime()
    const birth = runtime.startedAt - 100
    const read = (startMs: number) => async () => ({ startMs, zombie: false })
    const initial = await inspectRuntime(runtime, undefined, read(birth))
    expect(initial).toEqual({ liveness: 'live', birthMs: birth })
    expect((await inspectRuntime(runtime, initial.birthMs, read(birth + 20))).liveness).toBe('recycled')
    expect((await inspectRuntime(runtime, initial.birthMs, async () => null)).liveness).toBe('unknown')
    expect((await inspectRuntime(runtime, initial.birthMs, read(birth))).liveness).toBe('live')
  })
})

describe('probeRuntime', () => {
  it('reports a reachable panel as up and not degraded', async () => {
    const probeUrl = await listener(200)
    expect(await probeRuntime(validRuntime({ probeUrl }))).toMatchObject({ reachable: true, degraded: false })
  })

  it('reads a 503 as reachable but degraded — a crashed autostart server is still serving', async () => {
    const probeUrl = await listener(503)
    expect(await probeRuntime(validRuntime({ probeUrl }))).toMatchObject({ reachable: true, degraded: true })
  })

  it('reports an unreachable port as down', async () => {
    // Port 1 is privileged and nothing listens there for a test runner.
    const probe = await probeRuntime(validRuntime({ probeUrl: 'http://127.0.0.1:1' }), 500)
    expect(probe).toMatchObject({ reachable: false, degraded: false })
  })

  it('gives up on a listener that accepts but never answers', async () => {
    const probeUrl = await listener(200, { hang: true })
    const started = Date.now()
    expect(await probeRuntime(validRuntime({ probeUrl }), 300)).toMatchObject({ reachable: false, degraded: false })
    expect(Date.now() - started).toBeLessThan(5000)
  })

  it('carries the server count when the panel answers with one', async () => {
    const body = JSON.stringify({ status: 'ok', uptimeMs: 1, servers: { total: 3, running: 2 } })
    const probeUrl = await listener(200, { body })
    expect(await probeRuntime(validRuntime({ probeUrl }))).toMatchObject({ servers: { total: 3, running: 2 } })
  })

  it('reports no count rather than zero when the panel did not send one', async () => {
    const probeUrl = await listener(200, { body: JSON.stringify({ status: 'ok', uptimeMs: 1 }) })
    expect(await probeRuntime(validRuntime({ probeUrl }))).toMatchObject({ servers: null })
  })
})

describe('requestShutdown', () => {
  it('pOSTs the run.json token to /_hh/shutdown and treats 2xx as accepted', async () => {
    let seenPath: string | undefined
    let seenToken: string | undefined
    const probeUrl = await listener(204, {
      onRequest: (req) => {
        seenPath = req.url
        seenToken = req.headers['x-home-hosted-token'] as string | undefined
      },
    })

    expect(await requestShutdown(validRuntime({ probeUrl, token: 'secret-token' }))).toBe(true)
    expect(seenPath).toBe('/_hh/shutdown')
    expect(seenToken).toBe('secret-token')
  })

  it('names the agent that runs the CLI, so stopping the panel is not put down to a person', async () => {
    let label: unknown
    const probeUrl = await listener(204, { onRequest: (req) => { label = req.headers['x-home-hosted-client'] } })
    vi.stubEnv('HHOSTED_CLIENT', 'dsh')
    try {
      await requestShutdown(validRuntime({ probeUrl }))
    }
    finally {
      vi.unstubAllEnvs()
    }
    expect(label).toBe('dsh')
  })

  it('refuses a status the panel did not accept', async () => {
    const probeUrl = await listener(403)
    expect(await requestShutdown(validRuntime({ probeUrl }))).toBe(false)
  })

  it('is false when nothing is listening', async () => {
    expect(await requestShutdown(validRuntime({ probeUrl: 'http://127.0.0.1:1' }), 500)).toBe(false)
  })
})

describe('requestControl', () => {
  it('ignores invalid workspace paths from older or malformed probes', async () => {
    const probeUrl = await listener(200, { body: '{"defaultWorkspaceId":"../other"}' })
    expect(await probeRuntime(validRuntime({ probeUrl }))).not.toHaveProperty('defaultWorkspaceId')
  })

  it('keeps local credentials off the global agent, which can have an environment proxy', async () => {
    const probeUrl = await listener(200)
    const connect = vi.spyOn(http.globalAgent, 'createConnection')
    try {
      expect((await probeRuntime(validRuntime({ probeUrl }))).reachable).toBe(true)
      expect(connect).not.toHaveBeenCalled()
    }
    finally {
      connect.mockRestore()
    }
  })

  it('reuses the local connection and reads live auth even on a degraded panel', async () => {
    const sockets = new Set()
    const seen: string[] = []
    const probeUrl = await listener(503, {
      body: '{"authRequired":false,"defaultWorkspaceId":"lab-1"}',
      onRequest: (req) => {
        sockets.add(req.socket)
        seen.push(`${req.method} ${req.url}`)
      },
    })
    const runtime = validRuntime({ probeUrl })
    expect(await probeRuntime(runtime)).toMatchObject({ degraded: true, authRequired: false, defaultWorkspaceId: 'lab-1' })
    expect(await requestControl(runtime, '/_hh/servers', 1000, 'GET')).toMatchObject({ status: 503 })
    expect(await requestControl(runtime, '/_hh/mcp', 1000, 'POST', {})).toMatchObject({ status: 503 })
    expect(seen).toEqual(['GET /healthz', 'GET /_hh/servers', 'POST /_hh/mcp'])
    expect(sockets.size).toBe(1)
  })

  async function jsonListener(body: unknown): Promise<{ url: string, seen: { path?: string, token?: string } }> {
    const seen: { path?: string, token?: string } = {}
    const server = http.createServer((req, res) => {
      seen.path = req.url
      seen.token = req.headers['x-home-hosted-token'] as string | undefined
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(body))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as net.AddressInfo
    return { url: `http://127.0.0.1:${address.port}`, seen }
  }

  it('posts the run.json token to the given path and reads the JSON body', async () => {
    const { url, seen } = await jsonListener({ ok: true })
    const answer = await requestControl(validRuntime({ probeUrl: url, token: 'local-token' }), '/_hh/servers/web/start')

    expect(seen.path).toBe('/_hh/servers/web/start')
    expect(seen.token).toBe('local-token')
    expect(answer).toEqual({ status: 200, body: { ok: true } })
  })

  it('keeps the status when the body is not JSON, and reports an unreachable panel as null', async () => {
    const notJson = await listener(403)
    expect(await requestControl(validRuntime({ probeUrl: notJson }), '/_hh/servers/web/stop')).toEqual({ status: 403, body: null })
    expect(await requestControl(validRuntime({ probeUrl: 'http://127.0.0.1:1' }), '/_hh/servers/web/stop', 500)).toBeNull()
  })

  /** `timeoutMs` covers the request only; a socket cut mid-body must still settle the promise. */
  it('settles when the response is cut after its headers', async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(200, { 'content-type': 'application/json', 'content-length': '1000' })
      res.write('{"ok":')
      setTimeout(() => res.socket?.destroy(), 20)
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as net.AddressInfo

    const settled = await Promise.race([
      requestControl(validRuntime({ probeUrl: `http://127.0.0.1:${port}` }), '/_hh/servers/web/stop', 5000),
      // The request timeout is 5s; a hang would show up well before this.
      new Promise(resolve => setTimeout(resolve, 3000, 'HUNG')),
    ])

    expect(settled).toBeNull()
  })
})
