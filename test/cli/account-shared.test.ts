import type { AddressInfo } from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { SecretsStore } from '#src/config/secrets'
import { SharedAccount } from '#src/config/shared-account'
import { smokeHome, smokeRunner } from '../support/cli-smoke'
import { testPort } from '../support/ports'
import { runCli } from '../support/run-cli'

const dirs: string[] = []
afterAll(() => {
  for (const dir of dirs)
    fs.rmSync(dir, { recursive: true, force: true })
})

const SECRET = /hh_[\w-]{20,}/

interface Report { id: string, state: string, changed: boolean, file: string, scopes?: string[], workspaces?: string[], url?: string }

/** A home whose owner can already sign in, as after a first `up`. */
function home(owner = true): { dir: string, file: string, store: SecretsStore, shared: SharedAccount } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-shared-'))
  dirs.push(dir)
  const store = new SecretsStore(path.join(dir, '.hh', '.control-secrets.json'), undefined, 'global')
  if (owner)
    store.createAccount({ id: 'default', scopes: ['admin'] })
  const file = path.join(dir, '.hh', '.shared-credential')
  return { dir, file, store, shared: new SharedAccount(store, file) }
}

describe('the shared account', () => {
  it('signs in with what it stored, privately, and rotates to a secret the old one is not', () => {
    const { file, store, shared } = home()
    expect(shared.state()).toBe('none')
    shared.create({ scopes: ['read'] })
    const first = shared.credential()!
    expect(first).toMatch(/^agents:hh_/)
    expect(store.verifyAccountSecret('agents', first.slice('agents:'.length))).toBe(true)
    if (process.platform !== 'win32')
      expect(fs.statSync(file).mode & 0o777).toBe(0o600)

    shared.rotate()
    expect(shared.credential()).not.toBe(first)
    expect(store.verifyAccountSecret('agents', first.slice('agents:'.length))).toBe(false)
    expect(store.account('agents')!.algo, 'a generated secret stays on the fast hash').toBe('sha256')
    expect(store.account('agents')!.scopes, 'rotation never widens').toEqual(['read'])
  })

  it('tells a missing, a stale and a disabled credential apart, and hands out none of them', () => {
    const { store, shared } = home()
    store.createAccount({ id: 'agents', scopes: ['read'] })
    expect(shared.state()).toBe('unheld')
    shared.rotate()
    expect(shared.state()).toBe('ready')
    store.setAccountSecret('agents', 'changed elsewhere')
    expect(shared.state()).toBe('stale')
    expect(shared.credential()).toBeNull()
    shared.rotate()
    store.updateAccount('agents', { enabled: false })
    expect(shared.state()).toBe('disabled')
    expect(shared.credential()).toBeNull()
    expect(() => shared.rotate(), 'switched off by a person').toThrow(/disabled/)
  })

  it('keeps the working secret when a new one cannot be stored', () => {
    const { file, shared } = home()
    shared.create({ scopes: ['read'] })
    const before = shared.credential()
    fs.mkdirSync(path.join(`${file}.next`, 'in-the-way'), { recursive: true })
    expect(() => shared.rotate()).toThrow()
    expect(shared.credential()).toBe(before)
  })

  it('finishes a rotation that was cut off after the panel had the new hash', () => {
    const { file, store, shared } = home()
    shared.create({ scopes: ['read'] })
    fs.writeFileSync(`${file}.next`, 'agents:the-new-secret\n', { mode: 0o600 })
    store.setAccountSecret('agents', 'the-new-secret', { generated: true })
    expect(shared.state()).toBe('ready')
    expect(fs.readFileSync(file, 'utf8')).toBe('agents:the-new-secret\n')
    expect(fs.existsSync(`${file}.next`)).toBe(false)
  })

  it('does not take over an account that may be a person\'s own', () => {
    const { store, shared } = home()
    store.createAccount({ id: 'agents', scopes: ['admin'], secret: 'their own secret' })
    expect(() => shared.rotate()).toThrow(/admin scope/)
    store.updateAccount('agents', { scopes: ['read'] })
    store.updateAccount('default', { enabled: false })
    store.createAccount({ id: 'dsh-home-hosted', scopes: ['admin'] })
    expect(() => shared.rotate(), 'an old program account is no person').toThrow(/only account/)
    expect(store.verifyAccountSecret('agents', 'their own secret')).toBe(true)
  })

  it.skipIf(process.platform === 'win32')('does not use a credential others can read, or a link to one', () => {
    const { dir, file, shared } = home()
    shared.create({ scopes: ['read'] })
    fs.chmodSync(file, 0o644)
    expect(shared.state()).toBe('unheld')
    fs.chmodSync(file, 0o600)
    fs.renameSync(file, path.join(dir, 'elsewhere'))
    fs.symlinkSync(path.join(dir, 'elsewhere'), file)
    expect(shared.state()).toBe('unheld')
  })

  it('leaves no account behind when its credential cannot be written', () => {
    const { file, store, shared } = home()
    fs.mkdirSync(path.join(file, 'in-the-way'), { recursive: true })
    expect(() => shared.create({ scopes: ['read'] })).toThrow()
    expect(store.account('agents')).toBeNull()
  })

  it('refuses while another command is changing it', () => {
    const { dir, shared, store } = home()
    fs.writeFileSync(path.join(dir, '.hh', 'shared-account.lock'), JSON.stringify({ pid: process.pid, startedAt: Date.now(), action: 'test' }))
    expect(() => shared.create({ scopes: ['read'] })).toThrow(/another command/)
    expect(store.account('agents')).toBeNull()
  })

  it('never takes the place of the first-run account', () => {
    const { shared } = home(false)
    expect(() => shared.create({ scopes: ['read'] })).toThrow(/start the panel once/)
    expect(shared.state()).toBe('none')
  })
})

describe('account shared', () => {
  const { dir, file, store } = home()
  const run = (...args: string[]) => runCli(['account', 'shared', ...args], { home: dir })

  it('creates nothing unless a person agreed', () => {
    const report = run('--json')
    expect(report.status, report.stderr).toBe(0)
    expect(JSON.parse(report.stdout)).toMatchObject({ id: 'agents', state: 'none', changed: false })
    const refused = run('--create')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('read, logs, lifecycle, config, proxy; every workspace')
    expect(refused.stderr).toContain('run any command as you and publish services')
    const narrower = run('--create', '--scope', 'read,logs,lifecycle')
    expect(narrower.stderr).toContain('read, logs, lifecycle; every workspace')
    expect(narrower.stderr).not.toContain('Those agents and tools')
    const limited = run('--create', '-w', 'default')
    expect(limited.stderr, 'proxy would ignore the limit').toContain('read, logs, lifecycle, config; default')
    expect(limited.stderr).not.toContain('publish services')
    expect(refused.stderr).toContain('--yes')
    expect(store.account('agents')).toBeNull()
    expect(fs.existsSync(file)).toBe(false)
  })

  it('creates it once without admin, printing no secret, and never widens it on a repeat', () => {
    const created = run('--create', '--yes', '--json')
    expect(created.status, created.stderr).toBe(0)
    expect(created.output).not.toMatch(SECRET)
    const report = JSON.parse(created.stdout) as Report
    expect(report).toMatchObject({ state: 'ready', changed: true, file, scopes: ['read', 'logs', 'lifecycle', 'config', 'proxy'] })
    expect(report.url, 'no panel is answering').toBeUndefined()

    const before = fs.readFileSync(file, 'utf8')
    const again = run('--create', '--yes', '--json')
    expect(JSON.parse(again.stdout)).toMatchObject({ state: 'ready', changed: false })
    expect(fs.readFileSync(file, 'utf8')).toBe(before)

    expect(run('--rotate').stderr).toMatch(/Those agents and tools can then run any command as you .*\. Anything holding a copy of the old one/)

    const widened = run('--create', '--yes', '--scope', 'admin')
    expect(widened.status).toBe(1)
    expect(widened.stderr).toContain('account edit agents')
    expect(store.account('agents')!.scopes).toEqual(['read', 'logs', 'lifecycle', 'config', 'proxy'])
  })

  it('hands out no credential while no panel answers for it', () => {
    const result = run('--header', 'http://127.0.0.1:3999')
    expect(result.status).toBe(1)
    expect(result.output).not.toMatch(SECRET)
    expect(result.stderr).toContain('no panel here answers')
  })

  it.each([[['--create', '--rotate']], [['--header', '--json']], [['--yes']], [['--scope', 'read']], [['--create', '--yes', '-w', '']], [['--create', '--yes', '-w', ',']]])('refuses %j', (args) => {
    expect(run(...args).status).toBe(1)
  })

  it('is not what a locked-out owner is given back, and goes when it is revoked', () => {
    store.updateAccount('agents', { scopes: ['admin'] })
    store.updateAccount('default', { enabled: false })
    expect(runCli(['account', 'edit', 'default', '--disable'], { home: dir }).status, 'agents is no way in for a person').toBe(1)
    expect(runCli(['account', 'revoke', 'default'], { home: dir }).status).toBe(1)
    expect(JSON.parse(runCli(['account', 'reset', '--json'], { home: dir }).stdout)).toMatchObject({ id: 'default' })
    expect(runCli(['account', 'revoke', 'agents'], { home: dir }).status).toBe(0)
    expect(fs.existsSync(file)).toBe(false)
  })
})

describe('account shared against a running panel', () => {
  const live = smokeHome('hh-shared-live-')
  const cli = smokeRunner(live)
  beforeAll(async () => {
    const started = cli(['up', '--home', live, '--port', String(await testPort()), '--no-autostart'])
    expect(started.status, started.stderr).toBe(0)
  })
  afterAll(() => {
    cli(['down', '--home', live])
  })

  it('gives a header the panel accepts, for the address it names, with the scopes it was given', async () => {
    const created = cli(['account', 'shared', '--create', '--yes', '--json', '--home', live])
    expect(created.status, created.stderr).toBe(0)
    const { url } = JSON.parse(created.stdout) as Report
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)

    const elsewhere = cli(['account', 'shared', '--header', 'http://127.0.0.1:1', '--home', live])
    expect(elsewhere.status, 'another origin than the panel\'s').toBe(1)
    expect(elsewhere.stdout + elsewhere.stderr).not.toMatch(SECRET)

    const header = cli(['account', 'shared', '--header', url!, '--home', live])
    expect(header.status, header.stderr).toBe(0)
    expect(header.stdout).toMatch(/^Authorization: Bearer agents:hh_[\w-]+\n$/)
    const authorization = header.stdout.trim().slice('Authorization: '.length)
    const call = async (route: string, method = 'GET'): Promise<number> => (await fetch(`${url}/api/${route}`, { method, headers: { authorization, 'content-type': 'application/json' }, ...(method === 'GET' ? {} : { body: '{}' }) })).status
    expect(await call('state')).toBe(200)
    expect(await call('settings', 'PATCH'), 'config is granted').toBe(200)
    expect(await call('proxy', 'PATCH'), 'proxy is granted').toBe(200)
    expect(await call('audit'), 'admin is not').toBe(403)

    expect(cli(['account', 'shared', '--rotate', '--yes', '--home', live]).status).toBe(0)
    expect(await call('state'), 'the old secret stops working at once').toBe(401)
  })

  it.runIf(process.platform === 'linux' && fs.existsSync('/usr/bin/script'))('refuses to print the secret on a terminal', () => {
    const command = [process.execPath, '--import=tsx', 'src/cli.ts', 'account', 'shared', '--header', 'http://127.0.0.1', '--home', live].map(word => `'${word}'`).join(' ')
    const result = spawnSync('script', ['-qec', command, '/dev/null'], { encoding: 'utf8', timeout: 20_000 })
    expect(result.stdout).toContain('pipe it')
    expect(result.stdout).not.toMatch(SECRET)
  })

  it('refuses to write the secret to a file', () => {
    const file = path.join(live, 'header.txt')
    const out = fs.openSync(file, 'w')
    const result = spawnSync(process.execPath, ['--import=tsx', 'src/cli.ts', 'account', 'shared', '--header', 'http://127.0.0.1', '--home', live], { stdio: ['ignore', out, 'pipe'], encoding: 'utf8' })
    fs.closeSync(out)
    expect(result.stderr).toContain('pipe it')
    expect(fs.readFileSync(file, 'utf8')).toBe('')
  })

  it('tells whatever took over the port nothing, though run.json still names a live process', async () => {
    const seen: (string | undefined)[] = []
    const server = http.createServer((request, response) => {
      seen.push(request.headers.authorization, request.headers['x-home-hosted-token'] as string | undefined)
      response.writeHead(404).end('{}')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const record = path.join(live, '.hh', 'run.json')
    const saved = fs.readFileSync(record, 'utf8')
    try {
      fs.writeFileSync(record, JSON.stringify({ ...JSON.parse(saved), url, probeUrl: url }))
      // Not `cli`: it blocks this process, which is also the listener.
      const result = await new Promise<{ code: number | null, output: string }>((resolve) => {
        const child = spawn(process.execPath, ['--import=tsx', 'src/cli.ts', 'account', 'shared', '--header', url, '--home', live])
        let output = ''
        child.stdout.on('data', chunk => output += String(chunk))
        child.stderr.on('data', chunk => output += String(chunk))
        child.on('close', code => resolve({ code, output }))
      })
      expect(result.code, result.output).toBe(1)
      expect(result.output).not.toMatch(SECRET)
      expect(seen.length, 'it was asked').toBeGreaterThan(0)
      expect(seen.filter(value => value !== undefined)).toEqual([])
    }
    finally {
      fs.writeFileSync(record, saved)
      server.close()
    }
  })
})
