import type { AddressInfo } from 'node:net'
import type { ProxyServiceOptions } from '#src/services/proxy'
import { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { DetailedError } from '@namesmt/utils'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GlobalSettingsStore } from '#src/config/settings'
import { nannyStatePath, writeNannyState } from '#src/providers/nanny'
import { serveNannyProof } from '#src/providers/nanny-proof'
import { isProcessAlive } from '#src/providers/port'
import { checkProxyExposure, setUpstreamResolver } from '#src/services/exposure'
import { ProxyService } from '#src/services/proxy'
import { groupDns01Policies } from '#src/services/proxy-dns01'
import { proxyConfigSchema } from '#src/shared/contracts'
import { isPublicHost, upstreamTarget } from '#src/shared/proxy-form'
import { validateProxyConfig } from '#src/shared/proxy-validate'
import { hasOpenssl } from '../support/capabilities'

/** A synthetic Response has no `url`; a real one says where the download ended. */
function fromBuildService(body: string, url = 'https://caddyserver.com/api/download?os=linux'): Response {
  const response = new Response(body)
  Object.defineProperty(response, 'url', { value: url })
  return response
}

function parseUpstream(value: string): { dial: string, tls: boolean } | null {
  const target = upstreamTarget(value)
  return target === null ? null : { dial: target.dial, tls: target.tls }
}

const dirs: string[] = []

/** Detected at module load: it.runIf is evaluated at collection, before beforeAll runs. */

/** Expiry is tested by moving the clock: -not_before/-not_after need OpenSSL 3.2, newer than CI's. */
function makePair(host: string, days = 3): { certificate: string, privateKey: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-proxy-pair-'))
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
      '-subj',
      `/CN=${host}`,
      '-addext',
      `subjectAltName=DNS:${host}`,
      '-days',
      String(days),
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

/** Drops the certificate snapshot, which otherwise refreshes on its own 15 s clock. */
function expireCertificates(service: ProxyService): void {
  (service as unknown as { certificates: { invalidate: () => void } }).certificates.invalidate()
}

function brokenPair(): { certificate: string, privateKey: string } {
  return { certificate: 'not a certificate', privateKey: 'not a key' }
}

function writePair(tlsDir: string, id: string, pair: { certificate: string, privateKey: string }): void {
  fs.mkdirSync(tlsDir, { recursive: true })
  fs.writeFileSync(path.join(tlsDir, `${id}.crt.pem`), pair.certificate)
  fs.writeFileSync(path.join(tlsDir, `${id}.key.pem`), pair.privateKey)
}

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function tempDir(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-proxy-'))
  dirs.push(dir)
  return dir
}

/** Skips the real listener preflight, so the test does not depend on any port being free. */
function stubPortPreflight(): void {
  vi.spyOn(ProxyService.prototype as unknown as { assertPortsFree: () => Promise<void> }, 'assertPortsFree')
    .mockResolvedValue(undefined)
}

function config(input: Record<string, unknown>) {
  const parsed = proxyConfigSchema(input)
  if (parsed instanceof type.errors)
    throw parsed
  return parsed
}

interface Harness {
  service: ProxyService
  settings: GlobalSettingsStore
  dir: string
  options: ProxyServiceOptions
  /** Returns the restore function, so the failure lasts exactly one call. */
  breakNannySpawn: () => () => void
}

async function harness(overrides: Partial<ProxyServiceOptions> = {}): Promise<Harness> {
  const dir = await tempDir()
  const settingsFile = path.join(dir, 'settings.json')
  await fs.promises.writeFile(settingsFile, '{"control":{}}\n')
  const settings = new GlobalSettingsStore(settingsFile)
  settings.load()

  const options: ProxyServiceOptions = {
    settings,
    binDir: path.join(dir, 'bin'),
    engineDir: path.join(dir, 'engine'),
    configPath: path.join(dir, 'engine', 'current.json'),
    previousConfigPath: path.join(dir, 'engine', 'previous.json'),
    stateDir: path.join(dir, 'state'),
    adminPath: path.join(dir, 'state', 'admin.json'),
    challengeAuthPath: path.join(dir, 'state', 'challenge.json'),
    gateSecretsPath: path.join(dir, 'state', 'gate.json'),
    logDir: path.join(dir, 'logs'),
    tlsDir: path.join(dir, 'tls'),
    control: () => ({ host: 'local', port: 3999, bindHost: '127.0.0.1', url: 'http://127.0.0.1:3999', protocol: 'http' }),
    resolveServer: () => null,
    exposureBlocked: () => null,
    onStateChange: () => undefined,
    ...overrides,
  }
  options.waitReady = overrides.waitReady ?? (async () => false)
  options.chooseAdmin = overrides.chooseAdmin ?? (async () => ({ kind: 'unix', path: path.join(dir, 'state', 'admin.sock') }))

  return {
    service: new ProxyService(options),
    settings,
    dir,
    options,
    breakNannySpawn: () => {
      // The spawn must fail for real: spawn reports the error asynchronously, as 'error' rather than 'exit'.
      const saved = process.execPath
      Object.defineProperty(process, 'execPath', {
        value: path.join(dir, 'gone-node'),
        configurable: true,
        writable: true,
      })
      return () => Object.defineProperty(process, 'execPath', { value: saved, configurable: true, writable: true })
    },
  }
}

/** A shell script, so spawnable on Linux and macOS only; tests that run it use `spawnsStubEngine`. */
function writeStubEngine(enginePath: string, modules: string[]): void {
  const log = path.join(path.dirname(enginePath), 'runs.log')
  fs.mkdirSync(path.dirname(enginePath), { recursive: true })
  const list = modules.map(name => `${name}\n`).join('')
  fs.writeFileSync(enginePath, [
    '#!/bin/sh',
    `echo "$1" >> "${log}"`,
    'if [ "$1" = "version" ]; then echo "v2.11.4 h1:stub"; fi',
    `if [ "$1" = "list-modules" ]; then printf '${list}'; fi`,
    'exit 0',
    '',
  ].join('\n'))
  fs.chmodSync(enginePath, 0o755)
}

describe('dNS-01 policy grouping', () => {
  function upstream(host: string, tls: 'auto' | 'off' | 'manual' = 'auto') {
    return { id: host, host, path: '', dial: '127.0.0.1:3000', upstreamTls: false, tls, certificateReady: true }
  }

  const accounts: Record<string, { workspaceId: string, accountId: string, provider: string }> = {
    'git.example.com': { workspaceId: 'default', accountId: 'cf', provider: 'cloudflare' },
    'media.example.com': { workspaceId: 'default', accountId: 'cf', provider: 'cloudflare' },
    'vault.example.net': { workspaceId: 'default', accountId: 'r53', provider: 'route53' },
  }
  const accountFor = (host: string) => accounts[host] ?? null

  it('gives names that share an account one policy', () => {
    const policies = groupDns01Policies(
      [upstream('git.example.com'), upstream('media.example.com'), upstream('vault.example.net')],
      accountFor,
    )

    expect(policies).toEqual([
      { account: 'default/cf', provider: 'cloudflare', subjects: ['git.example.com', 'media.example.com'] },
      { account: 'default/r53', provider: 'route53', subjects: ['vault.example.net'] },
    ])
  })

  it('leaves out the names no account answers, and the ones not on automatic TLS', () => {
    const policies = groupDns01Policies(
      [upstream('git.example.com'), upstream('plain.example.com'), upstream('manual.example.com', 'manual'), upstream('off.example.com', 'off')],
      accountFor,
    )

    expect(policies).toEqual([{ account: 'default/cf', provider: 'cloudflare', subjects: ['git.example.com'] }])
  })

  it('is empty when nothing is answered', () => {
    expect(groupDns01Policies([upstream('nothing.example.com')], accountFor)).toEqual([])
  })
})

/** Each writes its pid only after installing the handler, so a stop cannot hit one that dies on SIGTERM. */
async function twoStubbornProcesses(dir: string): Promise<{ pids: number[], stop: () => void }> {
  const launch = (name: string): number => {
    const pidFile = path.join(dir, name)
    const script = [
      'process.on("SIGTERM", () => {})',
      `require("node:fs").writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`,
      'setInterval(() => {}, 1000)',
    ].join(';')
    const child = spawn(process.execPath, ['-e', script], { stdio: 'ignore' })
    return child.pid!
  }
  const pids = [launch('nanny.pid'), launch('child.pid')]
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && !['nanny.pid', 'child.pid'].every(name => fs.existsSync(path.join(dir, name))))
    await new Promise(resolve => setTimeout(resolve, 25))

  return {
    pids,
    stop: () => {
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGKILL')
        }
        catch {
        }
      }
    },
  }
}

/** `exec` replaces the shell, so the kill reaches the process that is actually sleeping. */
function writeHangingEngine(enginePath: string): void {
  fs.mkdirSync(path.dirname(enginePath), { recursive: true })
  fs.writeFileSync(enginePath, '#!/bin/sh\nexec sleep 30\n')
  fs.chmodSync(enginePath, 0o755)
}

function writeStubbornEngine(enginePath: string): string {
  const pidFile = path.join(path.dirname(enginePath), 'stubborn.pid')
  fs.mkdirSync(path.dirname(enginePath), { recursive: true })
  fs.writeFileSync(enginePath, [
    '#!/bin/sh',
    'trap "" TERM',
    `echo $$ > "${pidFile}"`,
    'while :; do sleep 1; done',
    '',
  ].join('\n'))
  fs.chmodSync(enginePath, 0o755)
  return pidFile
}

async function waitForPid(pidFile: string): Promise<number | null> {
  const deadline = Date.now() + 5000
  while (Date.now() < deadline) {
    try {
      const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8').trim(), 10)
      if (Number.isInteger(pid) && pid > 0)
        return pid
    }
    catch {
    }
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  return null
}

const spawnsStubEngine = it.runIf(process.platform !== 'win32')

describe('which account answers a challenge', () => {
  const single = {
    listDnsAccounts: () => [{ workspace: 'default', account: 'cf', provider: 'cloudflare', label: '', writesTxt: true, hasCredentials: true, zones: ['example.com'] }],
    resolveDnsAccount: () => ({ provider: 'cloudflare', credentials: { apiToken: 'tok' } }),
    defaultWorkspaceId: () => 'default',
  }
  const route = (host: string, dnsAccount = '') =>
    ({ id: 'r', host, target: 'external' as const, url: 'http://10.0.0.5:3000', dnsAccount })

  it('uses the panel’s only usable account when no route names one', async () => {
    const { service, settings } = await harness(single)
    settings.updateProxy({ dns01: { enabled: true }, routes: [route('git.example.com')] })

    expect(service.challengeAccount('_acme-challenge.git.example.com.')).toMatchObject({ workspaceId: 'default', accountId: 'cf' })
  })

  it('leaves a name outside the account’s zones on the port challenges', async () => {
    const { service, settings } = await harness(single)
    settings.updateProxy({ dns01: { enabled: true }, routes: [route('git.example.com'), { ...route('shop.other.org'), id: 'shop' }] })

    expect(service.challengeAccount('_acme-challenge.shop.other.org.')).toBeNull()
    expect(service.challengeAccount('_acme-challenge.git.example.com.')).toMatchObject({ accountId: 'cf' })
  })

  it('takes an explicitly named route’s zone as the account’s too', async () => {
    const { service, settings } = await harness({ ...single, listDnsAccounts: () => [] })
    settings.updateProxy({
      dns01: { enabled: true },
      routes: [{ ...route('www.example.net', 'cf'), id: 'named' }, { ...route('api.example.net'), id: 'auto' }, { ...route('x.other.org'), id: 'far' }],
    })

    expect(service.challengeAccount('_acme-challenge.api.example.net.')).toMatchObject({ accountId: 'cf' })
    expect(service.challengeAccount('_acme-challenge.x.other.org.')).toBeNull()
  })

  it('refuses to guess between two accounts', async () => {
    const { service, settings } = await harness({
      ...single,
      listDnsAccounts: () => [
        { workspace: 'default', account: 'cf', provider: 'cloudflare', label: '', writesTxt: true, hasCredentials: true },
        { workspace: 'default', account: 'do', provider: 'digitalocean', label: '', writesTxt: true, hasCredentials: true },
      ],
    })
    settings.updateProxy({ dns01: { enabled: true }, routes: [route('git.example.com')] })

    expect(service.challengeAccount('_acme-challenge.git.example.com.')).toBeNull()
  })

  it('never answers for a local-only name', async () => {
    const { service, settings } = await harness(single)
    settings.updateProxy({ dns01: { enabled: true }, routes: [route('gitea.lan'), route('127.0.0.1')] })

    expect(service.challengeAccount('_acme-challenge.gitea.lan.')).toBeNull()
    expect(service.challengeAccount('_acme-challenge.127.0.0.1.')).toBeNull()
  })

  it('leaves a local-only name out of the DNS-01 policy', () => {
    const policies = groupDns01Policies(
      [
        { id: 'git', host: 'git.example.com', path: '', dial: '127.0.0.1:3000', upstreamTls: false, tls: 'auto', certificateReady: true },
        { id: 'gitea', host: 'gitea.lan', path: '', dial: '127.0.0.1:3000', upstreamTls: false, tls: 'auto', certificateReady: true },
        { id: 'ip', host: '127.0.0.1', path: '', dial: '127.0.0.1:6010', upstreamTls: false, tls: 'auto', certificateReady: true },
      ],
      () => ({ workspaceId: 'default', accountId: 'cf', provider: 'cloudflare' }),
    )

    expect(policies).toEqual([{ account: 'default/cf', provider: 'cloudflare', subjects: ['git.example.com'] }])
  })
})

/** `reject` makes /load refuse the config as a real engine does, the only way to reach the refusal path. */
async function stubEngine(options: ProxyServiceOptions, reject?: { status: number, message: string }): Promise<{ loads: any[], headers: http.IncomingHttpHeaders[], pid: number, stop: () => Promise<void> }> {
  const engine = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  const loads: any[] = []
  const headers: http.IncomingHttpHeaders[] = []
  const admin = http.createServer((request, response) => {
    let body = ''
    request.on('data', chunk => body += chunk)
    request.on('end', () => {
      loads.push(JSON.parse(body))
      headers.push(request.headers)
      if (reject !== undefined) {
        response.writeHead(reject.status, { 'content-type': 'application/json' }).end(JSON.stringify({ error: reject.message }))
        return
      }
      response.writeHead(200, { 'content-type': 'application/json' }).end('{}')
    })
  })
  await new Promise<void>(resolve => admin.listen(0, '127.0.0.1', resolve))
  const port = (admin.address() as AddressInfo).port

  fs.mkdirSync(options.stateDir, { recursive: true })
  fs.writeFileSync(options.adminPath, JSON.stringify({ kind: 'tcp', host: '127.0.0.1', port, origin: `http://127.0.0.1:${port}` }))
  writeNannyState(nannyStatePath(options.stateDir, 'proxy'), {
    serverId: 'proxy',
    nannyPid: engine.pid!,
    childPid: engine.pid!,
    startedAt: Date.now(),
    logFile: '',
    heartbeatAt: Date.now(),
  })

  return {
    loads,
    headers,
    pid: engine.pid!,
    async stop() {
      engine.kill('SIGKILL')
      await new Promise<void>(resolve => admin.close(() => resolve()))
    },
  }
}

describe('validateProxyConfig', () => {
  it('rejects the ports a listener cannot tell apart', () => {
    expect(validateProxyConfig(config({ httpPort: 443, httpsPort: 443 }))).toEqual(['the http and https ports must differ'])
    expect(validateProxyConfig(config({ httpPort: 80, httpsPort: 443 }))).toEqual([])
  })

  it('rejects a duplicate id or a host routed twice', () => {
    const twice = config({
      routes: [
        { id: 'a', host: 'one.example.com' },
        { id: 'a', host: 'two.example.com' },
        { id: 'b', host: 'ONE.example.com' },
      ],
    })
    const errors = validateProxyConfig(twice)
    expect(errors).toContain('route id "a" is used twice')
    expect(errors).toContain('"ONE.example.com" is routed twice')
  })

  it('rejects a hostname longer than DNS allows', () => {
    const long = validateProxyConfig(config({ routes: [{ id: 'a', host: `${'a'.repeat(300)}.com` }] }))
    expect(long.some(error => error.includes('cannot exceed 253')), 'a 304-character name was accepted').toBe(true)

    const label = validateProxyConfig(config({ routes: [{ id: 'b', host: `${'b'.repeat(70)}.example.com` }] }))
    expect(label.some(error => error.includes('label longer than 63')), 'a 70-character label was accepted').toBe(true)

    const fine = validateProxyConfig(config({ routes: [{ id: 'c', host: `${'c'.repeat(63)}.example.com` }] }))
    expect(fine.filter(error => error.includes('253') || error.includes('label'))).toEqual([])
  })

  it('refuses a path prefix that is not a plain path', () => {
    for (const path of ['a b', 'a\nb', 'app?x=1', 'app#f', '*']) {
      const errors = validateProxyConfig(config({ routes: [{ id: 'r', host: 'app.lan', path, target: 'external', url: 'http://10.0.0.5:8080' }] }))
      expect(errors.some(error => error.includes('prefix is a plain path')), JSON.stringify(path)).toBe(true)
    }
    for (const path of ['', 'app', '/app', 'ok/path']) {
      const errors = validateProxyConfig(config({ routes: [{ id: 'r', host: 'app.lan', path, target: 'external', url: 'http://10.0.0.5:8080' }] }))
      expect(errors.filter(error => error.includes('prefix is a plain path')), JSON.stringify(path)).toEqual([])
    }
  })

  it('separates a missing upstream from one it cannot use', () => {
    const missing = validateProxyConfig(config({ routes: [{ id: 'a', host: 'a.example.com', target: 'external', url: '' }] }))
    expect(missing.some(error => error.includes('needs an upstream'))).toBe(true)

    const unusable = validateProxyConfig(config({ routes: [{ id: 'b', host: 'b.example.com', target: 'external', url: `http://${'a'.repeat(300)}.com:8080` }] }))
    expect(unusable.some(error => error.includes('cannot use')), 'a too-long upstream still reads as missing').toBe(true)
  })

  it('reads a path without its slash, or in another case, as the same route', () => {
    for (const [left, right] of [['app', '/app'], ['/App', '/app'], ['/app/', 'APP']]) {
      const overlapping = config({
        routes: [
          { id: 'a', host: 'X.Example.com', path: left },
          { id: 'b', host: 'x.example.com', path: right },
        ],
      })
      expect(validateProxyConfig(overlapping), `${left} vs ${right}`).toContain('"x.example.com" is routed twice')
    }
  })

  it('refuses an upstream with a path rather than dropping it', () => {
    const forUrl = (url: string) => validateProxyConfig(config({ routes: [{ id: 'a', host: 'app.lan', target: 'external', url }] }))
    for (const url of ['https://host.lan/sub/path', 'http://10.0.0.5:8080/x', 'http://10.0.0.5?q=1', 'http://user:pw@10.0.0.5', 'http://10.0.0.5:'])
      expect(forUrl(url).some(error => error.includes('has an upstream this panel cannot use')), url).toBe(true)
    expect(forUrl('http://10.0.0.5:8080/')).toEqual([])
  })

  it('reads `/app` and `/app/` as the same path', () => {
    const overlapping = config({
      routes: [
        { id: 'a', host: 'app.example.com', path: '/app' },
        { id: 'b', host: 'app.example.com', path: '/app/' },
      ],
    })
    expect(validateProxyConfig(overlapping)).toContain('"app.example.com" is routed twice')
  })

  it('refuses an upstream whose scheme is neither http nor https', () => {
    // A `.lan` host, so the public-name rules (an ACME address) stay out of the way.
    const forUrl = (url: string) => validateProxyConfig(config({ routes: [{ id: 'a', host: 'app.lan', target: 'external', url }] }))

    for (const url of ['ftp://x.com', 'file:///etc/passwd', 'gopher://h.com'])
      expect(forUrl(url).some(error => error.includes('has an upstream this panel cannot use')), url).toBe(true)

    for (const url of ['http://10.0.0.5:8080', 'https://example.com', '10.0.0.5:8080', 'example.com'])
      expect(forUrl(url), url).toEqual([])
  })

  it('needs a workspace and a server for an entry route, and a url for an external one', () => {
    const errors = validateProxyConfig(config({ routes: [{ id: 'a', host: 'a.example.com' }, { id: 'b', host: 'b.example.com', target: 'external', url: 'not a url' }] }))
    expect(errors).toContain('route "a" needs a workspace and a server')
    expect(errors.some(error => error.startsWith('route "b" has an upstream this panel cannot use')), 'a url that is present but unusable is not a missing one').toBe(true)
  })

  it('asks for an ACME address only when a name could get a public certificate', () => {
    const internal = config({ routes: [{ id: 'a', host: 'gitea.lan', target: 'external', url: 'http://10.0.0.5:3000' }] })
    expect(validateProxyConfig(internal)).toEqual([])

    const public_ = config({ routes: [{ id: 'a', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' }] })
    expect(validateProxyConfig(public_)).toEqual(['automatic HTTPS needs an ACME account e-mail for git.example.com'])

    expect(validateProxyConfig({ ...public_, staging: true })).toEqual([])

    const plain = config({ routes: [{ id: 'a', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000', tls: 'off' }] })
    expect(validateProxyConfig(plain)).toEqual([])
  })

  it('checks a named DNS account before the save, not at issuance', () => {
    const withAccount = (dnsAccount: string) => config({
      email: 'me@example.com',
      dns01: { enabled: true },
      routes: [{ id: 'a', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000', dnsAccount }],
    })
    const account = (found: { provider: string, writesTxt: boolean, hasCredentials: boolean } | null) => () => found

    expect(validateProxyConfig(withAccount('cf'), account({ provider: 'cloudflare', writesTxt: true, hasCredentials: true }))).toEqual([])

    expect(validateProxyConfig(withAccount('nope'), account(null)))
      .toEqual(['route "a" names unknown DNS account "nope"'])

    expect(validateProxyConfig(withAccount('nc'), account({ provider: 'namecheap', writesTxt: false, hasCredentials: true })))
      .toEqual(['route "a": the "namecheap" account cannot write TXT records, so it cannot answer a DNS-01 challenge'])

    expect(validateProxyConfig(withAccount('cf'), account({ provider: 'cloudflare', writesTxt: true, hasCredentials: false })))
      .toEqual(['route "a": the "cloudflare" account has no credentials stored yet'])

    const scoped = config({
      email: 'me@example.com',
      dns01: { enabled: true },
      routes: [{ id: 'a', host: 'git.example.com', target: 'server', workspace: 'lab', server: 'gitea', dnsAccount: 'cf' }],
    })
    const asked: string[] = []
    validateProxyConfig(scoped, (ref, workspaceId) => {
      asked.push(`${workspaceId}/${ref}`)
      return { provider: 'cloudflare', writesTxt: true, hasCredentials: true }
    })
    expect(asked).toEqual(['lab/cf'])

    const off = config({
      email: 'me@example.com',
      routes: [{ id: 'a', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000', dnsAccount: 'cf' }],
    })
    expect(validateProxyConfig(off, account({ provider: 'cloudflare', writesTxt: true, hasCredentials: true })))
      .toEqual(['route "a" names DNS account "cf", but DNS-01 is switched off'])
  })
})

describe('host and upstream parsing', () => {
  it('knows which names an ACME CA could issue for', () => {
    expect(isPublicHost('git.example.com')).toBe(true)
    expect(isPublicHost('a.b.example.co.uk')).toBe(true)
    expect(isPublicHost('gitea')).toBe(false)
    expect(isPublicHost('gitea.lan')).toBe(false)
    expect(isPublicHost('box.local')).toBe(false)
    expect(isPublicHost('box.internal')).toBe(false)
    expect(isPublicHost('localhost')).toBe(false)
    expect(isPublicHost('192.168.1.10')).toBe(false)
    expect(isPublicHost('1.2.3.4.5')).toBe(false)
  })

  it('reads an upstream as host:port, with or without a scheme', () => {
    expect(parseUpstream('127.0.0.1:8080')).toEqual({ dial: '127.0.0.1:8080', tls: false })
    expect(parseUpstream('http://10.0.0.5:3000')).toEqual({ dial: '10.0.0.5:3000', tls: false })
    expect(parseUpstream('https://srv.lan:8443')).toEqual({ dial: 'srv.lan:8443', tls: true })
    expect(parseUpstream(' 127.0.0.1:8080 ')).toEqual({ dial: '127.0.0.1:8080', tls: false })
    expect(parseUpstream('')).toBeNull()
    expect(parseUpstream('10.0.0.5')).toEqual({ dial: '10.0.0.5:80', tls: false })
    expect(parseUpstream('not a url')).toBeNull()
  })

  it('keeps the scheme’s default port, which URL normalizes away', () => {
    expect(parseUpstream('http://10.0.0.5:80')).toEqual({ dial: '10.0.0.5:80', tls: false })
    expect(parseUpstream('10.0.0.5:80')).toEqual({ dial: '10.0.0.5:80', tls: false })
    expect(parseUpstream('https://srv.lan:443')).toEqual({ dial: 'srv.lan:443', tls: true })
    expect(parseUpstream('https://srv.lan:80')).toEqual({ dial: 'srv.lan:80', tls: true })
    expect(parseUpstream('http://srv.lan:443')).toEqual({ dial: 'srv.lan:443', tls: false })
  })
})

describe('proxyService', () => {
  it('offers a view that reads as "nothing yet"', async () => {
    const { service } = await harness()
    const view = service.view()
    expect(view.config.enabled).toBe(false)
    expect(view.engine).toMatchObject({ id: 'caddy', installed: false, version: null })
    expect(view.status.state).toBe('off')
    expect(view.routes).toEqual([])
    expect(view.certificates).toEqual([])
  })

  it('reports an installed engine with what was written beside it', async () => {
    const { service, options } = await harness()
    fs.mkdirSync(options.binDir, { recursive: true })
    // The name the panel would install, so this holds on Windows too.
    fs.writeFileSync(service.enginePath, 'not really a binary')
    fs.writeFileSync(path.join(options.binDir, 'engine.json'), JSON.stringify({
      engine: 'caddy',
      version: '2.11.4',
      source: 'downloaded',
      url: 'https://example.test/caddy',
      bytes: 12,
      installedAt: 1,
    }))

    expect(service.installed()).toBe(true)
    expect(service.engineStatus()).toMatchObject({ installed: true, version: '2.11.4', source: 'downloaded', bytes: 12 })
  })

  it('reads a record an older release stamped with a checksum as "not installed"', async () => {
    const { service, options } = await harness()
    fs.mkdirSync(options.binDir, { recursive: true })
    fs.writeFileSync(service.enginePath, 'not really a binary')
    fs.writeFileSync(path.join(options.binDir, 'engine.json'), JSON.stringify({
      engine: 'caddy',
      version: '2.11.4',
      source: 'downloaded',
      url: 'https://example.test/caddy',
      sha256: 'abc',
      bytes: 12,
      installedAt: 1,
    }))

    expect(service.engineStatus()).toMatchObject({ installed: true, source: 'custom', version: null })
    expect(service.engineStatus().bytes).toBe(fs.statSync(service.enginePath).size)
  })

  it('reads a current-shape record as installed', async () => {
    const { service, options } = await harness()
    fs.mkdirSync(options.binDir, { recursive: true })
    fs.writeFileSync(service.enginePath, 'not really a binary')
    fs.writeFileSync(path.join(options.binDir, 'engine.json'), `${JSON.stringify({
      engine: 'caddy',
      version: '2.11.4',
      source: 'downloaded',
      url: 'https://example.test/caddy',
      bytes: 12,
      installedAt: 1,
    }, null, 2)}\n`)

    const status = service.engineStatus()
    expect(status).toMatchObject({ installed: true, version: '2.11.4', source: 'downloaded', bytes: 12 })
    const onDisk = JSON.parse(fs.readFileSync(path.join(options.binDir, 'engine.json'), 'utf8')) as Record<string, unknown>
    expect(Object.keys(onDisk)).toEqual(['engine', 'version', 'source', 'url', 'bytes', 'installedAt'])
  })

  it('installs over an engine that is only recorded as failed', async () => {
    const { service, options, settings } = await harness()
    settings.updateProxy({ enabled: true })
    fs.mkdirSync(options.stateDir, { recursive: true })
    writeNannyState(nannyStatePath(options.stateDir, 'proxy'), {
      serverId: 'proxy',
      nannyPid: 999_999,
      childPid: 999_998,
      startedAt: Date.now(),
      logFile: '',
      heartbeatAt: Date.now(),
    })
    // Stop at the download: getting that far proves the guard let it through.
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('nope', { status: 500 }))

    await expect(service.install()).rejects.toMatchObject({ code: 'ENGINE_DOWNLOAD_FAILED' })
  })

  spawnsStubEngine('keeps the working engine when the downloaded build does not run', async () => {
    const { service, options } = await harness()
    writeStubEngine(service.enginePath, [])
    const working = fs.readFileSync(service.enginePath, 'utf8')
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(fromBuildService('#!/bin/sh\necho "not caddy"\nexit 1\n'))

    await expect(service.install()).rejects.toMatchObject({ code: 'ENGINE_DOWNLOAD_FAILED' })
    expect(fs.readFileSync(service.enginePath, 'utf8'), 'the old binary was replaced').toBe(working)
    expect(fs.readdirSync(options.binDir).filter(name => name.startsWith('download-'))).toEqual([])
  })

  spawnsStubEngine('swaps in a downloaded build that reports its version', async () => {
    const { service } = await harness()
    writeStubEngine(service.enginePath, [])
    const build = '#!/bin/sh\nif [ "$1" = "version" ]; then echo "v2.12.0 h1:new"; fi\n'
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(fromBuildService(build))

    await expect(service.install()).resolves.toMatchObject({ installed: true, version: '2.12.0' })
    expect(fs.readFileSync(service.enginePath, 'utf8')).toBe(build)
    const record = JSON.parse(fs.readFileSync(path.join(path.dirname(service.enginePath), 'engine.json'), 'utf8')) as { digest?: string }
    expect(record.digest).toBe(`sha256:${createHash('sha256').update(build).digest('hex')}`)
  })

  it('leaves no partial binary behind when the download breaks off', async () => {
    const { service, options } = await harness()
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('#!/bin/sh\n'))
        controller.error(new Error('connection reset'))
      },
    })
    const response = new Response(body)
    Object.defineProperty(response, 'url', { value: 'https://caddyserver.com/api/download' })
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(response)

    await expect(service.install()).rejects.toMatchObject({ code: 'ENGINE_DOWNLOAD_FAILED' })
    expect(fs.readdirSync(options.binDir).filter(name => name.startsWith('download-'))).toEqual([])
  })

  it('keeps the last good revision through failed starts', async () => {
    const { service, options, settings, breakNannySpawn } = await harness()
    writeStubEngine(service.enginePath, [])
    stubPortPreflight()
    settings.updateProxy({ enabled: true, httpPort: 4480, httpsPort: 4443, routes: [{ id: 'a', host: 'a.lan', target: 'external', url: 'http://10.0.0.5:1' }] })
    fs.mkdirSync(path.dirname(options.configPath), { recursive: true })
    fs.writeFileSync(options.configPath, '{"served":true}\n')
    fs.writeFileSync(options.previousConfigPath, '{"good":true}\n')

    const restore = breakNannySpawn()
    try {
      for (let attempt = 0; attempt < 2; attempt++)
        await expect(service.start()).rejects.toMatchObject({ code: 'ENGINE_NOT_READY' })
    }
    finally {
      restore()
    }
    expect(fs.readFileSync(options.previousConfigPath, 'utf8')).toBe('{"good":true}\n')
    expect(fs.readFileSync(options.configPath, 'utf8'), 'a refused start must not leave its revision as the boot file').toBe('{"served":true}\n')
  })

  it('refuses a download that a redirect took off https or off the build service', async () => {
    const { service, options } = await harness()
    for (const url of ['http://caddyserver.com/api/download', 'https://caddyserver.com.evil.example/x', 'https://evil.example/caddy']) {
      vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(fromBuildService('#!/bin/sh\n', url))
      await expect(service.install(), url).rejects.toMatchObject({ code: 'ENGINE_DOWNLOAD_UNTRUSTED' })
    }
    expect(fs.existsSync(service.enginePath)).toBe(false)
    expect(fs.readdirSync(options.binDir).filter(name => name.startsWith('download-'))).toEqual([])
  })

  it('refuses to start a downloaded binary that changed since it was installed', async () => {
    const { service, options, settings, breakNannySpawn } = await harness()
    writeStubEngine(service.enginePath, [])
    stubPortPreflight()
    settings.updateProxy({ enabled: true, httpPort: 4480, httpsPort: 4443 })
    const digest = (text: string): string => `sha256:${createHash('sha256').update(text).digest('hex')}`
    const record = (value: string) => fs.writeFileSync(path.join(options.binDir, 'engine.json'), JSON.stringify({
      engine: 'caddy',
      version: '2.11.4',
      source: 'downloaded',
      url: 'https://caddyserver.com/api/download',
      bytes: 1,
      installedAt: 1,
      digest: value,
    }))

    record(digest('what the panel downloaded'))
    await expect(service.start()).rejects.toMatchObject({ code: 'ENGINE_INTEGRITY', statusCode: 409 })

    record(digest(fs.readFileSync(service.enginePath, 'utf8')))
    const restore = breakNannySpawn()
    try {
      await expect(service.start()).rejects.toMatchObject({ code: 'ENGINE_NOT_READY' })
    }
    finally {
      restore()
    }
  })

  it('still refuses while a child outlived its nanny', async () => {
    const { service, options, settings } = await harness()
    settings.updateProxy({ enabled: true })
    fs.mkdirSync(options.stateDir, { recursive: true })
    writeNannyState(nannyStatePath(options.stateDir, 'proxy'), {
      serverId: 'proxy',
      nannyPid: 999_999,
      childPid: process.pid,
      startedAt: Date.now(),
      logFile: '',
      heartbeatAt: Date.now(),
    })

    await expect(service.install()).rejects.toMatchObject({ code: 'ENGINE_BUSY' })
  })

  it('uses a fresh proof instead of heartbeat age for a detached engine', async () => {
    const { service, options, settings } = await harness()
    settings.updateProxy({ enabled: true })
    fs.mkdirSync(options.binDir, { recursive: true })
    fs.writeFileSync(service.enginePath, 'x')
    const state = { serverId: 'proxy', nannyPid: process.pid, childPid: null, logFile: '', startedAt: Date.now(), heartbeatAt: 1 }
    const endpoint = await serveNannyProof(() => state, nannyStatePath(options.stateDir, 'proxy'))
    try {
      writeNannyState(nannyStatePath(options.stateDir, 'proxy'), { ...state, proof: endpoint.proof })
      await service.sync()
      expect(service.status().state).toBe('starting')
    }
    finally {
      endpoint.close()
    }
    await expect(service.stop()).rejects.toMatchObject({ statusCode: 409 })
    expect(fs.existsSync(nannyStatePath(options.stateDir, 'proxy'))).toBe(true)
  })

  it('refuses to install over an engine that is up', async () => {
    const { service, options, settings } = await harness()
    settings.updateProxy({ enabled: true })
    // status() checks installation before the nanny, so this stubs the binary's stat rather than writing one.
    const realStatSync = fs.statSync
    vi.spyOn(fs, 'statSync').mockImplementation(((target: fs.PathLike, options?: unknown) => {
      if (target === service.enginePath)
        return { isFile: () => true, size: 1 }
      return realStatSync(target, options as never)
    }) as typeof fs.statSync)
    fs.mkdirSync(options.stateDir, { recursive: true })
    writeNannyState(nannyStatePath(options.stateDir, 'proxy'), {
      serverId: 'proxy',
      nannyPid: process.pid,
      childPid: process.pid,
      startedAt: Date.now(),
      logFile: '',
      heartbeatAt: Date.now(),
    })

    await expect(service.install()).rejects.toMatchObject({ code: 'ENGINE_BUSY', statusCode: 409 })
  })

  it('calls a binary we did not install our own, and reads a garbled record as absent', async () => {
    const { service, options } = await harness()
    fs.mkdirSync(options.binDir, { recursive: true })
    fs.writeFileSync(service.enginePath, 'x')
    fs.writeFileSync(path.join(options.binDir, 'engine.json'), '{ not json')

    expect(service.engineStatus()).toMatchObject({ installed: true, source: 'custom', version: null })
  })

  spawnsStubEngine('reads the modules an installed binary carries, and only asks once', async () => {
    const { service, options } = await harness()
    writeStubEngine(service.enginePath, ['dns.providers.acmeproxy', 'http.handlers.reverse_proxy'])

    const modules = await service.installedModules()
    expect([...(modules ?? [])]).toEqual(['dns.providers.acmeproxy', 'http.handlers.reverse_proxy'])
    const again = await service.installedModules()
    expect(again).toBe(modules)
    expect(fs.readFileSync(path.join(options.binDir, 'runs.log'), 'utf8').trim().split('\n')).toHaveLength(1)
  })

  spawnsStubEngine('refuses to start DNS-01 on a build that has no ACMEProxy module', async () => {
    const { service, settings } = await harness()
    writeStubEngine(service.enginePath, ['http.handlers.reverse_proxy'])
    settings.updateProxy({ enabled: true, dns01: { enabled: true } })

    await expect(service.start()).rejects.toMatchObject({ code: 'ENGINE_MODULE_NOT_INSTALLED', statusCode: 400 })
  })

  spawnsStubEngine('gives up on an engine that never answers instead of hanging', async () => {
    const { service } = await harness({ engineCommandTimeoutMs: 60 })
    writeHangingEngine(service.enginePath)

    await expect(service.probeEngineVersion()).resolves.toBeNull()
    await expect(service.installedModules()).resolves.toBeNull()
  })

  spawnsStubEngine('kills an engine that ignores SIGTERM, instead of leaving it running', async () => {
    // An engine that ignores SIGTERM: one that dies on it never reaches the SIGKILL escalation.
    const { service } = await harness({ engineCommandTimeoutMs: 150 })
    const pidFile = writeStubbornEngine(service.enginePath)

    await expect(service.probeEngineVersion()).resolves.toBeNull()
    const pid = await waitForPid(pidFile)
    expect(pid).not.toBeNull()

    try {
      // SIGKILL is scheduled 500 ms after the timeout: wait it out, then check.
      const deadline = Date.now() + 5000
      while (Date.now() < deadline && isProcessAlive(pid!))
        await new Promise(resolve => setTimeout(resolve, 100))
      expect(isProcessAlive(pid!)).toBe(false)
    }
    finally {
      try {
        process.kill(pid!, 'SIGKILL')
      }
      catch {
      }
    }
  })

  it('does not ask for the module when DNS-01 is off', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, ['http.handlers.reverse_proxy'])
    // A port something else holds, so the start fails at the preflight instead of waiting out readiness.
    const held = net.createServer()
    await new Promise<void>(resolve => held.listen(0, '127.0.0.1', resolve))
    const port = (held.address() as net.AddressInfo).port
    held.unref()
    try {
      settings.updateProxy({ enabled: true, httpPort: port, httpsPort: 1 })

      await expect(service.start()).rejects.toMatchObject({ code: 'PROXY_PORT_IN_USE' })
      const runs = fs.existsSync(path.join(options.binDir, 'runs.log'))
        ? fs.readFileSync(path.join(options.binDir, 'runs.log'), 'utf8')
        : ''
      expect(runs).not.toContain('list-modules')
    }
    finally {
      await new Promise<void>(resolve => held.close(() => resolve()))
    }
  })

  it('resolves an entry route, and says which ones are dark', async () => {
    const { service, settings } = await harness({
      resolveServer: (workspace, server) => {
        if (workspace === 'home' && server === 'gitea')
          return { url: '127.0.0.1:3000', message: null }
        if (workspace === 'home' && server === 'sleepy')
          return { url: null, message: '"home/sleepy" is stopped' }
        return null
      },
    })
    settings.updateProxy({
      routes: [
        { id: 'gitea', host: 'git.example.com', workspace: 'home', server: 'gitea' },
        { id: 'sleepy', host: 'sleepy.example.com', workspace: 'home', server: 'sleepy' },
        { id: 'ghost', host: 'ghost.example.com', workspace: 'home', server: 'ghost' },
        { id: 'off', host: 'off.example.com', workspace: 'home', server: 'gitea', enabled: false },
        { id: 'ext', host: 'ext.example.com', target: 'external', url: 'http://10.0.0.5:8080' },
        { id: 'panel', host: 'panel.example.com', target: 'panel' },
      ],
    })

    const views = service.routeViews()
    expect(views.map(view => [view.route.id, view.status])).toEqual([
      ['gitea', 'ok'],
      ['sleepy', 'no-upstream'],
      ['ghost', 'error'],
      ['off', 'disabled'],
      ['ext', 'ok'],
      ['panel', 'ok'],
    ])
    expect(views[0]?.upstream).toBe('127.0.0.1:3000')
    expect(views[1]?.message).toBe('"home/sleepy" is stopped')
    expect(views[5]?.upstream).toBe('127.0.0.1:3999')
  })

  it('refuses two routes for the same host before anything is generated', async () => {
    const { service, settings } = await harness()
    settings.updateProxy({
      routes: [
        { id: 'a', host: 'same.example.com', target: 'external', url: 'http://10.0.0.5:1' },
        { id: 'b', host: 'same.example.com', target: 'external', url: 'http://10.0.0.5:2' },
      ],
    })
    const blocked = service.routeViews().find(view => view.status === 'error')
    expect(blocked?.route.id).toBe('b')
    expect(blocked?.message).toContain('routed twice')
  })

  it('refuses `/app` and `/app/` on one host, which would shadow each other', async () => {
    const { service, settings } = await harness()
    settings.updateProxy({
      routes: [
        { id: 'a', host: 'same.example.com', path: '/app', target: 'external', url: 'http://10.0.0.5:1' },
        { id: 'b', host: 'same.example.com', path: '/app/', target: 'external', url: 'http://10.0.0.5:2' },
      ],
    })
    const blocked = service.routeViews().find(view => view.status === 'error')
    expect(blocked?.route.id).toBe('b')
    expect(blocked?.message).toContain('routed twice')
  })

  it('routes an upstream on the scheme’s default port, and does not block the table', async () => {
    // No listener is bound: a real preflight against :80/:443 would depend on the host.
    const { service, settings } = await harness()
    settings.updateProxy({
      enabled: true,
      httpPort: 4480,
      httpsPort: 4443,
      routes: [
        { id: 'plain', host: 'plain.example.com', target: 'external', url: 'http://10.0.0.5:80' },
        { id: 'secure', host: 'secure.example.com', target: 'external', url: 'https://10.0.0.6:443' },
      ],
    })

    const views = service.routeViews()
    expect(views.map(view => [view.status, view.upstream])).toEqual([
      ['ok', '10.0.0.5:80'],
      ['ok', '10.0.0.6:443'],
    ])
    expect(() => (service as unknown as { render: () => unknown }).render()).not.toThrow()
  })

  it('leaves an unroutable route out and keeps serving the rest', async () => {
    const { service, settings, breakNannySpawn } = await harness()
    settings.updateProxy({
      enabled: true,
      httpPort: 4480,
      httpsPort: 4443,
      routes: [
        { id: 'ok', host: 'ok.example.com', target: 'external', url: 'http://10.0.0.5:8080' },
        { id: 'ghost', host: 'ghost.example.com', target: 'server', workspace: 'home', server: 'gone' },
        { id: 'pinned', host: 'pinned.example.com', target: 'external', url: 'http://10.0.0.6:80', tls: 'manual' },
      ],
    })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    stubPortPreflight()
    const posted: unknown[] = []
    vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(rendered) })
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }

    await expect(service.apply()).resolves.toBeUndefined()
    const text = JSON.stringify(posted[0])
    expect(text).toContain('ok.example.com')
    expect(text).not.toContain('ghost.example.com')
    expect(text).not.toContain('pinned.example.com')
    expect(service.routeViews().map(view => view.status)).toEqual(['ok', 'error', 'error'])

    ;(service as unknown as { admin: unknown }).admin = null
    vi.spyOn(service as unknown as { assertDns01Module: () => Promise<void> }, 'assertDns01Module').mockResolvedValue()
    const restore = breakNannySpawn()
    try {
      await expect(service.start()).rejects.toMatchObject({ code: 'ENGINE_NOT_READY' })
    }
    finally {
      restore()
    }
  })

  it('refuses a broken route only when the save adds or changes it', async () => {
    const { service, settings } = await harness()
    settings.updateProxy({ routes: [{ id: 'ghost', host: 'ghost.example.com', target: 'server', workspace: 'home', server: 'gone' }] })
    const current = service.config
    expect(service.routeProblems({ ...current, email: 'a@example.com' })).toEqual([])
    const added = { ...current, routes: [...current.routes, { ...current.routes[0]!, id: 'ghost2', host: 'ghost2.example.com' }] }
    expect(service.routeProblems(added)).toEqual([expect.stringContaining('does not exist')])
  })

  it('skips upstream verification only for the panel TLS listener and a route that opts out', async () => {
    const { service, settings } = await harness({
      control: () => ({ host: 'local', port: 3999, bindHost: '127.0.0.1', url: 'https://127.0.0.1:3999', protocol: 'https' }),
    })
    settings.updateProxy({
      enabled: true,
      routes: [
        { id: 'panel', host: 'panel.lan', target: 'panel' },
        { id: 'nas', host: 'nas.lan', target: 'external', url: 'https://nas.lan:5001' },
        { id: 'self', host: 'self.lan', target: 'external', url: 'https://10.0.0.9', upstreamSkipVerify: true },
      ],
    })
    const routes = (service as unknown as { engineRoutes: () => Array<{ host: string, upstreamSkipVerify?: boolean }> }).engineRoutes()
    expect(routes.map(route => [route.host, route.upstreamSkipVerify])).toEqual([['panel.lan', true], ['nas.lan', false], ['self.lan', true]])
  })

  it('dials the panel on the address it is bound to', async () => {
    const bound = { host: '192.168.1.5' as const, port: 3999, bindHost: '192.168.1.5', url: 'http://192.168.1.5:3999', protocol: 'http' as const }
    const { service, settings } = await harness({ control: () => bound })
    settings.updateProxy({ dns01: { enabled: true }, routes: [{ id: 'panel', host: 'panel.lan', target: 'panel' }] })
    expect(service.routeViews()[0]?.upstream).toBe('192.168.1.5:3999')
    const dns01 = (service as unknown as { dns01Input: (routes: unknown[]) => { endpoint: string } }).dns01Input([])
    expect(dns01.endpoint).toBe('http://192.168.1.5:3999/_acme')

    bound.bindHost = '0.0.0.0'
    expect(service.routeViews()[0]?.upstream).toBe('127.0.0.1:3999')
  })

  it('is off, then stopped with a reason once it is switched on without an engine', async () => {
    const { service, settings } = await harness()
    expect(service.status()).toMatchObject({ state: 'off', lastError: null })

    settings.updateProxy({ enabled: true })
    expect(service.status()).toMatchObject({ state: 'stopped', lastError: 'the proxy engine is not installed', urls: ['http://127.0.0.1:80', 'https://127.0.0.1:443'] })

    settings.updateProxy({ httpPort: 4480, httpsPort: 4443 })
    expect(service.status().urls).toEqual(['http://127.0.0.1:4480', 'https://127.0.0.1:4443'])
  })

  it('writes the settings a patch asks for, through the store', async () => {
    const { service, settings } = await harness()
    service.update({ enabled: true, httpPort: 4480, httpsPort: 4443, email: 'me@example.com' })

    expect(settings.proxy).toMatchObject({ enabled: true, httpPort: 4480, httpsPort: 4443, email: 'me@example.com' })
    expect(service.view().config.httpPort).toBe(4480)
  })

  it('merges a partial DNS-01 patch instead of resetting the group', async () => {
    const { settings } = await harness()
    settings.updateProxy({ dns01: { enabled: true, resolvers: ['1.1.1.1'] } })

    settings.updateProxy({ dns01: { enabled: false } })
    expect(settings.proxy.dns01).toEqual({ enabled: false, resolvers: ['1.1.1.1'] })

    settings.updateProxy({ dns01: { resolvers: null } })
    expect(settings.proxy.dns01).toEqual({ enabled: false, resolvers: [] })
  })

  it('drops the engine certificate for one name, and nothing else', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, ['dns.providers.acmeproxy'])
    settings.updateProxy({
      enabled: true,
      routes: [
        { id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'media', host: 'media.example.com', target: 'external', url: 'http://10.0.0.5:3001' },
      ],
    })
    const root = path.join(options.engineDir, 'data', 'certificates')
    for (const issuer of ['acme-v02.api.letsencrypt.org-directory', 'local']) {
      fs.mkdirSync(path.join(root, issuer, 'git.example.com'), { recursive: true })
      fs.writeFileSync(path.join(root, issuer, 'git.example.com', 'git.example.com.crt'), 'x')
      fs.mkdirSync(path.join(root, issuer, 'media.example.com'), { recursive: true })
    }

    await service.retryCertificate('git')

    expect(fs.existsSync(path.join(root, 'acme-v02.api.letsencrypt.org-directory', 'git.example.com'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'local', 'git.example.com'))).toBe(false)
    expect(fs.existsSync(path.join(root, 'local', 'media.example.com'))).toBe(true)
  })

  it.runIf(hasOpenssl)('names the certificate behind each route for the expiry alert', async () => {
    const { service, options, settings } = await harness()
    const pair = makePair('shop.example.com')
    service.saveCertificate('shop', 'Shop', pair.certificate, pair.privateKey)
    const external = { target: 'external', url: 'http://10.0.0.5:3000' } as const
    settings.updateProxy({
      enabled: true,
      routes: [
        { id: 'shop', host: 'Shop.Example.com', tls: 'manual', ...external },
        { id: 'shop-api', host: 'shop.example.com', path: '/api', tls: 'manual', ...external },
        { id: 'git', host: 'git.example.com', ...external },
        { id: 'new', host: 'new.example.com', ...external },
        { id: 'plain', host: 'plain.example.com', tls: 'off', ...external },
        { id: 'lan', host: 'nas.lan', ...external },
        { id: 'off', host: 'off.example.com', enabled: false, ...external },
      ],
    })
    const issued = path.join(options.engineDir, 'data', 'certificates', 'acme-v02.api.letsencrypt.org-directory', 'git.example.com')
    fs.mkdirSync(issued, { recursive: true })
    fs.writeFileSync(path.join(issued, 'git.example.com.crt'), makePair('git.example.com').certificate)
    // Left behind by CAs used before, read ahead of and after the current one: they end sooner and serve nothing.
    for (const ca of ['aaa.old-ca.test-directory', 'zzz.old-ca.test-directory']) {
      const previous = path.join(options.engineDir, 'data', 'certificates', ca, 'git.example.com')
      fs.mkdirSync(previous, { recursive: true })
      fs.writeFileSync(path.join(previous, 'git.example.com.crt'), makePair('git.example.com', 1).certificate)
    }
    fs.mkdirSync(options.logDir, { recursive: true })
    fs.writeFileSync(path.join(options.logDir, 'proxy.log'), `${JSON.stringify({ text: JSON.stringify({ logger: 'tls.renew', msg: 'could not get certificate from issuer', identifier: 'git.example.com', error: 'HTTP 403' }) })}\n`)
    expireCertificates(service)

    const served = service.servedCertificates()
    expect([...served.keys()].sort()).toEqual(['git.example.com', 'new.example.com', 'shop.example.com'])
    expect(served.get('shop.example.com')).toMatchObject({ id: 'uploaded:shop', source: 'uploaded', lifetimeMs: 3 * 86_400_000 })
    expect(served.get('git.example.com')).toMatchObject({ id: 'engine:git.example.com', source: 'engine', failure: 'HTTP 403', lifetimeMs: 3 * 86_400_000 })
    expect(served.get('new.example.com')).toBeNull()

    vi.useFakeTimers({ now: Date.now() + 5 * 86_400_000, toFake: ['Date'] })
    try {
      expireCertificates(service)
      expect(service.servedCertificates().get('shop.example.com'), 'an expired pair is still the one to report').toMatchObject({ id: 'uploaded:shop' })
    }
    finally {
      vi.useRealTimers()
    }
    settings.updateProxy({ enabled: false })
    expect(service.servedCertificates().size).toBe(0)
  })

  it('reports an uploaded pair for an automatic route it covers, once the engine loads the pairs', async () => {
    const { service, settings } = await harness()
    const wildcard = makePair('*.example.com')
    service.saveCertificate('wild', 'Wild', wildcard.certificate, wildcard.privateKey)
    const external = { target: 'external', url: 'http://10.0.0.5:3000' } as const
    const automatic = { id: 'b', host: 'b.example.com', ...external } as const
    settings.updateProxy({ enabled: true, routes: [automatic] })
    expect(service.servedCertificates().get('b.example.com')).toBeNull()
    settings.updateProxy({ routes: [automatic, { id: 'a', host: 'a.example.com', tls: 'manual', ...external }] })
    expect(service.servedCertificates().get('b.example.com')).toMatchObject({ id: 'uploaded:wild', source: 'uploaded' })
  })

  it('takes every route on the name out for a retry, and forgets it in the case Caddy stores it', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, [])
    stubPortPreflight()
    settings.updateProxy({
      enabled: true,
      httpPort: 18080,
      httpsPort: 18443,
      routes: [
        { id: 'git', host: 'Git.Example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'git-api', host: 'git.example.com', path: '/api', target: 'external', url: 'http://10.0.0.5:3001' },
        { id: 'other', host: 'other.example.com', target: 'external', url: 'http://10.0.0.6:3000' },
      ],
    })
    const root = path.join(options.engineDir, 'data', 'certificates', 'acme-v02.api.letsencrypt.org-directory')
    fs.mkdirSync(path.join(root, 'git.example.com'), { recursive: true })
    const engine = await stubEngine(options)

    try {
      await service.initialize()
      await service.retryCertificate('git')
      const staged = JSON.stringify(engine.loads[1])
      expect(staged, 'a sibling route on the name stayed in the staged config').not.toContain('git.example.com')
      expect(staged).toContain('other.example.com')
      expect(fs.existsSync(path.join(root, 'git.example.com'))).toBe(false)
    }
    finally {
      await engine.stop()
    }
  })

  it('retries without restarting the engine, by taking the name out and putting it back', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, ['dns.providers.acmeproxy'])
    const engine = await stubEngine(options)
    const { loads } = engine

    try {
      settings.updateProxy({
        enabled: true,
        httpPort: 18080,
        httpsPort: 18443,
        routes: [
          { id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
          { id: 'media', host: 'media.example.com', target: 'external', url: 'http://10.0.0.5:3001' },
        ],
      })
      const root = path.join(options.engineDir, 'data', 'certificates', 'local')
      fs.mkdirSync(path.join(root, 'git.example.com'), { recursive: true })

      // Boot first: that adopts the running engine's admin record, or the engine reads as merely starting.
      await service.initialize()
      const before = loads.length

      await service.retryCertificate('git')

      const sent = loads.slice(before)
      expect(sent).toHaveLength(2)
      const hosts = (config: any): string[] => JSON.stringify(config.apps.http.servers.https.routes)
        .match(/git\.example\.com/g) ?? []
      expect(hosts(sent[0])).toHaveLength(0)
      expect(hosts(sent[1]!).length).toBeGreaterThan(0)
      expect(JSON.stringify(sent[0])).toContain('media.example.com')
      expect(isProcessAlive(engine.pid)).toBe(true)
      expect(fs.existsSync(path.join(root, 'git.example.com'))).toBe(false)
    }
    finally {
      await engine.stop()
    }
  })

  it('drops certificates for names it no longer serves, and keeps the rest', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, ['dns.providers.acmeproxy'])
    const engine = await stubEngine(options)

    try {
      const root = path.join(options.engineDir, 'data', 'certificates')
      const make = (issuer: string, host: string): string => {
        const dir = path.join(root, issuer, host)
        fs.mkdirSync(dir, { recursive: true })
        fs.writeFileSync(path.join(dir, `${host}.crt`), 'x')
        return dir
      }
      const gone = make('acme-v02.api.letsencrypt.org-directory', 'gone.example.com')
      const disabled = make('acme-v02.api.letsencrypt.org-directory', 'off.example.com')
      const fallback = make('local', 'hh-fallback.invalid')
      const live = make('acme-v02.api.letsencrypt.org-directory', 'git.example.com')

      settings.updateProxy({
        enabled: true,
        httpPort: 18080,
        httpsPort: 18443,
        routes: [
          { id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
          { id: 'off', host: 'off.example.com', target: 'external', url: 'http://10.0.0.5:3001', enabled: false },
        ],
      })
      await service.initialize()
      await service.apply({ force: true })

      expect(fs.existsSync(gone)).toBe(false)
      expect(fs.existsSync(live)).toBe(true)
      expect(fs.existsSync(disabled)).toBe(true)
      expect(fs.existsSync(fallback)).toBe(true)
    }
    finally {
      await engine.stop()
    }
  })

  it('refuses to retry a name no CA issues for, or one it does not know', async () => {
    const { service, settings } = await harness()
    writeStubEngine(service.enginePath, ['dns.providers.acmeproxy'])
    settings.updateProxy({
      enabled: true,
      routes: [
        { id: 'lan', host: 'gitea.lan', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'off', host: 'plain.example.com', target: 'external', url: 'http://10.0.0.5:3001', tls: 'off' },
      ],
    })

    await expect(service.retryCertificate('lan')).rejects.toMatchObject({ code: 'PROXY_CERT_NOT_MANAGED' })
    await expect(service.retryCertificate('off')).rejects.toMatchObject({ code: 'PROXY_CERT_NOT_MANAGED' })
    await expect(service.retryCertificate('ghost')).rejects.toMatchObject({ code: 'PROXY_ROUTE_UNKNOWN' })
  })

  it('records the refusal when the engine rejects a configuration', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, ['dns.providers.acmeproxy'])
    settings.updateProxy({
      enabled: true,
      httpPort: 18080,
      httpsPort: 18443,
      // Two routes: the retry removes one, and a single route refuses the retry outright.
      routes: [
        { id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'other', host: 'other.example.com', target: 'external', url: 'http://10.0.0.6:3000' },
      ],
    })
    const engine = await stubEngine(options, { status: 400, message: 'not a valid configuration' })

    try {
      await service.initialize()

      await expect(service.retryCertificate('git')).rejects.toMatchObject({ code: 'PROXY_CONFIG_REJECTED' })

      const status = service.status()
      expect(status.lastError, 'a refused configuration was not recorded').toBeTruthy()
      expect(status.lastError).toContain('not a valid configuration')
      expect(status.state).toBe('running')
    }
    finally {
      await engine.stop()
    }
  })

  it('stops an engine still running for a proxy switched off while the panel was down', async () => {
    const { service, options } = await harness()
    writeStubEngine(service.enginePath, [])
    const engine = await stubEngine(options)
    const stop = vi.spyOn(service as unknown as { stopNow: () => Promise<void> }, 'stopNow')

    try {
      await service.initialize()
      expect(stop, 'a disabled proxy left its engine serving the old routes').toHaveBeenCalledTimes(1)
    }
    finally {
      await engine.stop()
    }
  })

  it('does not start anything for a config that is only switched off', async () => {
    const { service } = await harness()
    await expect(service.start()).rejects.toThrow('switched off')
    await expect(service.apply()).resolves.toBeUndefined()
  })

  it('kills every survivor of a stop, not just the first pid', async () => {
    // A short grace: the escalation is under test, not the 10 s wait.
    const { service, options, dir } = await harness({ stopGraceMs: 300 })
    const stub = await twoStubbornProcesses(dir)
    fs.mkdirSync(options.stateDir, { recursive: true })
    writeNannyState(nannyStatePath(options.stateDir, 'proxy'), {
      serverId: 'proxy',
      nannyPid: stub.pids[0]!,
      childPid: stub.pids[1]!,
      startedAt: Date.now(),
      logFile: '',
      heartbeatAt: Date.now(),
    })

    try {
      await service.stop()

      // Polled, because a signalled process takes a moment to actually leave.
      const deadline = Date.now() + 5000
      while (Date.now() < deadline && stub.pids.some(isProcessAlive))
        await new Promise(resolve => setTimeout(resolve, 50))
      for (const pid of stub.pids)
        expect(isProcessAlive(pid)).toBe(false)
    }
    finally {
      stub.stop()
    }
  })

  it('does not signal a pid a stale record names, which is somebody else by now', async () => {
    const { service, options } = await harness({ stopGraceMs: 100 })
    const stranger = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const strangerPid = stranger.pid!
    fs.mkdirSync(options.stateDir, { recursive: true })
    writeNannyState(nannyStatePath(options.stateDir, 'proxy'), {
      serverId: 'proxy',
      nannyPid: strangerPid,
      childPid: strangerPid,
      startedAt: Date.now() - 3_600_000,
      logFile: '',
      heartbeatAt: Date.now() - 3_600_000,
    })

    try {
      await service.stop()
      expect(isProcessAlive(strangerPid), 'a stale record must not name a process that is not the engine').toBe(true)
      expect(fs.existsSync(nannyStatePath(options.stateDir, 'proxy'))).toBe(false)
    }
    finally {
      try {
        process.kill(strangerPid, 'SIGKILL')
      }
      catch {
      }
    }
  })

  it('survives a nanny that cannot be spawned, and reads as a failure', async () => {
    const { service, settings, options, breakNannySpawn } = await harness()
    writeStubEngine(service.enginePath, ['http.handlers.reverse_proxy'])
    stubPortPreflight()
    settings.updateProxy({ enabled: true, httpPort: 4480, httpsPort: 4443 })
    // The real readiness poll, to prove it returns once the nanny is gone rather than after 20 s.
    delete options.waitReady

    const restore = breakNannySpawn()
    let failure: unknown
    try {
      failure = await service.start().then(() => null, (error: unknown) => error)
    }
    finally {
      restore()
    }

    expect((failure as { code?: string }).code).toBe('ENGINE_NOT_READY')
    expect((failure as Error).message).toContain('could not be started')
    expect(fs.existsSync(options.adminPath)).toBe(false)
  })

  it('rejects a truncated admin answer instead of waiting for one that never ends', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, ['http.handlers.reverse_proxy'])
    stubPortPreflight()
    settings.updateProxy({ enabled: true, httpPort: 4480, httpsPort: 4443 })
    const admin = http.createServer((_request, response) => {
      response.writeHead(200, { 'content-type': 'application/json' })
      response.write('{"partial":')
      setTimeout(() => response.socket?.destroy(), 50)
    })
    await new Promise<void>(resolve => admin.listen(0, '127.0.0.1', resolve))
    const port = (admin.address() as AddressInfo).port
    fs.mkdirSync(options.stateDir, { recursive: true })
    fs.writeFileSync(options.adminPath, JSON.stringify({ kind: 'tcp', host: '127.0.0.1', port, origin: `http://127.0.0.1:${port}` }))
    try {
      ;(service as unknown as { admin: unknown }).admin = { kind: 'tcp', host: '127.0.0.1', port, origin: `http://127.0.0.1:${port}` }

      await expect(service.apply({ force: true })).rejects.toMatchObject({ code: 'ENGINE_UNREACHABLE' })
    }
    finally {
      await new Promise<void>(resolve => admin.close(() => resolve()))
    }
  })

  it.runIf(hasOpenssl)('calls a public name on the engine’s own CA a fallback, and says when it tries again', async () => {
    const { service, options, settings } = await harness()
    const pair = makePair('git.example.com')
    const dir = path.join(options.engineDir, 'data', 'certificates', 'local', 'git.example.com')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'git.example.com.crt'), pair.certificate)
    settings.updateProxy({
      routes: [
        { id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'lan', host: 'gitea.lan', target: 'external', url: 'http://10.0.0.5:3001' },
      ],
    })

    const views = service.routeViews()
    expect(views[0]?.certificate).toMatchObject({ state: 'fallback' })
    // certmagic renews with a third of the lifetime left: two thirds of this pair's three days.
    expect(views[0]?.certificate?.retryInMinutes).toBe(2880)
    expect(views[1]?.certificate).toMatchObject({ state: 'pending' })
    expect(views[1]?.certificate?.retryInMinutes).toBeUndefined()
  })

  it.runIf(hasOpenssl)('calls a local name local once its own CA has issued for it', async () => {
    // Two harnesses: the certificate snapshot is cached for 15 s, so one service cannot see its leaf appear.
    const before = await harness()
    before.settings.updateProxy({ routes: [{ id: 'lan', host: 'gitea.lan', target: 'external', url: 'http://10.0.0.5:3001' }] })
    expect(before.service.routeViews()[0]?.certificate).toMatchObject({ state: 'pending' })

    const { service, options, settings } = await harness()
    settings.updateProxy({ routes: [{ id: 'lan', host: 'gitea.lan', target: 'external', url: 'http://10.0.0.5:3001' }] })
    const pair = makePair('gitea.lan')
    const dir = path.join(options.engineDir, 'data', 'certificates', 'local', 'gitea.lan')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'gitea.lan.crt'), pair.certificate)

    expect(service.routeViews()[0]?.certificate).toMatchObject({ state: 'local' })
    expect(service.view().routes[0]?.certificate?.state).toBe('local')
  })

  it('reports a local name the engine refused as failed, naming the engine’s reason', async () => {
    const { service, options, settings } = await harness()
    settings.updateProxy({ routes: [{ id: 'lan', host: 'gitea.lan', target: 'external', url: 'http://10.0.0.5:3001' }] })
    const line = (inner: Record<string, unknown>): string =>
      `${JSON.stringify({ ts: 1, stream: 'stderr', text: JSON.stringify(inner) })}\n`
    fs.mkdirSync(options.logDir, { recursive: true })
    fs.writeFileSync(path.join(options.logDir, 'proxy.log'), line({
      logger: 'tls.obtain',
      msg: 'could not get certificate from issuer',
      identifier: 'gitea.lan',
      error: 'HTTP 400 urn:ietf:params:acme:error:rejectedIdentifier - Cannot issue for "gitea.lan"',
    }))

    expect(service.routeViews()[0]?.certificate).toMatchObject({
      state: 'failed',
      message: 'HTTP 400 urn:ietf:params:acme:error:rejectedIdentifier - Cannot issue for "gitea.lan"',
    })
  })

  it('keeps the CA’s reason when the engine falls back to its own CA', async () => {
    const { service, options, settings } = await harness()
    const pair = makePair('git.example.com')
    const dir = path.join(options.engineDir, 'data', 'certificates', 'local', 'git.example.com')
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(path.join(dir, 'git.example.com.crt'), pair.certificate)
    settings.updateProxy({ routes: [{ id: 'git', host: 'git.example.com', target: 'external', url: 'http://10.0.0.5:3000' }] })

    const line = (inner: Record<string, unknown>): string =>
      `${JSON.stringify({ ts: 1, stream: 'stderr', text: JSON.stringify(inner) })}\n`
    fs.mkdirSync(options.logDir, { recursive: true })
    fs.writeFileSync(path.join(options.logDir, 'proxy.log'), [
      line({ logger: 'tls.obtain', msg: 'could not get certificate from issuer', identifier: 'git.example.com', error: 'HTTP 400 urn:ietf:params:acme:error:rejectedIdentifier' }),
      line({ logger: 'tls.obtain', msg: 'certificate obtained successfully', identifier: 'git.example.com', issuer: 'local' }),
    ].join(''))

    expect(service.routeViews()[0]?.certificate?.message).toContain('rejectedIdentifier')

    fs.appendFileSync(path.join(options.logDir, 'proxy.log'), line({ logger: 'tls.obtain', msg: 'certificate obtained successfully', identifier: 'git.example.com', issuer: 'acme-v02.api.letsencrypt.org-directory' }))
    expireCertificates(service)
    expect(service.routeViews()[0]?.certificate?.message).not.toContain('rejectedIdentifier')
  })

  it.runIf(hasOpenssl)('refuses to serve a pair that expired in place, and says so', async () => {
    const { service, settings, options } = await harness()
    writePair(options.tlsDir, 'old', makePair('old.example.com'))
    settings.updateProxy({
      certificates: [{ id: 'old', label: 'Old' }],
      routes: [{ id: 'h', host: 'old.example.com', target: 'external', url: 'http://10.0.0.5:1', tls: 'manual' }],
    })
    expect(service.routeViews()[0]?.status).toBe('ok')

    vi.useFakeTimers()
    vi.setSystemTime(new Date('2035-01-01T00:00:00Z'))
    try {
      const view = service.certificateViews()[0]
      expect(view).toMatchObject({ id: 'old', present: true, used: false })
      expect(view?.error).toContain('expired')

      const route = service.routeViews()[0]
      expect(route?.status).toBe('error')
      expect(route?.certificate?.state).toBe('failed')
      expect(route?.certificate?.message).toContain('expired')
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.runIf(hasOpenssl)('serves the usable pair, and marks the shadowed one unused', async () => {
    const { service, settings, options } = await harness()
    writePair(options.tlsDir, 'good', makePair('good.example.com'))
    writePair(options.tlsDir, 'old', brokenPair())
    settings.updateProxy({ certificates: [{ id: 'good', label: 'Good' }, { id: 'old', label: 'Old' }] })
    settings.updateProxy({
      routes: [{ id: 'h', host: 'good.example.com', target: 'external', url: 'http://10.0.0.5:1', tls: 'manual' }],
    })

    expect(service.routeViews()[0]?.status).toBe('ok')
    expect(service.routeViews()[0]?.certificate?.state).toBe('uploaded')
    expect(service.certificateViews().map(entry => [entry.id, entry.used])).toEqual([['good', true], ['old', false]])
  })

  it.runIf(hasOpenssl)('reflects a route edit in `used` at once, not after the cache turns over', async () => {
    const { service, settings, options } = await harness()
    writePair(options.tlsDir, 'wild', makePair('*.example.com'))
    writePair(options.tlsDir, 'exact', makePair('special.example.com'))
    settings.updateProxy({ certificates: [{ id: 'wild', label: 'Wild' }, { id: 'exact', label: 'Exact' }] })
    expect(service.certificateViews().map(entry => entry.used)).toEqual([false, false])

    settings.updateProxy({
      routes: [
        { id: 'a', host: 'a.example.com', target: 'external', url: 'http://10.0.0.5:1', tls: 'manual' },
        { id: 's', host: 'special.example.com', target: 'external', url: 'http://10.0.0.5:1', tls: 'manual' },
      ],
    })
    expect(service.certificateViews().map(entry => [entry.id, entry.used])).toEqual([['wild', true], ['exact', true]])
  })

  it.runIf(hasOpenssl)('marks only one of two identical pairs as the one being served', async () => {
    const { service, settings, options } = await harness()
    writePair(options.tlsDir, 'wild', makePair('*.example.com'))
    writePair(options.tlsDir, 'exact', makePair('special.example.com'))
    writePair(options.tlsDir, 'copy', makePair('special.example.com'))
    settings.updateProxy({
      certificates: [{ id: 'wild', label: 'Wild' }, { id: 'exact', label: 'Exact' }, { id: 'copy', label: 'Copy' }],
      routes: [{ id: 's', host: 'special.example.com', target: 'external', url: 'http://10.0.0.5:1', tls: 'manual' }],
    })

    expect(service.certificateViews().map(entry => [entry.id, entry.used])).toEqual([
      ['wild', false],
      ['exact', true],
      ['copy', false],
    ])
  })

  it.runIf(hasOpenssl)('notices a stored pair that was replaced by an expired one', async () => {
    const { service, settings, options } = await harness()
    writePair(options.tlsDir, 'p', makePair('p.example.com'))
    settings.updateProxy({
      certificates: [{ id: 'p', label: 'P' }],
      routes: [{ id: 'r', host: 'p.example.com', target: 'external', url: 'http://10.0.0.5:1', tls: 'manual' }],
    })
    expect(service.routeViews()[0]?.status).toBe('ok')

    writePair(options.tlsDir, 'p', brokenPair())
    expireCertificates(service)
    expect(service.certificateViews()[0]?.error).not.toBeNull()
    expect(service.routeViews()[0]?.status).toBe('error')
  })

  it('refuses a pair that is not a certificate, and stores none', async () => {
    const { service, settings } = await harness()
    expect(service.saveCertificate('m', 'Mine', '', '').ok).toBe(false)
    expect(settings.proxy.certificates).toEqual([])
    expect(service.view().certificates).toEqual([])
  })
})

describe('an uploaded pair replaced in place', () => {
  it.runIf(hasOpenssl)('reaches the engine, and a forced apply asks it to revalidate', async () => {
    const { service, options, settings } = await harness()
    writeStubEngine(service.enginePath, [])
    stubPortPreflight()
    writePair(options.tlsDir, 'mine', makePair('pinned.lan'))
    settings.updateProxy({
      enabled: true,
      httpPort: 18080,
      httpsPort: 18443,
      certificates: [{ id: 'mine', label: '' }],
      routes: [{ id: 'pinned', host: 'pinned.lan', target: 'external', url: 'http://10.0.0.5:3000', tls: 'manual' }],
    })
    const engine = await stubEngine(options)

    try {
      await service.initialize()
      expect(engine.loads).toHaveLength(1)
      const tagsOf = (load: any): unknown => load.apps.tls.certificates.load_files[0].tags

      writePair(options.tlsDir, 'mine', makePair('pinned.lan'))
      const later = new Date(Date.now() + 10_000)
      for (const file of ['mine.crt.pem', 'mine.key.pem'])
        fs.utimesSync(path.join(options.tlsDir, file), later, later)
      await service.apply()
      expect(engine.loads, 'a replaced pair must reach the engine').toHaveLength(2)
      expect(tagsOf(engine.loads[1])).not.toEqual(tagsOf(engine.loads[0]))
      expect(engine.headers[1]?.['cache-control']).toBeUndefined()

      await service.apply({ force: true })
      expect(engine.headers[2]?.['cache-control']).toBe('must-revalidate')
    }
    finally {
      await engine.stop()
    }
  })
})

describe('the failure-log cache', () => {
  const failureLine = (identifier: string, error: string): string =>
    `${JSON.stringify({ ts: 1, stream: 'stderr', text: JSON.stringify({ logger: 'tls.obtain', msg: 'could not get certificate from issuer', identifier, error }) })}\n`

  it('reads the log once per snapshot, and again once the snapshot is due', async () => {
    const { service, options, settings } = await harness()
    settings.updateProxy({ routes: [
      { id: 'a', host: 'a.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
      { id: 'b', host: 'b.example.com', target: 'external', url: 'http://10.0.0.5:3001' },
    ] })
    fs.mkdirSync(options.logDir, { recursive: true })
    const logFile = path.join(options.logDir, 'proxy.log')
    fs.writeFileSync(logFile, failureLine('a.example.com', 'first failure'))

    const openSpy = vi.spyOn(fs, 'openSync')
    try {
      for (let i = 0; i < 10; i++)
        service.routeViews()
      const logReads = openSpy.mock.calls.filter(([target]) => String(target) === logFile).length
      expect(logReads, `opened the log ${logReads} times inside one snapshot`).toBe(1)

      fs.appendFileSync(logFile, failureLine('b.example.com', 'second failure'))
      expireCertificates(service)
      const after = service.routeViews()
      expect(after.find(view => view.route.id === 'b')?.certificate?.message).toContain('second failure')
    }
    finally {
      openSpy.mockRestore()
    }
  })

  it('reads only the end of a large log', async () => {
    const { service, options, settings } = await harness()
    settings.updateProxy({ routes: [{ id: 'a', host: 'a.example.com', target: 'external', url: 'http://10.0.0.5:3000' }] })
    fs.mkdirSync(options.logDir, { recursive: true })
    const logFile = path.join(options.logDir, 'proxy.log')
    const filler = `${JSON.stringify({ ts: 1, stream: 'stderr', text: 'x'.repeat(200) })}\n`
    fs.writeFileSync(logFile, filler.repeat(10_000) + failureLine('a.example.com', 'the latest failure'))

    const wholeReads = vi.spyOn(fs, 'readFileSync')
    const tailReads = vi.spyOn(fs, 'readSync')
    try {
      expect(service.routeViews()[0]?.certificate?.message).toContain('the latest failure')
      expect(wholeReads.mock.calls.filter(([target]) => String(target) === logFile), 'the whole log is never read').toEqual([])
      const bytes = tailReads.mock.results.reduce((sum, result) => sum + (result.value as number), 0)
      expect(bytes).toBeLessThanOrEqual(64 * 1024)
    }
    finally {
      wholeReads.mockRestore()
      tailReads.mockRestore()
    }
  })

  it('notices a rotation that replaces the file', async () => {
    // A cache keyed on mtime alone can serve old content when the replacement lands in the same millisecond.
    const { service, options, settings } = await harness()
    settings.updateProxy({ routes: [{ id: 'a', host: 'a.example.com', target: 'external', url: 'http://10.0.0.5:3000' }] })
    fs.mkdirSync(options.logDir, { recursive: true })
    const logFile = path.join(options.logDir, 'proxy.log')
    fs.writeFileSync(logFile, failureLine('a.example.com', 'before rotation'))
    expect(service.routeViews()[0]?.certificate?.message).toContain('before rotation')

    fs.renameSync(logFile, `${logFile}.1`)
    fs.writeFileSync(logFile, failureLine('a.example.com', 'after rotation'))
    expireCertificates(service)

    expect(service.routeViews()[0]?.certificate?.message).toContain('after rotation')
  })
})

/** Under setcap the engine is non-dumpable, so lsof/fuser list no holder for the port it serves on. */
describe('the port preflight and its own engine', () => {
  function liveState(options: ProxyServiceOptions): void {
    writeNannyState(nannyStatePath(options.stateDir, 'proxy'), {
      serverId: 'proxy',
      nannyPid: process.pid,
      childPid: process.pid,
      // This process stands in for the engine, so its own age is the only truthful start stamp.
      startedAt: Date.now(),
      logFile: path.join(options.logDir ?? '', 'proxy.log'),
      heartbeatAt: Date.now(),
    })
  }

  /** A real listener, so the preflight sees a busy port and an empty holder list. */
  async function busyPort(): Promise<{ port: number, close: () => Promise<void> }> {
    const server = http.createServer((_request, response) => response.end('x'))
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as AddressInfo).port
    return {
      port,
      close: async () => new Promise<void>(resolve => server.close(() => resolve())),
    }
  }

  function preflight(service: ProxyService, httpPort = 80, httpsPort = 443): Promise<void> {
    return (service as unknown as { assertPortsFree: (h: number, s: number) => Promise<void> }).assertPortsFree.apply(service, [httpPort, httpsPort])
  }

  it('passes when the engine is live and the config binds the port', async () => {
    const { service, options, settings } = await harness()
    const listener = await busyPort()
    try {
      liveState(options)
      settings.updateProxy({
        enabled: true,
        httpPort: listener.port,
        httpsPort: listener.port,
        routes: [{ id: 'r', host: 'r.example.com', target: 'external', url: 'http://127.0.0.1:4000' }],
      })
      fs.mkdirSync(options.stateDir, { recursive: true })
      fs.writeFileSync(path.join(options.stateDir, 'applied.json'), JSON.stringify({ httpPort: listener.port, httpsPort: listener.port, at: Date.now() }))

      await expect(preflight(service, listener.port, listener.port)).resolves.toBeUndefined()
    }
    finally {
      await listener.close()
    }
  })

  it('passes while the only route points at a stopped server', async () => {
    const { service, options, settings } = await harness({
      resolveServer: () => ({ url: null, message: 'blog is not running' }),
    })
    const listener = await busyPort()
    try {
      liveState(options)
      settings.updateProxy({
        enabled: true,
        httpPort: listener.port,
        httpsPort: listener.port,
        routes: [{ id: 'blog', host: 'blog.example.com', target: 'server', workspace: 'default', server: 'blog' }],
      })
      fs.mkdirSync(options.stateDir, { recursive: true })
      fs.writeFileSync(path.join(options.stateDir, 'applied.json'), JSON.stringify({ httpPort: listener.port, httpsPort: listener.port, at: Date.now() }))

      await expect(preflight(service, listener.port, listener.port)).resolves.toBeUndefined()
    }
    finally {
      await listener.close()
    }
  })

  it('refuses a stranger on a configured but unbound port', async () => {
    const { service, options, settings } = await harness()
    const stranger = await busyPort()
    try {
      liveState(options)
      settings.updateProxy({
        enabled: true,
        httpPort: 18080,
        httpsPort: stranger.port,
        routes: [{ id: 'r', host: 'r.example.com', target: 'external', url: 'http://127.0.0.1:4000', tls: 'off' }],
      })
      fs.mkdirSync(options.stateDir, { recursive: true })
      fs.writeFileSync(path.join(options.stateDir, 'applied.json'), JSON.stringify({ httpPort: 18080, httpsPort: null, at: Date.now() }))

      await expect(preflight(service, 18080, stranger.port)).rejects.toMatchObject({ code: 'PROXY_PORT_IN_USE' })
    }
    finally {
      await stranger.close()
    }
  })

  it('still refuses a busy port it cannot attribute and did not apply', async () => {
    const { service, options } = await harness()
    const listener = await busyPort()
    try {
      liveState(options)
      await expect(preflight(service, listener.port, listener.port)).rejects.toMatchObject({ code: 'PROXY_PORT_IN_USE' })
    }
    finally {
      await listener.close()
    }
  })

  it('refuses when there is no state at all, whatever the port', async () => {
    const { service } = await harness()
    const listener = await busyPort()
    try {
      await expect(preflight(service, listener.port, listener.port)).rejects.toMatchObject({ code: 'PROXY_PORT_IN_USE' })
    }
    finally {
      await listener.close()
    }
  })
})

describe('re-applying when a certificate arrives', () => {
  /** `sync()` returns early unless the proxy is on and the engine is installed. */
  function syncable(service: ProxyService, routes: Array<Record<string, unknown>> = [{ id: 'a', host: 'a.example.com', target: 'external', url: 'http://10.0.0.5:3000' }]): void {
    vi.spyOn(service, 'config', 'get').mockReturnValue(config({ enabled: true, routes }))
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    vi.spyOn(service, 'installed').mockReturnValue(true)
    // What an accepted apply settles; these tests stub `apply`.
    ;(service as unknown as { engineDiffers: boolean }).engineDiffers = false
  }

  function certificates(service: ProxyService, states: Record<string, string>): void {
    vi.spyOn(service as unknown as { certificateFor: (route: { id: string }) => unknown }, 'certificateFor')
      .mockImplementation(route => ({ state: states[route.id] ?? 'pending', message: null }))
  }

  it('re-applies once the certificate state flips', async () => {
    const { service } = await harness()
    const apply = vi.spyOn(service, 'apply').mockResolvedValue()
    syncable(service)
    const states: Record<string, string> = { a: 'pending' }
    certificates(service, states)

    await service.sync()
    expect(apply).toHaveBeenCalledTimes(1)
    await service.sync()
    expect(apply, 'a steady state is not a change').toHaveBeenCalledTimes(1)

    states.a = 'issued'
    await service.sync()
    expect(apply).toHaveBeenCalledTimes(2)
  })

  it('retries an apply that failed when the engine was reattached', async () => {
    const { service } = await harness()
    syncable(service)
    certificates(service, { a: 'issued' })
    const apply = vi.spyOn(service, 'apply').mockResolvedValue()

    await service.sync()
    expect(apply, 'a failed boot apply must be retried').toHaveBeenCalledTimes(1)
  })

  it('retries on the next tick when the apply fails, and records why', async () => {
    const { service } = await harness()
    syncable(service)
    const states: Record<string, string> = { a: 'pending' }
    certificates(service, states)
    const apply = vi.spyOn(service, 'apply')
      .mockRejectedValueOnce(new Error('port 80 is already in use'))
      .mockResolvedValue()
    const record = vi.spyOn(service, 'recordError')

    await service.sync()
    states.a = 'issued'

    await service.sync()
    expect(apply).toHaveBeenCalledTimes(1)
    // status() is stubbed above, so read the recorded error as the real status getter would.
    expect(record).toHaveBeenCalledWith(expect.stringContaining('port 80 is already in use'))

    await service.sync()
    expect(apply, 'a backed-off retry must not fire immediately').toHaveBeenCalledTimes(1)
    vi.setSystemTime(Date.now() + 10 * 60_000)
    await service.sync()
    expect(apply, 'a failed apply must be retried once the backoff elapses').toHaveBeenCalledTimes(2)
  })

  it('does not re-record the same error every second', async () => {
    const { service } = await harness()
    syncable(service)
    const states: Record<string, string> = { a: 'pending' }
    certificates(service, states)
    vi.spyOn(service, 'apply').mockRejectedValue(new Error('still broken'))
    const record = vi.spyOn(service, 'recordError')

    await service.sync()
    states.a = 'issued'
    await service.sync()
    await service.sync()
    await service.sync()

    expect(record, 'recorded once, not once per tick').toHaveBeenCalledTimes(1)
  })

  it('re-applies when a server route\'s entry comes up or goes down, and only then', async () => {
    let url: string | null = null
    const { service } = await harness({ resolveServer: () => ({ url, message: url === null ? 'stopped' : null }) })
    const apply = vi.spyOn(service, 'apply').mockResolvedValue()
    syncable(service, [{ id: 'web', host: 'web.example.com', target: 'server', workspace: 'default', server: 'web' }])
    certificates(service, { web: 'issued' })

    await service.sync()
    url = '127.0.0.1:8080'
    await service.sync()
    expect(apply, 'the entry came up, so the route must be applied').toHaveBeenCalledTimes(2)

    await service.sync()
    await service.sync()
    expect(apply).toHaveBeenCalledTimes(2)

    url = null
    await service.sync()
    expect(apply, 'the entry went down, so the route must leave the engine').toHaveBeenCalledTimes(3)
  })

  it('compares the first tick against what the boot apply was built from', async () => {
    let url: string | null = null
    const { service, settings } = await harness({ resolveServer: () => ({ url, message: url === null ? 'stopped' : null }) })
    settings.updateProxy({ enabled: true, routes: [{ id: 'web', host: 'web.example.com', target: 'server', workspace: 'default', server: 'web' }] })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    stubPortPreflight()
    const posted: unknown[] = []
    vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(rendered) })
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }

    await service.apply()
    expect(posted).toHaveLength(1)
    expect(JSON.stringify(posted[0])).not.toContain('web.example.com')

    url = '127.0.0.1:8080'
    await service.sync()
    expect(posted, 'the first tick must apply the entry that came up after boot').toHaveLength(2)
    expect(JSON.stringify(posted[1])).toContain('web.example.com')
  })
})

describe('engine work that overlaps', () => {
  it('runs one apply at a time, so a second one sees what the first applied', async () => {
    const { service, settings } = await harness()
    settings.updateProxy({ enabled: true, routes: [{ id: 'a', host: 'a.example.com', target: 'external', url: 'http://10.0.0.5:3000' }] })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    stubPortPreflight()
    let inFlight = 0
    let most = 0
    const post = vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async () => {
        inFlight += 1
        most = Math.max(most, inFlight)
        await new Promise(resolve => setTimeout(resolve, 50))
        inFlight -= 1
      })
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }

    await Promise.all([service.apply(), service.apply(), service.revert().catch(() => undefined)])
    expect(most).toBe(1)
    expect(post, 'the second apply finds the configuration already in place').toHaveBeenCalledTimes(1)
  })

  it('joins a sync already in flight instead of counting its failure twice', async () => {
    const { service } = await harness()
    vi.spyOn(service, 'config', 'get').mockReturnValue(config({ enabled: true, routes: [{ id: 'a', host: 'a.example.com', target: 'external', url: 'http://10.0.0.5:3000' }] }))
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    vi.spyOn(service, 'installed').mockReturnValue(true)
    const apply = vi.spyOn(service, 'apply').mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 50))
      throw new Error('engine busy')
    })

    await Promise.all([service.sync(), service.sync()])
    expect(apply).toHaveBeenCalledTimes(1)
    expect((service as unknown as { syncFailures: number }).syncFailures).toBe(1)
  })
})

describe('applying while the exposure rule refuses the panel routes', () => {
  it('leaves the panel-serving routes out, says why, and serves them again once allowed', async () => {
    let blocked: string | null = 'no password is set'
    const { service, settings } = await harness({ exposureBlocked: () => blocked })
    settings.updateProxy({
      enabled: true,
      routes: [
        { id: 'panel', host: 'panel.example.com', target: 'panel' },
        { id: 'sneaky', host: 'sneaky.example.com', target: 'external', url: 'http://localhost:3999' },
        { id: 'other', host: 'other.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
      ],
    })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    stubPortPreflight()
    const posted: unknown[] = []
    vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(rendered) })
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }

    await service.apply()
    expect(posted).toHaveLength(1)
    const first = JSON.stringify(posted[0])
    expect(first).toContain('other.example.com')
    expect(first).not.toContain('panel.example.com')
    expect(first).not.toContain('sneaky.example.com')
    expect((service as unknown as { lastError: string | null }).lastError).toBe('no password is set')

    await service.sync()
    blocked = null
    await service.sync()
    expect(posted).toHaveLength(2)
    expect(JSON.stringify(posted[1])).toContain('panel.example.com')
  })

  it('keeps them out while a certificate of another name is retried', async () => {
    const { service, settings } = await harness({ exposureBlocked: () => 'no password is set' })
    settings.updateProxy({
      enabled: true,
      routes: [
        { id: 'panel', host: 'panel.example.com', target: 'panel' },
        { id: 'retry', host: 'retry.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'other', host: 'other.example.com', target: 'external', url: 'http://10.0.0.5:3001' },
      ],
    })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    stubPortPreflight()
    const posted: string[] = []
    vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(JSON.stringify(rendered)) })
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }

    await service.retryCertificate('retry')
    expect(posted).toHaveLength(2)
    expect(posted[0]).toContain('other.example.com')
    for (const rendered of posted)
      expect(rendered).not.toContain('panel.example.com')
  })

  it('does not put them back when that retry fails', async () => {
    let blocked: string | null = null
    const { service, settings, options } = await harness({ exposureBlocked: () => blocked })
    settings.updateProxy({
      enabled: true,
      routes: [
        { id: 'panel', host: 'panel.example.com', target: 'panel' },
        { id: 'retry', host: 'retry.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        { id: 'other', host: 'other.example.com', target: 'external', url: 'http://10.0.0.5:3001' },
      ],
    })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    stubPortPreflight()
    const posted: string[] = []
    vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(JSON.stringify(rendered)) })
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }
    await service.apply()
    expect(fs.readFileSync(options.configPath, 'utf8'), 'the file on disk has the panel').toContain('panel.example.com')

    blocked = 'no password is set'
    posted.length = 0
    vi.spyOn(service as unknown as { applyNow: () => Promise<void> }, 'applyNow').mockRejectedValue(new Error('the engine rejected it'))
    await expect(service.retryCertificate('retry')).rejects.toThrow('the engine rejected it')
    expect(posted).toHaveLength(2)
    expect(posted[1], 'the name retried is served again').toContain('retry.example.com')
    for (const rendered of posted)
      expect(rendered).not.toContain('panel.example.com')
  })

  it('refuses a start that became unsafe while it was being prepared', async () => {
    let blocked: string | null = null
    const { service, settings } = await harness({
      exposureBlocked: () => blocked,
      chooseAdmin: async () => {
        blocked = 'no password is set'
        return { kind: 'unix', path: '/nonexistent/admin.sock' }
      },
    })
    settings.updateProxy({ enabled: true, routes: [{ id: 'panel', host: 'panel.example.com', target: 'panel' }] })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    stubPortPreflight()
    const parts = service as unknown as { binary: { assertIntegrity: () => Promise<void> }, process: { live: () => Promise<boolean>, launch: () => void } }
    vi.spyOn(parts.binary, 'assertIntegrity').mockResolvedValue()
    vi.spyOn(parts.process, 'live').mockResolvedValue(false)
    const launch = vi.spyOn(parts.process, 'launch').mockImplementation(() => {})

    await expect(service.start()).rejects.toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED' })
    expect(launch).not.toHaveBeenCalled()
  })

  /** The rule as `index.ts` wires it, over a panel whose authentication can be switched. */
  async function guarded(overrides: Partial<ProxyServiceOptions> = {}) {
    const auth = { enabled: true }
    let store: GlobalSettingsStore | null = null
    const made = await harness({
      exposureBlocked: hosts => checkProxyExposure(store!.proxy, auth.enabled, true, false, [3999], hosts),
      ...overrides,
    })
    store = made.settings
    const { service, settings } = made
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    stubPortPreflight()
    const posted: string[] = []
    const post = vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(JSON.stringify(rendered)) })
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }
    const panel = { id: 'panel', host: 'panel.example.com', target: 'panel' as const }
    const retry = { id: 'retry', host: 'retry.example.com', target: 'external' as const, url: 'http://10.0.0.5:3000' }
    const other = { id: 'other', host: 'other.example.com', target: 'external' as const, url: 'http://10.0.0.5:3001' }
    vi.spyOn((service as unknown as { process: { isRunning: () => boolean } }).process, 'isRunning').mockReturnValue(true)
    const save = (...routes: Array<typeof panel | typeof retry>): void => {
      settings.updateProxy({ enabled: true, routes })
    }
    return { ...made, auth, posted, post, panel, retry, other, save }
  }

  it('refuses a revert to a revision that serves the panel, whatever the routes say now', async () => {
    const { service, auth, posted, panel, other, save } = await guarded()
    save(panel, other)
    await service.apply()
    save(other)
    await service.apply()
    auth.enabled = false
    posted.length = 0
    await expect(service.revert()).rejects.toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED' })
    expect(posted).toEqual([])
  })

  it('takes a reverted panel route off the engine once authentication goes away', async () => {
    const { service, auth, posted, panel, other, save } = await guarded()
    save(panel, other)
    await service.apply()
    save(other)
    await service.apply()
    await service.sync()
    await service.revert()
    expect(posted.at(-1)).toContain('panel.example.com')
    posted.length = 0
    await service.sync()
    expect(posted, 'a revert is left alone while the panel is guarded').toEqual([])

    auth.enabled = false
    await service.sync()
    expect(posted).toHaveLength(1)
    expect(posted[0]).not.toContain('panel.example.com')
    await service.sync()
    await service.sync()
    expect(posted, 'it settles').toHaveLength(1)
  })

  it('checks the revision and the routes again after the port check', async () => {
    const { service, auth, posted, panel, retry, other, save } = await guarded()
    save(panel, other)
    await service.apply()
    save(other)
    await service.apply()
    posted.length = 0
    const ports = vi.spyOn(ProxyService.prototype as unknown as { assertPortsFree: () => Promise<void> }, 'assertPortsFree')
      .mockImplementation(async () => { auth.enabled = false })
    await expect(service.revert()).rejects.toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED' })
    expect(posted).toEqual([])

    auth.enabled = true
    save(panel, retry, other)
    await service.apply()
    expect(ports).toHaveBeenCalled()
    expect(posted).toHaveLength(1)
    expect(posted[0]).toContain('retry.example.com')
    expect(posted[0]).not.toContain('panel.example.com')
  })

  it('does not restore a served panel route the table no longer has', async () => {
    const { service, auth, posted, panel, retry, other, save } = await guarded()
    save(panel, retry, other)
    await service.apply()
    save(retry, other)
    auth.enabled = false
    posted.length = 0
    vi.spyOn(service as unknown as { applyNow: () => Promise<void> }, 'applyNow').mockRejectedValue(new Error('the engine rejected it'))
    await expect(service.retryCertificate('retry')).rejects.toThrow('the engine rejected it')
    expect(posted).toHaveLength(2)
    expect(posted[1]).toContain('retry.example.com')
    expect(posted[1]).not.toContain('panel.example.com')
  })

  it('restores the served file, not the refused table, when that file is safe', async () => {
    const { service, auth, posted, post, panel, retry, other, save } = await guarded()
    auth.enabled = false
    save(panel, retry, other)
    await service.apply()
    save(panel, retry, other, { ...other, id: 'bad', host: 'bad.example.com' })
    posted.length = 0
    post.mockImplementation(async (rendered) => {
      const text = JSON.stringify(rendered)
      if (text.includes('bad.example.com') && text.includes('retry.example.com'))
        throw new Error('the engine rejected it')
      posted.push(text)
    })
    await expect(service.retryCertificate('retry')).rejects.toThrow('the engine rejected it')
    expect(posted, 'the staged one, then the one it served').toHaveLength(2)
    expect(posted[1]).toContain('retry.example.com')
    expect(posted[1]).not.toContain('bad.example.com')
  })

  it('applies again after a fallback that differs from the file, even when the file already matches', async () => {
    const { service, options, auth, posted, panel, retry, other, save } = await guarded()
    save(panel, retry, other)
    await service.apply()
    auth.enabled = false
    const apply = vi.spyOn(service as unknown as { applyNow: () => Promise<void> }, 'applyNow').mockRejectedValue(new Error('port 443 is in use'))
    await expect(service.retryCertificate('retry')).rejects.toThrow('port 443 is in use')
    apply.mockRestore()

    auth.enabled = true
    posted.length = 0
    await service.sync()
    expect(posted).toHaveLength(1)
    expect(posted[0]).toContain('panel.example.com')
    await service.apply()
    expect(posted, 'and only once').toHaveLength(1)
    expect(fs.existsSync(options.previousConfigPath), 'the same revision again is nothing to revert to').toBe(false)
  })

  /** A post the engine took longer than the timeout to answer, and loaded all the same. */
  const timedOut = () => new DetailedError('the engine did not accept the configuration: timed out', { statusCode: 502, code: 'ENGINE_UNREACHABLE' })

  it('counts a configuration whose post timed out as served, and takes it back', async () => {
    const { service, auth, posted, post, panel, other, save } = await guarded()
    save(other)
    await service.apply()
    save(panel, other)
    post.mockRejectedValueOnce(timedOut())
    await expect(service.apply()).rejects.toThrow('timed out')
    save(other)
    expect(service.servedPanelHosts(), 'authentication may not be switched off yet').toEqual(['panel.example.com'])

    auth.enabled = false
    posted.length = 0
    await service.sync()
    expect(posted, 'though the file already matches the table').toHaveLength(1)
    expect(posted[0]).not.toContain('panel.example.com')
    expect(service.servedPanelHosts()).toEqual([])
  })

  it('forgets a configuration the engine refused', async () => {
    const { service, post, panel, other, save } = await guarded()
    save(other)
    await service.apply()
    save(panel, other)
    post.mockRejectedValueOnce(new DetailedError('bad module', { statusCode: 400, code: 'PROXY_CONFIG_REJECTED' }))
    await expect(service.apply()).rejects.toThrow('bad module')
    expect(service.servedPanelHosts()).toEqual([])
  })

  it('withholds a server entry that sits on the port of the panel, and only that route', async () => {
    const { service, auth, posted, other, settings } = await guarded({ resolveServer: () => ({ url: '127.0.0.1:3999', message: null }) })
    auth.enabled = false
    settings.updateProxy({ enabled: true, routes: [{ id: 'entry', host: 'entry.example.com', target: 'server', workspace: 'default', server: 'web' }, other] })
    await service.apply()
    expect(posted).toHaveLength(1)
    expect(posted[0]).toContain('other.example.com')
    expect(posted[0]).not.toContain('entry.example.com')
    expect((service as unknown as { lastError: string | null }).lastError).toContain('entry.example.com')
  })

  it('does not post the panel route when it is removed, and authentication with it, during the port check', async () => {
    const { service, auth, posted, panel, other, save } = await guarded()
    save(panel, other)
    vi.spyOn(ProxyService.prototype as unknown as { assertPortsFree: () => Promise<void> }, 'assertPortsFree')
      .mockImplementation(async () => {
        save(other)
        auth.enabled = false
      })
    await service.apply().catch(() => undefined)
    await service.apply()
    expect(posted.length).toBeGreaterThan(0)
    for (const rendered of posted)
      expect(rendered).not.toContain('panel.example.com')
  })

  /** Runs one sync pass with its backoff over. */
  async function pass(service: ProxyService): Promise<void> {
    ;(service as unknown as { nextSyncAttemptAt: number }).nextSyncAttemptAt = 0
    await service.sync()
  }

  it('never gives up on taking an unguarded panel off, but does on anything else', async () => {
    const { service, auth, posted, panel, retry, other, save } = await guarded()
    save(panel, other)
    await service.apply()
    const ports = vi.spyOn(ProxyService.prototype as unknown as { assertPortsFree: () => Promise<void> }, 'assertPortsFree')
      .mockClear()
      .mockRejectedValue(new Error('port 443 is in use'))
    auth.enabled = false
    for (let i = 0; i < 12; i++) await pass(service)
    expect(ports).toHaveBeenCalledTimes(12)
    ports.mockResolvedValue(undefined)
    await pass(service)
    expect(posted.at(-1)).not.toContain('panel.example.com')

    ports.mockClear().mockRejectedValue(new Error('port 443 is in use'))
    save(retry, other)
    ;(service as unknown as { syncFailures: number }).syncFailures = 0
    for (let i = 0; i < 12; i++) await pass(service)
    expect(ports).toHaveBeenCalledTimes(8)
  })

  it('keeps trying to stop an engine that outlived the proxy being switched off', async () => {
    const { service, settings, auth, panel, save } = await guarded()
    save(panel)
    await service.apply()
    settings.updateProxy({ enabled: false })
    expect(checkProxyExposure(settings.proxy, false, true, false, [3999], service.servedPanelHosts())).toContain('panel.example.com')

    auth.enabled = false
    const stop = vi.spyOn(service as unknown as { stopNow: () => Promise<void> }, 'stopNow').mockRejectedValue(new Error('cannot verify the nanny'))
    await service.sync()
    await service.sync()
    expect(stop, 'with a backoff').toHaveBeenCalledTimes(1)
    await pass(service)
    expect(stop).toHaveBeenCalledTimes(2)
  })

  it('waits between stops of an engine that survives them', async () => {
    const { service, settings, panel, save } = await guarded()
    save(panel)
    settings.updateProxy({ enabled: false })
    const stop = vi.spyOn(service as unknown as { stopNow: () => Promise<void> }, 'stopNow').mockResolvedValue()
    await service.sync()
    await service.sync()
    expect(stop).toHaveBeenCalledTimes(1)
  })

  it('posts once after a panel restart, since the last panel may have left another configuration running', async () => {
    const { service, options, posted, other, save } = await guarded()
    save(other)
    await service.apply()
    const next = new ProxyService(options)
    vi.spyOn(next, 'installed').mockReturnValue(true)
    vi.spyOn(next, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof next.status>)
    vi.spyOn(next as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(JSON.stringify(rendered)) })
    ;(next as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }
    posted.length = 0
    await next.sync()
    await next.sync()
    await next.apply()
    expect(posted).toHaveLength(1)
  })

  it('corrects an engine that lost its nanny, though it does not read as running', async () => {
    const { service, auth, posted, panel, other, save } = await guarded()
    save(panel, other)
    await service.apply()
    vi.spyOn(service, 'status').mockReturnValue({ state: 'error' } as ReturnType<typeof service.status>)
    posted.length = 0
    await service.sync()
    expect(posted, 'nothing to correct yet').toEqual([])
    auth.enabled = false
    await service.sync()
    expect(posted).toHaveLength(1)
    expect(posted[0]).not.toContain('panel.example.com')
  })

  it('can still reach an engine whose nanny dies after this panel started both', async () => {
    const { service, auth, posted, panel, other, save, options } = await guarded({ waitReady: async () => true })
    save(panel, other)
    const parts = service as unknown as { admin: unknown, binary: { assertIntegrity: () => Promise<void> }, process: { live: () => Promise<boolean>, launch: (run: unknown, onGone: () => void) => void } }
    vi.spyOn(parts.binary, 'assertIntegrity').mockResolvedValue()
    vi.spyOn(parts.process, 'live').mockResolvedValue(false)
    let nannyGone = (): void => {}
    vi.spyOn(parts.process, 'launch').mockImplementation((_run, onGone) => { nannyGone = onGone })
    await service.start()
    nannyGone()
    expect(fs.existsSync(options.adminPath)).toBe(true)
    auth.enabled = false
    await service.sync()
    expect(posted.at(-1)).not.toContain('panel.example.com')
  })

  it('says so, and keeps trying, when an apply could not reach the engine at all', async () => {
    const { service, auth, posted, panel, other, save } = await guarded()
    save(panel, other)
    await service.apply()
    ;(service as unknown as { admin: unknown }).admin = null
    posted.length = 0
    auth.enabled = false
    await service.sync()
    expect(posted).toEqual([])
    expect((service as unknown as { lastError: string | null }).lastError).toContain('still serves the control panel')
    expect((service as unknown as { syncFailures: number }).syncFailures).toBe(1)
  })

  it('does not wait out an older backoff once the panel is unguarded', async () => {
    const { service, auth, posted, panel, other, save } = await guarded()
    save(panel, other)
    await service.apply()
    await service.sync()
    posted.length = 0
    ;(service as unknown as { nextSyncAttemptAt: number }).nextSyncAttemptAt = Date.now() + 300_000
    auth.enabled = false
    await service.sync()
    expect(posted).toHaveLength(1)
  })

  it('remembers what a failed start left running when its stop fails too', async () => {
    const { service, panel, save } = await guarded({ waitReady: async () => false })
    save(panel)
    const parts = service as unknown as { binary: { assertIntegrity: () => Promise<void> }, process: { live: () => Promise<boolean>, launch: () => void }, stopNow: () => Promise<void> }
    vi.spyOn(parts.binary, 'assertIntegrity').mockResolvedValue()
    vi.spyOn(parts.process, 'live').mockResolvedValue(false)
    vi.spyOn(parts.process, 'launch').mockImplementation(() => {})
    const stop = vi.spyOn(parts, 'stopNow').mockRejectedValue(new Error('cannot verify the nanny'))
    await expect(service.start()).rejects.toMatchObject({ code: 'ENGINE_NOT_READY' })
    expect(stop).toHaveBeenCalled()
    expect(service.servedPanelHosts()).toEqual(['panel.example.com'])
  })

  it('serves a name again after a retry whose first post timed out', async () => {
    const { service, posted, post, retry, other, save } = await guarded()
    save(retry, other)
    await service.apply()
    await service.sync()
    posted.length = 0
    post.mockRejectedValueOnce(timedOut())
    await expect(service.retryCertificate('retry')).rejects.toThrow('timed out')
    expect(posted).toHaveLength(1)
    expect(posted[0]).toContain('retry.example.com')
  })

  /** Asserted on the rendered configuration, because that is what the engine loads. */
  it('withholds a route whose upstream is a name resolving to the panel', async () => {
    setUpstreamResolver(async host => (host === '127.0.0.1.nip.io' ? ['127.0.0.1'] : null))
    try {
      const { service, settings } = await harness({ exposureBlocked: () => 'no password is set' })
      settings.updateProxy({
        enabled: true,
        routes: [
          { id: 'named', host: 'named.example.com', target: 'external', url: 'http://127.0.0.1.nip.io:3999' },
          { id: 'other', host: 'other.example.com', target: 'external', url: 'http://10.0.0.5:3000' },
        ],
      })
      vi.spyOn(service, 'installed').mockReturnValue(true)
      vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
      stubPortPreflight()
      const posted: unknown[] = []
      vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
        .mockImplementation(async (rendered) => { posted.push(rendered) })
      ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }

      await service.apply()
      const rendered = JSON.stringify(posted[0])
      expect(rendered).toContain('other.example.com')
      expect(rendered, 'a name that resolves to the panel is the panel').not.toContain('named.example.com')
    }
    finally {
      setUpstreamResolver()
    }
  })
})

describe('retrying a certificate on the only route', () => {
  it('refuses instead of loading a configuration with no listeners', async () => {
    const { service } = await harness()
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    vi.spyOn(service, 'config', 'get').mockReturnValue(config({
      enabled: true,
      routes: [{ id: 'only', host: 'a.example.com', tls: 'auto', target: 'external', url: 'http://127.0.0.1:4000', enabled: true }],
    }))
    const load = vi.spyOn(service as unknown as { postConfiguration: () => Promise<void> }, 'postConfiguration')

    await expect(service.retryCertificate('only')).rejects.toMatchObject({ code: 'PROXY_CERT_RETRY_LAST_ROUTE' })
    expect(load, 'nothing may be posted before the refusal').not.toHaveBeenCalled()
  })

  it('refuses when the remaining route serves nothing, even with two configured', async () => {
    const { service } = await harness()
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    vi.spyOn(service, 'config', 'get').mockReturnValue(config({
      enabled: true,
      routes: [
        { id: 'retry', host: 'a.example.com', tls: 'auto', target: 'external', url: 'http://127.0.0.1:4000', enabled: true },
        { id: 'off', host: 'b.example.com', tls: 'auto', target: 'external', url: 'http://127.0.0.1:4001', enabled: false },
      ],
    }))
    const load = vi.spyOn(service as unknown as { postConfiguration: () => Promise<void> }, 'postConfiguration')

    await expect(service.retryCertificate('retry')).rejects.toMatchObject({ code: 'PROXY_CERT_RETRY_LAST_ROUTE' })
    expect(load, 'nothing may be posted before the refusal').not.toHaveBeenCalled()
  })
})

describe('retrying a certificate when the re-apply fails', () => {
  it('puts back the configuration the engine served, instead of leaving the name out', async () => {
    const { service, options } = await harness()
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'status').mockReturnValue({ state: 'running' } as ReturnType<typeof service.status>)
    vi.spyOn(service, 'config', 'get').mockReturnValue(config({
      enabled: true,
      routes: [
        { id: 'retry', host: 'a.example.com', tls: 'auto', target: 'external', url: 'http://127.0.0.1:4000' },
        { id: 'other', host: 'b.example.com', tls: 'auto', target: 'external', url: 'http://127.0.0.1:4001' },
      ],
    }))
    fs.mkdirSync(path.dirname(options.configPath), { recursive: true })
    fs.writeFileSync(options.configPath, '{"served":true}\n')
    const loads: unknown[] = []
    vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { loads.push(rendered) })
    // The retry holds the engine queue, so it re-applies through the unqueued body.
    vi.spyOn(service as unknown as { applyNow: () => Promise<void> }, 'applyNow').mockRejectedValue(new Error('port 443 is already in use'))

    await expect(service.retryCertificate('retry')).rejects.toThrow('port 443 is already in use')
    expect(loads).toHaveLength(2)
    expect(JSON.stringify(loads[0])).not.toContain('a.example.com')
    expect(loads[1], 'the staged config without the route was left in the engine').toEqual({ served: true })
  })
})

describe('reverting follows the engine', () => {
  async function withPrevious(overrides: Partial<ProxyServiceOptions> = {}) {
    const made = await harness(overrides)
    const { service, options } = made
    vi.spyOn(service, 'installed').mockReturnValue(true)
    const previous = { admin: { listen: '127.0.0.1:45001', enforce_origin: true, origins: ['http://127.0.0.1:45001'] }, apps: { http: { servers: { http: { listen: [':18080'] } } } } }
    fs.mkdirSync(path.dirname(options.previousConfigPath), { recursive: true })
    fs.writeFileSync(options.previousConfigPath, JSON.stringify(previous))
    ;(service as unknown as { admin: unknown }).admin = { kind: 'tcp', host: '127.0.0.1', port: 47777, origin: 'http://127.0.0.1:47777' }
    const posted: any[] = []
    vi.spyOn(service as unknown as { postConfiguration: (rendered: unknown) => Promise<void> }, 'postConfiguration')
      .mockImplementation(async (rendered) => { posted.push(rendered) })
    return { ...made, posted }
  }

  it('loads the revision with the admin endpoint the engine is on now', async () => {
    const { service, posted } = await withPrevious()
    stubPortPreflight()
    await service.revert()
    expect(posted[0].admin).toEqual({ config: { persist: false }, listen: '127.0.0.1:47777', enforce_origin: true, origins: ['http://127.0.0.1:47777'] })
  })

  it('passes the exposure rule and the port preflight first, as an apply does', async () => {
    const blocked = await withPrevious({ exposureBlocked: () => 'no password is set' })
    await expect(blocked.service.revert()).rejects.toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED' })
    expect(blocked.posted).toEqual([])

    const ported = await withPrevious()
    const preflight = vi.spyOn(ProxyService.prototype as unknown as { assertPortsFree: (...ports: number[]) => Promise<void> }, 'assertPortsFree')
      .mockRejectedValue(Object.assign(new Error('port 18080 is already in use'), { code: 'PROXY_PORT_IN_USE' }))
    await expect(ported.service.revert()).rejects.toMatchObject({ code: 'PROXY_PORT_IN_USE' })
    expect(preflight).toHaveBeenCalledWith(18080)
    expect(ported.posted).toEqual([])
  })

  it('refuses a revision from before a route asked for a sign-in, and forgets nothing for a server that slept', async () => {
    let asleep = false
    const wiki = { id: 'wiki', host: 'wiki.lan', tls: 'off', target: 'server', workspace: 'default', server: 'wiki', enabled: true } as const
    let current = config({ enabled: true, httpPort: 18080, httpsPort: 18443, routes: [wiki] })
    const { service, options } = await harness({ resolveServer: () => asleep ? { url: null, message: 'asleep', onDemand: { asleep } } : { url: '127.0.0.1:4100', message: null, onDemand: { asleep } } })
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'config', 'get').mockImplementation(() => current)
    vi.spyOn(service as unknown as { postConfiguration: () => Promise<void> }, 'postConfiguration').mockResolvedValue(undefined)
    stubPortPreflight()
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }
    fs.mkdirSync(path.dirname(options.configPath), { recursive: true })
    await service.apply()
    const open = fs.readFileSync(options.configPath, 'utf8')
    current = config({ enabled: true, httpPort: 18080, httpsPort: 18443, routes: [{ ...wiki, access: { signIn: true } }] })
    await service.apply()
    asleep = true
    await service.apply({ isSync: true })
    expect(fs.readFileSync(options.configPath, 'utf8')).toContain('/_gate/wake')
    expect(fs.readFileSync(options.previousConfigPath, 'utf8')).toBe(open)
    await expect(service.revert()).rejects.toThrow(/does not guard wiki\.lan/)
  })

  it('records the ports of the revision it reverted to', async () => {
    const { service, options } = await harness()
    vi.spyOn(service, 'installed').mockReturnValue(true)
    vi.spyOn(service, 'config', 'get').mockReturnValue(config({
      enabled: true,
      httpPort: 18080,
      httpsPort: 18443,
      routes: [{ id: 'plain', host: 'a.example.com', tls: 'off', target: 'external', url: 'http://127.0.0.1:3000', enabled: true }],
    }))
    fs.mkdirSync(options.stateDir, { recursive: true })
    const previous = {
      apps: { http: { servers: { http: { listen: [':18080'] } } } },
    }
    fs.mkdirSync(path.dirname(options.previousConfigPath), { recursive: true })
    fs.writeFileSync(options.previousConfigPath, JSON.stringify(previous))
    fs.writeFileSync(options.configPath, JSON.stringify(previous))
    fs.writeFileSync(path.join(options.stateDir, 'applied.json'), JSON.stringify({ httpPort: 18080, httpsPort: 18443, at: Date.now() }))
    vi.spyOn(service as unknown as { postConfiguration: () => Promise<void> }, 'postConfiguration').mockResolvedValue(undefined)
    stubPortPreflight()
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: '/nonexistent/admin.sock' }

    await service.revert()

    const record = JSON.parse(fs.readFileSync(path.join(options.stateDir, 'applied.json'), 'utf8')) as { httpPort: number | null, httpsPort: number | null }
    expect(record.httpPort).toBe(18080)
    expect(record.httpsPort, 'the reverted-to document binds no HTTPS listener').toBeNull()
  })
})

describe('the applied record and the ports it claims', () => {
  function plainOnly() {
    return config({
      enabled: true,
      httpPort: 18080,
      httpsPort: 18443,
      routes: [{ id: 'plain', host: 'a.example.com', tls: 'off', target: 'external', url: 'http://127.0.0.1:3000', enabled: true }],
    })
  }

  /** Drives the real start(): a test calling recordApplied() itself passes whether or not start() calls it. */
  spawnsStubEngine('records through start() the ports the document binds, not the configured pair', async () => {
    const { service, settings, options } = await harness()
    writeStubEngine(service.enginePath, ['http.handlers.reverse_proxy'])
    stubPortPreflight()
    settings.updateProxy({
      enabled: true,
      httpPort: 18080,
      httpsPort: 18443,
      routes: [{ id: 'plain', host: 'a.example.com', tls: 'off', target: 'external', url: 'http://127.0.0.1:3000' }],
    })
    // `start()` polls readiness and posts to the admin endpoint; both would need a real engine.
    options.waitReady = async () => true
    const admin = http.createServer((request, response) => {
      request.resume()
      response.writeHead(200, { 'content-type': 'application/json' })
      response.end('{}')
    })
    await new Promise<void>(resolve => admin.listen(0, '127.0.0.1', resolve))
    options.chooseAdmin = async () => ({ kind: 'tcp', host: '127.0.0.1', port: (admin.address() as AddressInfo).port, origin: 'http://127.0.0.1' })

    try {
      await service.start()
    }
    finally {
      service.dispose()
      await new Promise<void>(resolve => admin.close(() => resolve()))
    }

    const record = JSON.parse(fs.readFileSync(path.join(options.stateDir, 'applied.json'), 'utf8')) as { httpPort: number | null, httpsPort: number | null }
    expect(record.httpPort, 'the HTTP port is bound').toBe(18080)
    expect(record.httpsPort, 'a tls:off-only table binds no HTTPS listener').toBeNull()
  })

  it('advertises no URL for a port the record says is unbound', async () => {
    const { service, options } = await harness()
    vi.spyOn(service, 'config', 'get').mockReturnValue(plainOnly())
    fs.mkdirSync(options.stateDir, { recursive: true })
    fs.writeFileSync(path.join(options.stateDir, 'applied.json'), JSON.stringify({ httpPort: 18080, httpsPort: null, at: Date.now() }))

    const urls = service.status().urls
    expect(urls).toContain('http://127.0.0.1:18080')
    expect(urls, 'nothing listens on the HTTPS port, so a link there refuses').not.toContain('https://127.0.0.1:18443')
  })

  it('still falls back to the configured ports when there is no record at all', async () => {
    const { service, options } = await harness()
    vi.spyOn(service, 'config', 'get').mockReturnValue(plainOnly())
    fs.rmSync(path.join(options.stateDir, 'applied.json'), { force: true })

    expect(service.status().urls).toContain('http://127.0.0.1:18080')
    expect(service.status().urls).toContain('https://127.0.0.1:18443')
  })
})
