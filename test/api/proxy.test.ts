import type { Fixture } from './fixture'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isProcessAlive } from '#src/providers/port'
import { proxyViewSchema } from '#src/shared/contracts'
import { hasOpenssl } from '../support/capabilities'
import { makeFixture } from './fixture'

const fixtures: Fixture[] = []

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

async function makeApp(options: Parameters<typeof makeFixture>[0] = {}): Promise<Fixture> {
  const created = await makeFixture(options)
  fixtures.push(created)
  return created
}

function patch(body: unknown): RequestInit {
  return { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }
}

interface ProxyBody {
  config: { enabled: boolean, httpPort: number, httpsPort: number, email: string, routes: Array<{ id: string, host: string, tls: string }> }
  engine: { installed: boolean, version: string | null }
  status: { state: string, lastError: string | null }
  routes: Array<{ route: { id: string }, status: string, upstream: string | null, certificate?: { state: string, message: string | null } }>
  certificates: Array<{ id: string, present: boolean, hosts: string[] }>
  code?: string
  message?: string
}

/** Openssl is detected at module load: `it.runIf` is evaluated at collection, before `beforeAll` runs. */

function certificateFor(host: string): { certificate: string, privateKey: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-proxy-cert-'))
  try {
    execFileSync('openssl', [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-keyout',
      path.join(dir, 'key.pem'),
      '-out',
      path.join(dir, 'cert.pem'),
      '-days',
      '3',
      '-subj',
      `/CN=${host}`,
      '-addext',
      `subjectAltName=DNS:${host}`,
    ], { stdio: 'ignore' })
    return {
      certificate: fs.readFileSync(path.join(dir, 'cert.pem'), 'utf8'),
      privateKey: fs.readFileSync(path.join(dir, 'key.pem'), 'utf8'),
    }
  }
  finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

describe('gET /api/proxy', () => {
  it('answers the policy, the engine and an empty route table', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy')

    expect(response.status).toBe(200)
    const body = await response.json() as ProxyBody
    expect(proxyViewSchema(body) instanceof type.errors, JSON.stringify(proxyViewSchema(body))).toBe(false)
    expect(body.config).toMatchObject({ enabled: false, httpPort: 80, httpsPort: 443 })
    expect(body.engine).toMatchObject({ installed: false, version: null })
    expect(body.status.state).toBe('off')
    expect(body.routes).toEqual([])
  })
})

describe('pATCH /api/proxy', () => {
  it('saves the settings, and reports that there is no engine yet', async () => {
    const fixture = await makeApp()

    const saved = await fixture.app.request('/api/proxy', patch({
      enabled: true,
      httpPort: 4480,
      httpsPort: 4443,
      email: 'me@example.com',
      routes: [{ id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' }],
    }))
    // Saved, so not a failure a client would retry; the engine's refusal rides along.
    expect(saved.status).toBe(200)
    expect((await saved.json() as { applyError?: string }).applyError).toContain('not installed')

    const view = await (await fixture.app.request('/api/proxy')).json() as ProxyBody
    expect(view.config).toMatchObject({ enabled: true, httpPort: 4480, httpsPort: 4443 })
    expect(view.status.state).toBe('stopped')
    expect(view.status.lastError).toBe('the proxy engine is not installed')
    expect(fixture.settings.proxy.enabled).toBe(true)
  })

  it('refuses a public hostname with no ACME account address', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy', patch({
      routes: [{ id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' }],
    }))

    expect(response.status).toBe(400)
    const body = await response.json() as ProxyBody
    expect(body.code).toBe('INVALID_PROXY')
    expect(body.message).toContain('git.example.com')
    expect(fixture.settings.proxy.routes).toEqual([])
  })

  it('refuses a route whose DNS account cannot answer a challenge', async () => {
    const fixture = await makeApp()
    const runtime = fixture.workspaces.get(fixture.defaultId)!
    runtime.runtime.store.updateDdns({ accounts: [{ id: 'nc', provider: 'namecheap', label: '' }] })
    runtime.secrets.setDdnsCredentials('nc', 'namecheap', { password: 'pw' })

    const response = await fixture.app.request('/api/proxy', patch({
      email: 'me@example.com',
      dns01: { enabled: true },
      routes: [{ id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000', dnsAccount: 'nc' }],
    }))

    expect(response.status).toBe(400)
    const body = await response.json() as ProxyBody
    expect(body.code).toBe('INVALID_PROXY')
    expect(body.message).toContain('cannot write TXT records')
    expect(fixture.settings.proxy.routes).toEqual([])
  })

  it('accepts a route whose DNS account can answer a challenge', async () => {
    const fixture = await makeApp()
    const runtime = fixture.workspaces.get(fixture.defaultId)!
    runtime.runtime.store.updateDdns({ accounts: [{ id: 'cf', provider: 'cloudflare', label: '' }] })
    runtime.secrets.setDdnsCredentials('cf', 'cloudflare', { apiToken: 'tok' })

    const response = await fixture.app.request('/api/proxy', patch({
      email: 'me@example.com',
      dns01: { enabled: true },
      routes: [{ id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000', dnsAccount: 'cf' }],
    }))

    expect(response.status).toBe(200)
    expect(fixture.settings.proxy.routes[0]?.dnsAccount).toBe('cf')
  })

  it('refuses a new route an enabled proxy would have to leave out', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy', patch({
      enabled: true,
      routes: [{ id: 'ghost', host: 'ghost.lan', target: 'server', workspace: fixture.defaultId, server: 'nope' }],
    }))

    expect(response.status).toBe(400)
    const body = await response.json() as ProxyBody
    expect(body.code).toBe('INVALID_PROXY')
    expect(body.message).toContain('does not exist')
    expect(fixture.settings.proxy.routes).toEqual([])
  })

  it('refuses the same hostname twice', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy', patch({
      routes: [
        { id: 'a', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:1' },
        { id: 'b', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:2' },
      ],
    }))

    expect(response.status).toBe(400)
    expect((await response.json() as ProxyBody).message).toContain('routed twice')
  })

  it('refuses to put the panel on the internet without authentication', async () => {
    const fixture = await makeApp()
    fixture.settings.updateControl({ auth: { enabled: false } })

    const response = await fixture.app.request('/api/proxy', patch({
      enabled: true,
      email: 'me@example.com',
      routes: [{ id: 'panel', host: 'panel.example.com', target: 'panel' }],
    }))

    expect(response.status).toBe(400)
    const body = await response.json() as ProxyBody
    expect(body.code).toBe('PROXY_EXPOSURE_BLOCKED')
    expect(body.message).toContain('panel.example.com')
  })

  /** The engine dials the panel on loopback, so a plain-HTTP panel route with no password serves the whole panel. */
  it('checks a tls:off panel route against exposure too', async () => {
    const fixture = await makeApp()
    fixture.settings.updateControl({ auth: { enabled: true } })

    const response = await fixture.app.request('/api/proxy', patch({
      enabled: true,
      routes: [{ id: 'panel', host: 'panel.example.com', target: 'panel', tls: 'off' }],
    }))

    expect(response.status).toBe(400)
    const body = await response.json() as ProxyBody
    expect(body.code).toBe('PROXY_EXPOSURE_BLOCKED')
    expect(body.message).toContain('panel.example.com')
  })

  it('saves a LAN-only route with no e-mail, and reports the entry it cannot find', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy', patch({
      routes: [{ id: 'gitea', host: 'gitea.lan', workspace: 'default', server: 'gitea' }],
    }))

    expect(response.status).toBe(200)
    const body = await response.json() as ProxyBody
    expect(body.routes).toHaveLength(1)
    expect(body.routes[0]).toMatchObject({ status: 'error', upstream: null })
  })

  it('rejects a patch that is not a patch at all', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy', patch({ httpPort: 0, unexpected: true }))

    expect(response.status).toBe(400)
    expect((await response.json() as ProxyBody).code).toBe('INVALID_INPUT')
  })
})

describe('pOST /api/proxy/engine', () => {
  it('refuses a build for a platform the engine cannot serve', async () => {
    const fixture = await makeApp()
    // Only an unknown architecture skips the engine download; a served platform would hit the network.
    const response = await fixture.app.request('/api/proxy/start', { method: 'POST' })
    expect(response.status).toBe(400)
    expect((await response.json() as ProxyBody).code).toBe('PROXY_DISABLED')
  })

  it('stops and applies without an engine running', async () => {
    const fixture = await makeApp()
    expect((await fixture.app.request('/api/proxy/stop', { method: 'POST' })).status).toBe(200)
    expect((await fixture.app.request('/api/proxy/apply', { method: 'POST' })).status).toBe(200)
    expect((await fixture.app.request('/api/proxy/revert', { method: 'POST' })).status).toBe(400)
  })
})

describe('pUT /api/proxy/tls', () => {
  it.runIf(hasOpenssl)('keeps a pair while a route still serves it', async () => {
    const fixture = await makeApp()
    const pair = certificateFor('manual.example.com')
    const stored = await fixture.app.request('/api/proxy/certificates/mine', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Mine', ...pair }),
    })
    expect(stored.status).toBe(200)
    expect((await stored.json() as ProxyBody).certificates).toEqual([
      expect.objectContaining({ id: 'mine', present: true, hosts: ['manual.example.com'] }),
    ])

    fixture.settings.updateProxy({
      routes: [{ id: 'm', host: 'manual.example.com', target: 'external', url: 'http://10.0.0.5:3000', tls: 'manual' }],
    })

    const refused = await fixture.app.request('/api/proxy/certificates/mine', { method: 'DELETE' })
    expect(refused.status).toBe(400)
    const body = await refused.json() as ProxyBody
    expect(body.code).toBe('PROXY_TLS_IN_USE')
    expect(body.message).toContain('"m"')
    expect(fixture.settings.proxy.certificates).toHaveLength(1)
  })

  it.runIf(hasOpenssl)('removes a pair once no route serves it', async () => {
    const fixture = await makeApp()
    await fixture.app.request('/api/proxy/certificates/mine', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Mine', ...certificateFor('unused.example.com') }),
    })

    const response = await fixture.app.request('/api/proxy/certificates/mine', { method: 'DELETE' })
    expect(response.status).toBe(200)
    expect((await response.json() as ProxyBody).certificates).toEqual([])
  })

  it('reports where each route certificate stands', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy', patch({
      email: 'me@example.com',
      routes: [
        { id: 'pub', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'lan', host: 'gitea.lan', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'plain', host: 'plain.example.com', target: 'external', url: 'http://10.0.0.5:3000', tls: 'off' },
      ],
    }))

    expect(response.status).toBe(200)
    const body = await response.json() as ProxyBody
    const states = Object.fromEntries(body.routes.map(entry => [entry.route.id, entry.certificate?.state]))
    // `local` claims a leaf exists (what `certificateReady` reads), and a fresh home has none.
    expect(states).toEqual({ pub: 'pending', lan: 'pending', plain: 'off' })
  })

  it.runIf(hasOpenssl)('refuses a pair that is not a certificate', async () => {
    const fixture = await makeApp()
    const response = await fixture.app.request('/api/proxy/certificates/mine', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'Mine', certificate: 'not a pem', privateKey: 'not a key' }),
    })

    expect(response.status).toBe(400)
    expect((await response.json() as ProxyBody).code).toBe('INVALID_CERTIFICATE')
    expect((await (await fixture.app.request('/api/proxy')).json() as ProxyBody).certificates).toEqual([])
  })
})

describe('switching the proxy off', () => {
  /** The nanny state file is the handle a stop has, engine or not, so a fake one is enough. */
  it('ends the engine instead of leaving it serving', async () => {
    const fixture = await makeApp()
    fixture.settings.updateProxy({ enabled: true })

    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { stdio: 'ignore' })
    const pid = child.pid!
    const statePath = path.join(fixture.dir, '.hh', '.proxy', 'state', 'proxy.json')
    fs.mkdirSync(path.dirname(statePath), { recursive: true })
    fs.writeFileSync(statePath, JSON.stringify({
      serverId: 'proxy',
      nannyPid: pid,
      childPid: null,
      startedAt: Date.now(),
      logFile: '',
      heartbeatAt: Date.now(),
    }))

    const response = await fixture.app.request('/api/proxy', patch({ enabled: false }))
    expect(response.status).toBe(200)
    expect((await response.json() as ProxyBody).status.state).toBe('off')

    await vi.waitFor(() => {
      expect(isProcessAlive(pid)).toBe(false)
    })
    expect(fs.existsSync(statePath)).toBe(false)
  })
})
