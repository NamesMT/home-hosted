import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { probeHealth, probeHttp, probeTcp } from '#src/providers/health-check'
import { hasOpenssl } from '../support/capabilities'

const servers: Array<{ close: () => Promise<void> }> = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => server.close()))
})

async function httpServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<number> {
  const server = http.createServer(handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  servers.push({ close: () => new Promise<void>(resolve => server.close(() => resolve())) })
  return port
}

/** Self-signed on purpose: fetch cannot accept one, which is why the probe speaks https directly. */
let tlsPair: { cert: string, key: string } | null = null
function selfSigned(): { cert: string, key: string } {
  if (tlsPair !== null)
    return tlsPair
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-probe-'))
  try {
    execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem'), '-days', '3', '-subj', '/CN=localhost'], { stdio: 'ignore' })
    tlsPair = { cert: fs.readFileSync(path.join(dir, 'c.pem'), 'utf8'), key: fs.readFileSync(path.join(dir, 'k.pem'), 'utf8') }
  }
  finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
  return tlsPair
}

async function httpsServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => void): Promise<number> {
  const { cert, key } = selfSigned()
  const server = https.createServer({ cert, key }, handler)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  servers.push({ close: () => new Promise<void>(resolve => server.close(() => resolve())) })
  return port
}

async function tcpServer(): Promise<number> {
  const server = net.createServer(socket => socket.end())
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const port = (server.address() as net.AddressInfo).port
  servers.push({ close: () => new Promise<void>(resolve => server.close(() => resolve())) })
  return port
}

const defaults = { scheme: 'http' as const, allowInvalidCert: false, path: '/', method: 'GET' as const, expectStatusBelow: 400, expectBody: '' }
const secureDefaults = { ...defaults, scheme: 'https' as const }

describe('probeHttp', () => {
  it('passes on a 2xx and reports timing', async () => {
    const port = await httpServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('ok')
    })

    const result = await probeHttp('127.0.0.1', port, { ...defaults, timeoutMs: 2000 })
    expect(result.healthy).toBe(true)
    expect(result.detail).toBe('HTTP 200')
    expect(result.ms).toBeGreaterThanOrEqual(0)
  })

  it('fails on a 5xx by default', async () => {
    const port = await httpServer((_req, res) => {
      res.writeHead(503)
      res.end('nope')
    })

    const result = await probeHttp('127.0.0.1', port, { ...defaults, timeoutMs: 2000 })
    expect(result.healthy).toBe(false)
    expect(result.detail).toContain('503')
  })

  it('treats a null expected status as "not set", so a cleared field works', async () => {
    const port = await httpServer((_req, res) => {
      res.writeHead(200)
      res.end('ok')
    })

    expect((await probeHttp('127.0.0.1', port, { ...defaults, expectStatus: null, timeoutMs: 2000 })).healthy).toBe(true)
  })

  it('honours an exact expected status', async () => {
    const port = await httpServer((_req, res) => {
      res.writeHead(302, { Location: '/' })
      res.end()
    })

    expect((await probeHttp('127.0.0.1', port, { ...defaults, expectStatus: 302, timeoutMs: 2000 })).healthy).toBe(true)
    expect((await probeHttp('127.0.0.1', port, { ...defaults, expectStatus: 200, timeoutMs: 2000 })).healthy).toBe(false)
  })

  it('checks a body substring when asked', async () => {
    const port = await httpServer((_req, res) => {
      res.writeHead(200)
      res.end('{"status":"ready"}')
    })

    expect((await probeHttp('127.0.0.1', port, { ...defaults, expectBody: '"status"', timeoutMs: 2000 })).healthy).toBe(true)
    const missing = await probeHttp('127.0.0.1', port, { ...defaults, expectBody: 'absent', timeoutMs: 2000 })
    expect(missing.healthy).toBe(false)
    expect(missing.detail).toContain('does not contain')
  })

  it('reports that a HEAD skipped the body check rather than passing silently', async () => {
    const port = await httpServer((_req, res) => {
      res.writeHead(200)
      res.end('body')
    })

    const head = await probeHttp('127.0.0.1', port, { ...defaults, method: 'HEAD', expectBody: 'body', timeoutMs: 2000 })
    expect(head.healthy).toBe(true)
    expect(head.detail, 'the card and log read this line').toContain('body check was skipped')

    const plain = await probeHttp('127.0.0.1', port, { ...defaults, method: 'HEAD', expectBody: '', timeoutMs: 2000 })
    expect(plain.healthy).toBe(true)
    expect(plain.detail).not.toContain('skipped')

    const get = await probeHttp('127.0.0.1', port, { ...defaults, method: 'GET', expectBody: 'not-in-the-body', timeoutMs: 2000 })
    expect(get.healthy).toBe(false)
    expect(get.detail).toContain('does not contain')
  })

  it('stops reading a body that never ends, instead of taking the process down', async () => {
    const chunk = 'x'.repeat(64 * 1024)
    const port = await new Promise<number>((resolve) => {
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        const timer = setInterval(() => res.write(chunk), 1)
        res.on('close', () => clearInterval(timer))
      })
      server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port))
      servers.push({ close: () => new Promise<void>((done) => { server.close(() => done()) }) })
    })

    const result = await probeHttp('127.0.0.1', port, { ...defaults, timeoutMs: 5000 })
    expect(result.healthy).toBe(true)
    expect(result.detail).toBe('HTTP 200')

    const missing = await probeHttp('127.0.0.1', port, { ...defaults, expectBody: 'not-in-any-chunk', timeoutMs: 5000 })
    expect(missing.healthy).toBe(false)
    expect(missing.detail).toContain('does not contain')
  })

  /** `http.request`'s timeout resets on every byte, so only an absolute deadline ends a dripping server. */
  it('gives up on a server that drips forever, within the timeout it was given', async () => {
    const port = await new Promise<number>((resolve) => {
      const server = http.createServer((_req, res) => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        // Headers arrive, then one byte every 100ms — never idle long enough for the socket
        // timeout, never finishing.
        res.write('x')
        const timer = setInterval(() => res.write('x'), 100)
        res.on('close', () => clearInterval(timer))
      })
      server.listen(0, '127.0.0.1', () => resolve((server.address() as net.AddressInfo).port))
      servers.push({ close: () => new Promise<void>((done) => { server.close(() => done()) }) })
    })

    const started = Date.now()
    const result = await probeHttp('127.0.0.1', port, { ...defaults, timeoutMs: 400 })
    const elapsed = Date.now() - started

    expect(result.healthy).toBe(false)
    expect(result.detail).toContain('request failed')
    expect(elapsed, 'settled on its own deadline').toBeLessThan(2000)
  })

  it.runIf(hasOpenssl)('probes https, and only accepts the certificate when told to', async () => {
    const port = await httpsServer((_req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/plain' })
      res.end('secure')
    })

    const verified = await probeHttp('127.0.0.1', port, { ...secureDefaults, timeoutMs: 2000 })
    expect(verified.healthy, 'a self-signed certificate is not trusted by default').toBe(false)

    const accepted = await probeHttp('127.0.0.1', port, { ...secureDefaults, allowInvalidCert: true, expectBody: 'secure', timeoutMs: 2000 })
    expect(accepted.healthy).toBe(true)
    expect(accepted.detail).toBe('HTTP 200')

    const wrongScheme = await probeHttp('127.0.0.1', port, { ...defaults, timeoutMs: 2000 })
    expect(wrongScheme.healthy).toBe(false)
  })

  it('reports a refused connection', async () => {
    const result = await probeHttp('127.0.0.1', 9, { ...defaults, timeoutMs: 500 })
    expect(result.healthy).toBe(false)
    expect(result.detail).toContain('request failed')
  })
})

describe('probeTcp', () => {
  it('passes when something accepts and fails when nothing does', async () => {
    const port = await tcpServer()
    expect((await probeTcp('127.0.0.1', port, 500)).healthy).toBe(true)
    expect((await probeTcp('127.0.0.1', 9, 300)).healthy).toBe(false)
  })
})

describe('probeHealth', () => {
  it('uses the http check when configured', async () => {
    const port = await httpServer((_req, res) => {
      res.writeHead(200)
      res.end('ready')
    })

    const result = await probeHealth({
      mode: 'http',
      hosts: ['127.0.0.1'],
      port,
      timeoutMs: 2000,
      http: { ...defaults, expectBody: 'ready' },
    })
    expect(result.healthy).toBe(true)
    // A TCP connect is equally healthy, so the detail is what proves the http probe ran.
    expect(result.detail, 'the http probe reports the status line').toContain('HTTP 200')
  })

  it('tries each candidate host until one answers', async () => {
    const port = await tcpServer()
    const result = await probeHealth({
      mode: 'port',
      hosts: ['192.0.2.1', '127.0.0.1'],
      port,
      timeoutMs: 400,
      http: defaults,
    })
    expect(result.healthy).toBe(true)
  })

  it('reports unhealthy once every host has been tried', async () => {
    const port = await tcpServer()
    const defaults = { scheme: 'http' as const, allowInvalidCert: false, path: '/', method: 'GET' as const, expectBody: '', expectStatusBelow: 400, expectStatus: null }

    // The loop has to keep walking: the first host is unroutable and times out, the second refuses
    // immediately. Reporting the first result would be the bug.
    const answer = await probeHealth({
      mode: 'port',
      hosts: ['192.0.2.1', '127.0.0.1'],
      port,
      timeoutMs: 400,
      http: defaults,
    })
    expect(answer.healthy).toBe(true)

    // probeTcp's detail names no host, so the first and last failures cannot be told apart.
    const refused = await probeHealth({
      mode: 'port',
      hosts: ['192.0.2.1', '127.0.0.1'],
      port: 9,
      timeoutMs: 400,
      http: defaults,
    })
    expect(refused.healthy).toBe(false)
    expect(refused.detail, 'the loop returned its own placeholder, not a probe result').not.toBe('not probed')
  })
})
