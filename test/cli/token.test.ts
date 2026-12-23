import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { SecretsStore } from '#src/config/secrets'
import { runCli } from '../support/run-cli'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function home(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-token-cli-'))
  dirs.push(dir)
  fs.mkdirSync(path.join(dir, '.hh', 'default'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.hh', 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }))
  return dir
}

function idsOnDisk(home: string): string[] {
  const file = path.join(home, '.hh', '.control-secrets.json')
  const parsed = JSON.parse(fs.readFileSync(file, 'utf8')) as { accounts?: Array<{ id: string }> }
  return (parsed.accounts ?? []).map(entry => entry.id)
}

describe('home-hosted token', () => {
  it('creates a token, prints the value once, and never again', async () => {
    const dir = await home()
    const created = runCli(['token', 'create', '--name', 'monitor', '--scope', 'read'], { home: dir })
    expect(created.status, created.output).toBe(0)
    const value = /hh_[\w-]+/.exec(created.stdout)?.[0]
    expect(value, 'the value is printed once, at creation').toBeTruthy()

    const listed = runCli(['token', 'ls'], { home: dir })
    expect(listed.status).toBe(0)
    expect(listed.stdout).toContain('monitor')
    expect(listed.stdout).toContain('read')
    expect(listed.stdout).not.toContain(value!)
    expect(listed.stdout).toMatch(/shown once|not stored/)
  })

  it('writes only a hash of the value', async () => {
    const dir = await home()
    const created = runCli(['token', 'create', '--name', 'monitor', '--scope', 'read'], { home: dir })
    const value = /hh_[\w-]+/.exec(created.stdout)![0]
    const raw = fs.readFileSync(path.join(dir, '.hh', '.control-secrets.json'), 'utf8')
    expect(raw, 'the value must never reach the file').not.toContain(value)
  })

  it('lists one document with --json', async () => {
    const dir = await home()
    runCli(['token', 'create', '--name', 'monitor', '--scope', 'read,lifecycle'], { home: dir })
    const listed = runCli(['token', 'ls', '--json'], { home: dir })
    const body = JSON.parse(listed.stdout) as { tokens: Array<{ name: string, scopes: string[] }> }
    expect(body.tokens[0]).toMatchObject({ name: 'monitor', scopes: ['read', 'lifecycle'] })
  })

  it('revokes one, and refuses an unknown id', async () => {
    const dir = await home()
    runCli(['token', 'create', '--name', 'monitor', '--scope', 'read'], { home: dir })
    const [id] = idsOnDisk(dir)

    expect(runCli(['token', 'revoke', id!], { home: dir }).status).toBe(0)
    expect(idsOnDisk(dir)).toEqual([])

    const missing = runCli(['token', 'revoke', 'ghost'], { home: dir })
    expect(missing.status).toBe(1)
    expect(missing.output).toContain('no API token')
  })

  it('refuses an unknown or missing scope, and a duplicate name', async () => {
    const dir = await home()
    expect(runCli(['token', 'create', '--name', 'x', '--scope', 'root'], { home: dir }).status).toBe(1)
    expect(runCli(['token', 'create', '--name', 'x'], { home: dir }).status).toBe(1)

    runCli(['token', 'create', '--name', 'dup', '--scope', 'read'], { home: dir })
    const again = runCli(['token', 'create', '--name', 'dup', '--scope', 'read'], { home: dir })
    expect(again.status).toBe(1)
    expect(again.output).toMatch(/already/)
  })

  it('prints a credential that works and stays when the home has accounts', async () => {
    const dir = await home()
    expect(runCli(['account', 'create', 'admin'], { home: dir }).status).toBe(0)
    const created = runCli(['token', 'create', '--name', 'Deploy Hook', '--scope', 'lifecycle'], { home: dir })
    expect(created.status, created.output).toBe(0)
    expect(created.stdout).toContain('Authorization: Bearer deploy-hook:<token>')
    const value = /hh_[\w-]+/.exec(created.stdout)![0]
    const store = new SecretsStore(path.join(dir, '.hh', '.control-secrets.json'), undefined, 'global')
    expect(store.verifyAccountSecret('deploy-hook', value)).toBe(true)

    expect(runCli(['account', 'create', 'other'], { home: dir }).status).toBe(0)
    expect(store.verifyAccountSecret('deploy-hook', value), 'an account write must not erase it').toBe(true)
    expect(runCli(['token', 'revoke', 'admin'], { home: dir }).status, 'an account is not a token').toBe(1)
  })

  it('refuses a workspace limit that names none, instead of allowing every workspace', async () => {
    const dir = await home()
    for (const limit of [',', '', ' ']) {
      const refused = runCli(['token', 'create', '--name', 'x', '--scope', 'read', '-w', limit], { home: dir })
      expect(refused.status, JSON.stringify(limit)).toBe(1)
      expect(refused.output).toContain('-w names no workspace')
    }
    expect(fs.existsSync(path.join(dir, '.hh', '.control-secrets.json'))).toBe(false)
  })

  it('limits a token to workspaces it names', async () => {
    const dir = await home()
    runCli(['token', 'create', '--name', 'scoped', '--scope', 'read', '--workspace', 'default'], { home: dir })
    const listed = runCli(['token', 'ls', '--json'], { home: dir })
    const body = JSON.parse(listed.stdout) as { tokens: Array<{ workspaces?: string[] }> }
    expect(body.tokens[0]!.workspaces).toEqual(['default'])
  })
})

describe('token refuses what a subcommand cannot use', () => {
  it('refuses a stray word, an unquoted two-word name, and a create flag on ls', async () => {
    const dir = await home()
    for (const argv of [
      ['token', 'create', 'stray', '--name', 'x', '--scope', 'read'],
      ['token', 'create', '--name', 'Deploy', 'Hook', '--scope', 'read'],
      ['token', 'ls', '--name', 'zzz'],
      ['token', 'revoke', 'x', '--scope', 'read'],
    ]) {
      const result = runCli(argv, { home: dir })
      expect(result.status, argv.join(' ')).toBe(1)
      expect(result.stderr, argv.join(' ')).toMatch(/Unexpected argument|Unknown option/)
    }
    expect(fs.existsSync(path.join(dir, '.hh', '.control-secrets.json')) ? idsOnDisk(dir) : []).toEqual([])
  })

  it('prints one document for revoke --json', async () => {
    const dir = await home()
    runCli(['token', 'create', '--name', 'monitor', '--scope', 'read'], { home: dir })
    const [id] = idsOnDisk(dir)
    const revoked = runCli(['token', 'revoke', id!, '--json'], { home: dir })
    expect(revoked.status, revoked.stderr).toBe(0)
    expect(JSON.parse(revoked.stdout)).toEqual({ id, revoked: true })
  })
})
