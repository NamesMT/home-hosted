import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { isProcessAlive } from '#src/providers/port'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { devPortAllocator } from '../support/dev-port'

const { home, runCli, panel, writeRuntime, recycledPid } = await cliPanelFixture()
/** This file's own slice of the dev range: the port preflight runs before the config guard, so a busy 3999 fails. */
const freeDevPort = devPortAllocator(6600, 6699)

/** Runs the real command: deleting the `alreadyRunningConflict` call site leaves the `up-flags.test.ts` units green. */
describe('up against a live panel', () => {
  function writeLiveRuntime(port: number, bindHost: string): void {
    const file = path.join(home, '.hh', 'run.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify({
      version: '0.11.0',
      pid: process.pid,
      url: `http://127.0.0.1:${port}`,
      probeUrl: `http://127.0.0.1:${port}`,
      protocol: 'http',
      port,
      bindHost,
      startedAt: Date.now(),
      projectDir: home,
      dataRoot: home,
      configPath: path.join(home, '.hh', 'default', 'servers.config.json'),
      logFile: path.join(home, '.hh', '.logs', 'home-hosted.log'),
      token: 'local-token',
    }, null, 2)}\n`)
  }

  afterEach(() => {
    fs.rmSync(path.join(home, '.hh', 'run.json'), { force: true })
  })

  it('exits 0 and says nothing about a flag that agrees, including --host', async () => {
    writeLiveRuntime(3999, '127.0.0.1')
    const result = await runCli(['up', '--port', '3999', '--host', 'local'])
    expect(result.stderr, 'an agreeing re-run must not refuse').toBe('')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('already running')
  })

  it('refuses a --host that names a different bind, and says where the panel is', async () => {
    writeLiveRuntime(3999, '0.0.0.0')
    const result = await runCli(['up', '--host', 'local'])
    expect(result.status, `a contradicted flag must exit 1\n${result.stderr}`).toBe(1)
    expect(result.stderr).toContain('--host local was not honoured')
    expect(result.stdout).not.toContain('already running')
  })

  it('lets an explicit address through when it is the live bind', async () => {
    writeLiveRuntime(3999, '0.0.0.0')
    const result = await runCli(['up', '--host', '0.0.0.0'])
    expect(result.stderr).toBe('')
    expect(result.status, result.stderr).toBe(0)
  })
})

describe('start/stop against a live panel', () => {
  it('sends the run.json token to /_hh and reports what the panel answered', async () => {
    const created = await panel(200, JSON.stringify({ ok: true }))
    writeRuntime(created.url)

    const result = await runCli(['start', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('started web')
    expect(created.seen.path).toBe('/_hh/servers/web/start')
    expect(created.seen.token).toBe('local-token')
  })

  it('turns a refused action into its reason and exit 1', async () => {
    const created = await panel(409, JSON.stringify({ ok: false, error: 'server "web" is disabled' }))
    writeRuntime(created.url)

    const result = await runCli(['stop', 'web'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('server "web" is disabled')
  })

  it('names the release when the panel is too old to know the route', async () => {
    const created = await panel(404, 'not found', 'text/plain')
    writeRuntime(created.url, '0.6.4')

    const result = await runCli(['start', 'web'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('home-hosted 0.6.4')
    expect(result.stderr).toContain('does not know this command')
  })
})

describe('a stale run.json naming a live stranger\'s pid', () => {
  /** `--print-config` returns before the live-record guard, so only a real detached `up` can prove this. */
  it('`up` starts the panel instead of reporting "already running"', async () => {
    const recycled = await recycledPid()
    const port = await freeDevPort()
    writeRuntime('http://127.0.0.1:1', '0.7.19', recycled)

    const started = await runCli(['up', '--port', String(port), '--no-autostart'])
    try {
      expect(started.stdout, 'the stale record must not block a start').not.toContain('already running')
      expect(started.status, started.stderr).toBe(0)
      const status = await runCli(['status', '--json'])
      const json = JSON.parse(status.stdout) as { running?: boolean, liveness?: string, pid?: number, port?: number }
      expect(json.running).toBe(true)
      expect(json.liveness).toBe('live')
      expect(json.pid, 'the panel recorded its own pid, not the stranger\'s').not.toBe(recycled.pid)
      expect(json.port).toBe(port)
      expect(isProcessAlive(recycled.pid), 'the stranger must not be signalled').toBe(true)
    }
    finally {
      await runCli(['down'])
    }
  })
})

/** The record names a recycled pid, so a `down` that did run only asks the stub panel to stop (seen in `seen.path`). */
describe('restart with an invalid up flag', () => {
  it('refuses before the panel is stopped', async () => {
    for (const extra of [['--port', 'abc'], ['--host', 'nope']]) {
      const created = await panel(200, JSON.stringify({ ok: true }))
      writeRuntime(created.url, '0.9.9', await recycledPid())

      const result = await runCli(['restart', ...extra])
      expect(result.status, `${extra.join(' ')}\n${result.stderr}`).toBe(1)
      expect(result.stderr).toContain(extra[0] === '--port' ? 'invalid port: abc' : 'invalid control host: nope')
      expect(created.seen.path, `${extra.join(' ')} must not reach /_hh/shutdown`).toBeUndefined()
    }
  })
})
