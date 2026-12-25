import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { passwordWarning } from '#src/cli/account'
import { runCli } from '../support/run-cli'

it('warns about weak secrets without restricting exposure', () => {
  expect(passwordWarning('a')).toContain('easy to guess')
  expect(passwordWarning('ninechars')).toBeNull()
})

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function home(control: Record<string, unknown> = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-account-cli-'))
  dirs.push(dir)
  fs.mkdirSync(path.join(dir, '.hh', 'default'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.hh', 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }))
  if (Object.keys(control).length > 0)
    fs.writeFileSync(path.join(dir, '.hh', 'settings.json'), JSON.stringify({ control }))
  return dir
}

interface Listed { accounts: Array<{ id: string, enabled: boolean, scopes: string[] }> }
const list = (dir: string): Listed => JSON.parse(runCli(['account', 'ls', '--json'], { home: dir }).stdout) as Listed

describe('account --servers', () => {
  it('reads a lone dash as "no server", and never as a server id', () => {
    const dir = home()
    const created = runCli(['account', 'create', 'agent', '--scope', 'read,lifecycle', '--servers', '-'], { home: dir })
    expect(created.status, created.stderr).toBe(0)
    const stored = JSON.parse(fs.readFileSync(path.join(dir, '.hh', '.control-secrets.json'), 'utf8')) as { accounts: Array<{ id: string, servers?: string[] }> }
    // `[]` — no server — and not the string "-", which could never be an id anyway.
    expect(stored.accounts.find(account => account.id === 'agent')?.servers).toEqual([])
  })

  it('still reads a list, and refuses an empty flag on create', () => {
    const dir = home()
    expect(runCli(['account', 'create', 'fixed', '--scope', 'read', '--servers', 'gateway,files'], { home: dir }).status).toBe(0)
    const stored = JSON.parse(fs.readFileSync(path.join(dir, '.hh', '.control-secrets.json'), 'utf8')) as { accounts: Array<{ id: string, servers?: string[] }> }
    expect(stored.accounts.find(account => account.id === 'fixed')?.servers).toEqual(['gateway', 'files'])

    const refused = runCli(['account', 'create', 'empty', '--scope', 'read', '--servers', ''], { home: dir })
    expect(refused.status).toBe(1)
    expect(refused.stderr).toMatch(/--servers -/)
  })

  it('lifts the limit with an empty flag on edit, and sets none with a dash', () => {
    const dir = home()
    expect(runCli(['account', 'create', 'agent', '--scope', 'read,lifecycle', '--servers', 'gateway'], { home: dir }).status).toBe(0)
    const serversOf = (): string[] | undefined => (JSON.parse(fs.readFileSync(path.join(dir, '.hh', '.control-secrets.json'), 'utf8')) as { accounts: Array<{ id: string, servers?: string[] }> }).accounts.find(account => account.id === 'agent')?.servers
    expect(runCli(['account', 'edit', 'agent', '--servers', '-'], { home: dir }).status).toBe(0)
    expect(serversOf()).toEqual([])
    expect(runCli(['account', 'edit', 'agent', '--servers', ''], { home: dir }).status).toBe(0)
    expect(serversOf(), 'an empty flag lifts the narrowing entirely').toBeUndefined()
  })
})
describe('account refuses what a subcommand cannot use', () => {
  it('refuses a stray argument or a flag from another subcommand', () => {
    const dir = home()
    expect(runCli(['account', 'create', 'admin'], { home: dir }).status).toBe(0)
    for (const argv of [['account', 'ls', 'extra'], ['account', 'ls', '--scope', 'bogus'], ['account', 'revoke', 'admin', '--label', 'x'], ['account', 'disable-auth', '--json']]) {
      const result = runCli(argv, { home: dir })
      expect(result.status, argv.join(' ')).toBe(1)
      expect(result.stderr, argv.join(' ')).toMatch(/Unexpected argument|Unknown option/)
    }
    expect(list(dir).accounts.map(account => account.id), 'nothing was revoked').toEqual(['admin'])
  })

  it.each(['', ' , '])('refuses an explicit empty scope %j instead of creating an admin', (scope) => {
    const dir = home()
    const result = runCli(['account', 'create', 'agent', '--scope', scope, '--json'], { home: dir })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('--scope read')
    expect(list(dir).accounts).toEqual([])
  })

  it('prints one document for revoke --json', () => {
    const dir = home()
    runCli(['account', 'create', 'admin'], { home: dir })
    runCli(['account', 'create', 'monitor', '--scope', 'read'], { home: dir })
    const revoked = runCli(['account', 'revoke', 'monitor', '--json'], { home: dir })
    expect(revoked.status, revoked.stderr).toBe(0)
    expect(JSON.parse(revoked.stdout)).toEqual({ id: 'monitor', revoked: true })
  })
})

describe('account reset', () => {
  it('picks an admin, never a read-only monitor listed first', () => {
    const dir = home()
    runCli(['account', 'create', 'monitor', '--scope', 'read'], { home: dir })
    runCli(['account', 'create', 'boss'], { home: dir })
    const reset = runCli(['account', 'reset', '--json'], { home: dir })
    expect(reset.status, reset.stderr).toBe(0)
    expect(JSON.parse(reset.stdout)).toMatchObject({ id: 'boss', secret: expect.any(String) })
  })

  it('enables the disabled account it resets', () => {
    const dir = home()
    runCli(['account', 'create', 'admin'], { home: dir })
    runCli(['account', 'create', 'spare'], { home: dir })
    expect(runCli(['account', 'edit', 'admin', '--disable'], { home: dir }).status).toBe(0)
    const reset = runCli(['account', 'reset', 'admin'], { home: dir })
    expect(reset.status, reset.stderr).toBe(0)
    expect(reset.stdout).toContain('enabled it again')
    expect(list(dir).accounts.find(account => account.id === 'admin')?.enabled).toBe(true)
  })

  it('accepts a short HHOSTED_SECRET on LAN with a warning', () => {
    const exposed = home({ host: 'lan' })
    runCli(['account', 'create', 'admin'], { home: exposed })
    const short = runCli(['account', 'reset', 'admin'], { home: exposed, env: { HHOSTED_SECRET: 'short' } })
    expect(short.status).toBe(0)
    expect(short.stdout).toContain('easy to guess')

    const chosen = runCli(['account', 'reset', 'admin', '--json'], { home: exposed, env: { HHOSTED_SECRET: 'a-long-enough-secret' } })
    expect(chosen.status, chosen.stderr).toBe(0)
    expect(JSON.parse(chosen.stdout), 'a chosen secret is not echoed back').toEqual({ id: 'admin' })
    const raw = fs.readFileSync(path.join(exposed, '.hh', '.control-secrets.json'), 'utf8')
    expect(raw).not.toContain('a-long-enough-secret')
  })
})

describe('account disable-auth and enable-auth', () => {
  it('turns authentication off and back on, and points from one to the other', () => {
    const dir = home()
    runCli(['account', 'create', 'admin'], { home: dir })
    const off = runCli(['account', 'disable-auth'], { home: dir })
    expect(off.status, off.stderr).toBe(0)
    expect(off.stdout).toContain('account enable-auth')
    const settings = (): { control?: { auth?: { enabled?: boolean } } } => JSON.parse(fs.readFileSync(path.join(dir, '.hh', 'settings.json'), 'utf8'))
    expect(settings().control?.auth?.enabled).toBe(false)

    const on = runCli(['account', 'enable-auth'], { home: dir })
    expect(on.status, on.stderr).toBe(0)
    expect(settings().control?.auth?.enabled).toBe(true)
  })
})

describe('account grant', () => {
  it('adds scopes for a while, lists them, and ends them', () => {
    const dir = home()
    expect(runCli(['account', 'create', 'agent', '--scope', 'read'], { home: dir }).status).toBe(0)
    const granted = runCli(['account', 'grant', 'agent', '--scope', 'admin', '--for', '2h', '--json'], { home: dir })
    expect(granted.status, granted.stderr).toBe(0)
    const { account } = JSON.parse(granted.stdout) as { account: { scopes: string[], temporary: { scopes: string[], until: number } } }
    expect(account).toMatchObject({ scopes: ['read'], temporary: { scopes: ['admin'] } })
    expect(Math.abs(account.temporary.until - Date.now() - 2 * 60 * 60_000)).toBeLessThan(60_000)
    expect(runCli(['account', 'ls'], { home: dir }).stdout).toContain('also admin until')

    expect(runCli(['account', 'grant', 'agent', '--end'], { home: dir }).status).toBe(0)
    expect(list(dir).accounts[0]).not.toHaveProperty('temporary')
  })

  it.each([
    [['--scope', 'admin'], '--for needs a length'],
    [['--scope', 'admin', '--for', '60'], '--for needs a length'],
    [['--scope', 'admin', '--for', '8d'], '--for needs a length'],
    [['--for', '1h'], 'which scopes'],
    [['--scope', 'read', '--for', '1h'], 'already has read'],
    [['--end', '--for', '1h'], '--end takes neither'],
  ])('refuses %j', (flags, message) => {
    const dir = home()
    runCli(['account', 'create', 'agent', '--scope', 'read'], { home: dir })
    const refused = runCli(['account', 'grant', 'agent', ...flags], { home: dir })
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain(message)
  })
})

describe('two-step sign-in', () => {
  it('is shown by ls, and switched off by edit or reset for someone locked out', () => {
    const dir = home()
    const file = path.join(dir, '.hh', '.control-secrets.json')
    expect(runCli(['account', 'create', 'owner'], { home: dir }).status).toBe(0)
    const lock = (): void => {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { accounts: Array<Record<string, unknown>> }
      stored.accounts[0]!.twoStep = { secret: 'GEZDGNBVGY3TQOJQ', recovery: ['a-hash'] }
      fs.writeFileSync(file, JSON.stringify(stored))
    }
    lock()
    const shown = runCli(['account', 'ls'], { home: dir }).stdout
    expect(shown).toContain('two-step sign-in')
    expect(runCli(['account', 'ls', '--json'], { home: dir }).stdout).not.toMatch(/GEZD|a-hash/)
    expect(runCli(['account', 'edit', 'owner', '--two-step'], { home: dir }).stderr).toContain('switched on in the panel')
    for (const args of [['edit', 'owner', '--no-two-step'], ['reset', 'owner']]) {
      lock()
      expect(runCli(['account', ...args], { home: dir }).status).toBe(0)
      expect(fs.readFileSync(file, 'utf8')).not.toContain('twoStep')
    }
  }, 60_000)
})
