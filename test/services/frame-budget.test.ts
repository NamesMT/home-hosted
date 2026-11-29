import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GlobalSettingsStore } from '#src/config/settings'
import { nannyStatePath, writeNannyState } from '#src/providers/nanny'
import { ProxyService } from '#src/services/proxy'

/** Scans call sites rather than timing: a page-cached per-frame read costs microseconds and no timer sees it. */
const root = path.resolve(import.meta.dirname, '..', '..')

function source(relative: string): string {
  return fs.readFileSync(path.join(root, relative), 'utf8').replaceAll('\r\n', '\n')
}

function bodyOf(text: string, name: string): string {
  const asFunction = text.indexOf(`function ${name}(`)
  const asMethod = text.search(new RegExp(`^  (?:private |public |protected |async )*${name}\\(`, 'm'))
  const at = asFunction === -1 ? asMethod : asFunction
  expect(at, `${name} not found — the scan is stale`).toBeGreaterThan(-1)

  const rest = text.slice(at)
  const open = rest.indexOf('{')
  let depth = 0
  for (let index = open; index < rest.length; index += 1) {
    if (rest[index] === '{') {
      depth += 1
    }
    else if (rest[index] === '}') {
      depth -= 1
      if (depth === 0)
        return rest.slice(open, index + 1)
    }
  }
  return rest.slice(open)
}

const DISK_READ = /\b(readFileSync|readdirSync|statSync|existsSync|readFile|readdir|stat)\s*\(/

/** Synchronous forms only: execFile and spawn are async and are how the panel legitimately starts things. */
const SPAWN_SYNC = /\b(execFileSync|execSync|spawnSync)\s*\(/

describe('the state frame does no filesystem work', () => {
  it('getState, publishState and stateSignature neither read the disk nor spawn', () => {
    const text = source('src/services/panel.ts')
    for (const name of ['getState', 'publishState', 'stateSignature']) {
      const body = bodyOf(text, name)
      expect(body, `${name} must not read the disk`).not.toMatch(DISK_READ)
      expect(body, `${name} must not spawn a process synchronously — it blocks the whole frame`).not.toMatch(SPAWN_SYNC)
    }
  })

  it('the TLS and UI statuses the frame reads are cached', () => {
    const tls = source('src/services/tls.ts')
    const status = bodyOf(tls, 'status')
    expect(status, 'tls.status() must reuse a recent answer').toMatch(/statusCache|cache/)

    const ui = source('src/services/ui.ts')
    const uiStatus = bodyOf(ui, 'status')
    expect(uiStatus, 'ui.status() must reuse a recent answer').toMatch(/statusCache|cache/)
  })

  it('the scan sees real bodies, and the disk read it forbids does occur elsewhere', () => {
    const view = bodyOf(source('src/services/backups.ts'), 'view')
    expect(view.length, 'view() resolved to nothing — the scan is stale').toBeGreaterThan(50)
    expect(view, 'the per-frame view must stay policy-only').not.toMatch(DISK_READ)

    expect(source('src/services/backups.ts'), 'the read this test forbids must exist somewhere').toMatch(DISK_READ)
  })
})

describe('the proxy\'s part of the frame', () => {
  const dirs: string[] = []
  afterEach(() => {
    vi.restoreAllMocks()
    for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
  })

  /** A running engine with an uploaded pair, a manual route, an automatic one and a log: every read `view()` used to make per frame. */
  function runningProxy(): ProxyService {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-frame-proxy-'))
    dirs.push(dir)
    const settingsFile = path.join(dir, 'settings.json')
    fs.writeFileSync(settingsFile, '{"control":{}}\n')
    const settings = new GlobalSettingsStore(settingsFile)
    settings.load()
    settings.updateProxy({
      enabled: true,
      certificates: [{ id: 'mine', label: 'Mine' }],
      routes: [
        { id: 'pinned', host: 'pinned.example.com', target: 'external', url: 'http://10.0.0.5:3000', tls: 'manual' },
        { id: 'auto', host: 'auto.example.com', target: 'external', url: 'http://10.0.0.5:3001' },
      ],
    })
    const stateDir = path.join(dir, 'state')
    const logDir = path.join(dir, 'logs')
    const service = new ProxyService({
      settings,
      binDir: path.join(dir, 'bin'),
      engineDir: path.join(dir, 'engine'),
      configPath: path.join(dir, 'engine', 'current.json'),
      previousConfigPath: path.join(dir, 'engine', 'previous.json'),
      stateDir,
      adminPath: path.join(stateDir, 'admin.json'),
      challengeAuthPath: path.join(stateDir, 'challenge.json'),
      logDir,
      tlsDir: path.join(dir, 'tls'),
      control: () => ({ host: 'local', port: 3999, bindHost: '127.0.0.1', url: 'http://127.0.0.1:3999', protocol: 'http' }),
      resolveServer: () => null,
      exposureBlocked: () => null,
      onStateChange: () => undefined,
    })
    fs.mkdirSync(path.dirname(service.enginePath), { recursive: true })
    fs.writeFileSync(service.enginePath, '')
    fs.writeFileSync(path.join(dir, 'bin', 'engine.json'), '{}')
    fs.mkdirSync(stateDir, { recursive: true })
    fs.writeFileSync(path.join(stateDir, 'applied.json'), JSON.stringify({ httpPort: 80, httpsPort: 443, at: Date.now() }))
    writeNannyState(nannyStatePath(stateDir, 'proxy'), {
      serverId: 'proxy',
      nannyPid: process.pid,
      childPid: process.pid,
      startedAt: Date.now(),
      logFile: path.join(logDir, 'proxy.log'),
      heartbeatAt: Date.now(),
    })
    fs.mkdirSync(logDir, { recursive: true })
    fs.writeFileSync(path.join(logDir, 'proxy.log'), '')
    ;(service as unknown as { admin: unknown }).admin = { kind: 'unix', path: path.join(stateDir, 'admin.sock') }
    return service
  }

  it('view() and status() read nothing from disk once warm', () => {
    const service = runningProxy()
    service.view()

    const reads = (['readFileSync', 'statSync', 'existsSync', 'readdirSync', 'openSync'] as const)
      .map(name => [name, vi.spyOn(fs, name)] as const)
    for (let frame = 0; frame < 5; frame++) {
      service.view()
      service.status()
    }
    for (const [name, spy] of reads)
      expect(spy.mock.calls.map(call => String(call[0])), `fs.${name} on the frame path`).toEqual([])
  })
})
