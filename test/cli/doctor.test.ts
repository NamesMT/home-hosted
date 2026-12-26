import type { Finding } from '#src/cli/doctor/finding'
import type { CliRun } from '../support/run-cli'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { runCli as spawnCli } from '../support/run-cli'

const { home, controlPort, runCli, routes, writeRuntime } = await cliPanelFixture()

const servers = path.join(home, '.hh', 'default', 'servers.config.json')

/** A home whose only faults are the ones a test writes: the disk alert is off, so a full runner cannot fail it. */
function setUp(entries: unknown[]): void {
  fs.writeFileSync(path.join(home, '.hh', 'settings.json'), JSON.stringify({ control: { port: controlPort, host: 'local' }, host: { diskUsedPercent: 0 } }))
  fs.mkdirSync(path.dirname(servers), { recursive: true })
  fs.writeFileSync(servers, JSON.stringify({ servers: entries }))
}

/** Every file under the home with its content, to show that nothing was touched. */
function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile())
    .map(entry => path.join(entry.parentPath, entry.name))
    .map(file => [path.relative(dir, file), fs.readFileSync(file, 'utf8')]))
}

const document = (stdout: string): { ok: boolean, checks: Finding[] } => JSON.parse(stdout)
const answered = (stdout: string, status: Finding['status']): string[] => document(stdout).checks.filter(check => check.status === status).map(check => check.id)

describe('doctor with no panel', () => {
  it('creates nothing in a home that was never set up', () => {
    const fresh = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-doctor-fresh-'))
    try {
      const result: CliRun = spawnCli(['doctor', '--json'], { env: { HHOSTED_HOME: fresh, HHOSTED_PROJECT: fresh } })
      expect(answered(result.stdout, 'warning'), result.output).toContain('state.folder')
      expect(fs.readdirSync(fresh)).toEqual([])
    }
    finally {
      fs.rmSync(fresh, { recursive: true, force: true })
    }
  })

  it('exits 0 with warnings only', async () => {
    setUp([])
    const result = await runCli(['doctor', '--json'])
    const { ok, checks } = document(result.stdout)
    expect(checks.filter(check => check.status === 'problem'), result.stderr).toEqual([])
    expect(checks.some(check => check.status === 'warning')).toBe(true)
    expect(ok).toBe(true)
    expect(result.status, result.stderr).toBe(0)
  })

  it('exits 1 naming each problem and its fix, and writes nothing', async () => {
    setUp([
      { id: 'typo', command: 'hh-no-such-program' },
      { id: 'lost', command: 'node', cwd: 'no-such-dir', secretEnv: ['API_KEY'] },
    ])
    const before = snapshot(home)
    const result = await runCli(['doctor', '--json'])
    expect(result.status, result.stderr).toBe(1)
    expect(document(result.stdout).ok).toBe(false)
    expect(answered(result.stdout, 'problem')).toEqual(['servers.command', 'servers.cwd'])
    const typo = document(result.stdout).checks.find(check => check.server === 'typo')!
    expect(typo.fix).toContain('--home')
    expect(typo.fix).toContain('edit typo --set command=')
    expect(snapshot(home)).toEqual(before)

    const text = await runCli(['doctor'])
    expect(text.status).toBe(1)
    expect(text.stdout).toContain('Fix: ')
    expect(text.stdout).toContain('no stored value for API_KEY')
    expect(text.stdout).toContain('--all shows them')
    expect(text.stdout).not.toContain('the config files read cleanly')
    expect((await runCli(['doctor', '--all'])).stdout).toContain('the config files read cleanly')
  })

  it('never prints what a broken secrets file holds, and finishes the other checks', async () => {
    setUp([{ id: 'web', command: 'node', secretEnv: ['API_KEY'] }])
    const secrets = path.join(home, '.hh', 'default', '.secrets.json')
    fs.writeFileSync(secrets, '{"serverEnv": sk-very-secret}', { mode: 0o600 })
    try {
      const result = await runCli(['doctor', '--json'])
      expect(answered(result.stdout, 'problem')).toEqual(['config.files'])
      expect(answered(result.stdout, 'unchecked')).toContain('servers.secrets')
      expect(answered(result.stdout, 'ok')).toContain('servers.command')
      expect(`${result.stdout}${result.stderr}`).not.toContain('sk-very')
    }
    finally {
      fs.rmSync(secrets, { force: true })
    }
  })

  it('does not take a broken servers file for one with no servers', async () => {
    setUp([])
    fs.writeFileSync(servers, '{ broken')
    const result = await runCli(['doctor', '--json'])
    expect(result.status).toBe(1)
    expect(answered(result.stdout, 'problem')).toEqual(['config.files'])
    expect(document(result.stdout).checks.find(check => check.id === 'servers.command')).toMatchObject({ status: 'unchecked', workspace: 'default' })
  })

  it('names a port held by a program that never answers', async () => {
    setUp([])
    const stranger = net.createServer(() => {})
    const held: net.Socket[] = []
    stranger.on('connection', socket => held.push(socket))
    await new Promise<void>(resolve => stranger.listen(controlPort, '127.0.0.1', resolve))
    try {
      const result = await runCli(['doctor', '--json'])
      expect(document(result.stdout).checks.find(check => check.id === 'panel.port'), result.stdout).toMatchObject({ status: 'problem' })
    }
    finally {
      for (const socket of held)
        socket.destroy()
      await new Promise(resolve => stranger.close(resolve))
    }
  })

  it('refuses a flag it does not have', async () => {
    const result = await runCli(['doctor', '--fix'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('--fix')
  })
})

describe('doctor with a panel answering', () => {
  it('reports what the panel flags, and its version', async () => {
    setUp([{ id: 'web', command: 'hh-no-such-program' }])
    const { url } = await routes({
      '/healthz': { body: { status: 'ok' } },
      '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: [{ id: 'web', status: 'crashed', lastError: 'exited with code 3' }] }] } },
    })
    writeRuntime(url, '0.0.1')
    const result = await runCli(['doctor', '--json'])
    expect(result.status, result.stderr).toBe(1)
    const { checks } = document(result.stdout)
    expect(checks.find(check => check.id === 'servers.attention')).toMatchObject({ status: 'problem', detail: 'exited with code 3', server: 'web' })
    expect(checks.find(check => check.id === 'panel.running')).toMatchObject({ status: 'ok' })
    expect(checks.find(check => check.id === 'panel.version')).toMatchObject({ status: 'warning' })
  })
})
