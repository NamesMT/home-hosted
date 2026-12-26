import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { aroundEach, describe, expect, it, vi } from 'vitest'
import { testPort } from '../support/ports'
import { makeSupervisor, view, waitFor, waitForStatus, withSupervisorScope } from '../support/supervisor-harness'

aroundEach(withSupervisorScope)

describe('a deploy through the supervisor', () => {
  function deployable(dir: string, steps: Array<{ command: string, args?: string[] }>): Record<string, unknown> {
    return {
      id: 'app',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
      deploy: { steps, restart: true },
    }
  }

  it('restarts the running entry after a successful deploy', async () => {
    const harness = await makeSupervisor([])
    const marker = path.join(harness.dir, 'deployed.txt')
    harness.store.addServer(deployable(harness.dir, [
      { command: process.execPath, args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "yes")`] },
    ]) as never)
    await harness.supervisor.start('app')
    await waitForStatus(harness.supervisor, 'app', 'running')
    const before = view(harness.supervisor, 'app').pid

    const result = await harness.supervisor.deploy('app')
    expect(result.ok, result.error).toBe(true)
    expect(fs.readFileSync(marker, 'utf8'), 'the step ran').toBe('yes')

    await waitFor(() => view(harness.supervisor, 'app').pid !== before && view(harness.supervisor, 'app').status === 'running')
    const after = view(harness.supervisor, 'app')
    expect(after.deploy?.lastOutcome).toBe('ok')
    expect(harness.history.all().some(event => event.serverId === 'app' && event.type === 'deploy' && event.outcome === 'ok')).toBe(true)
  }, 45_000)

  it('is not left deploying when an upgrade took its code away', async () => {
    const harness = await makeSupervisor([])
    harness.store.addServer(deployable(harness.dir, [{ command: process.execPath, args: ['-e', ''] }]) as never)
    vi.doMock('#src/services/deploy', () => {
      throw new Error('gone')
    })
    try {
      await expect(harness.supervisor.deploy('app')).rejects.toThrow()
    }
    finally {
      vi.doUnmock('#src/services/deploy')
    }
    expect((await harness.supervisor.deploy('app')).code).not.toBe('DEPLOY_RUNNING')
  })

  it('keeps the old process running when a step fails, and notifies', async () => {
    const harness = await makeSupervisor([])
    harness.store.addServer(deployable(harness.dir, [
      { command: process.execPath, args: ['-e', 'process.exitCode = 7'] },
    ]) as never)
    await harness.supervisor.start('app')
    await waitForStatus(harness.supervisor, 'app', 'running')
    const pid = view(harness.supervisor, 'app').pid

    const result = await harness.supervisor.deploy('app')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('code 7')

    expect(view(harness.supervisor, 'app').pid, 'the running process was not restarted').toBe(pid)
    expect(view(harness.supervisor, 'app').status).toBe('running')
    expect(view(harness.supervisor, 'app').deploy?.lastOutcome).toBe('failed')

    const events = harness.history.all().filter(event => event.serverId === 'app' && event.type === 'deploy')
    expect(events).toHaveLength(1)
    expect(events[0]!.outcome).toBe('failed')
  }, 45_000)

  it('hands a failed step\'s last lines to its caller alone, with the stored secrets masked', async () => {
    const harness = await makeSupervisor([])
    const notified = vi.spyOn(harness.notifications, 'notify')
    const frames: Array<{ type?: string }> = []
    harness.hub.subscribe(null, message => void frames.push(message as never))
    harness.secrets.setServerEnv('app', { DB_PASSWORD: 'pw-value' })
    harness.store.addServer({
      ...deployable(harness.dir, [{ command: process.execPath, args: ['-e', 'console.log("why it " + "broke pw-" + "value"); process.exitCode = 7'] }]),
      secretEnv: ['DB_PASSWORD'],
    } as never)

    const result = await harness.supervisor.deploy('app')
    expect(result.failure).toMatchObject({ step: 1, exitCode: 7, output: ['why it broke ***'] })

    const kept = JSON.stringify([
      view(harness.supervisor, 'app'),
      harness.history.all(),
      notified.mock.calls,
      frames.filter(frame => frame.type !== 'log'),
    ])
    expect(notified).toHaveBeenCalled()
    expect(frames.length).toBeGreaterThan(0)
    expect(kept).toContain('exited with code 7')
    expect(kept).not.toContain('why it broke')
  }, 45_000)

  it('finishes when the process it will replace crashes on its own', async () => {
    const harness = await makeSupervisor([])
    const crash = path.join(harness.dir, 'crash')
    const marker = path.join(harness.dir, 'deployed.txt')
    harness.store.addServer({
      ...deployable(harness.dir, [
        { command: process.execPath, args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(crash)}, ""); setTimeout(() => {}, 1500)`] },
        { command: process.execPath, args: ['-e', `const fs = require("node:fs"); fs.rmSync(${JSON.stringify(crash)}); fs.writeFileSync(${JSON.stringify(marker)}, "yes")`] },
      ]),
      args: ['-e', `setInterval(() => { if (require("node:fs").existsSync(${JSON.stringify(crash)})) process.exit(3) }, 50)`],
    } as never)
    await harness.supervisor.start('app')
    await waitForStatus(harness.supervisor, 'app', 'running')

    const deploying = harness.supervisor.deploy('app')
    await waitForStatus(harness.supervisor, 'app', 'crashed')
    const result = await deploying

    expect(result.ok, result.error).toBe(true)
    expect(fs.existsSync(marker), 'the later steps ran').toBe(true)
    // The new version is started, not left down with the crashed one.
    await waitForStatus(harness.supervisor, 'app', 'running')
  }, 45_000)

  describe('with undo steps', () => {
    /** The server runs whatever `version` says: `good` stays up, `bad` exits at once. */
    async function versioned(steps: string[], undo: string[]) {
      const harness = await makeSupervisor([])
      const version = path.join(harness.dir, 'version')
      fs.writeFileSync(version, 'good')
      const js = (code: string) => ({ command: process.execPath, args: ['-e', code] })
      const write = (text: string) => js(text.startsWith('exit') ? 'process.exit(4)' : `require("node:fs").writeFileSync(${JSON.stringify(version)}, ${JSON.stringify(text)})`)
      harness.store.addServer({
        ...deployable(harness.dir, []),
        ...js(`if (require("node:fs").readFileSync(${JSON.stringify(version)}, "utf8") !== "good") process.exit(3); require("node:fs").writeFileSync(${JSON.stringify(`${version}.read`)}, ""); setInterval(() => {}, 1000)`),
        deploy: { steps: steps.map(write), undo: undo.map(write) },
      } as never)
      await harness.supervisor.start('app')
      await waitForStatus(harness.supervisor, 'app', 'running')
      await waitFor(() => fs.existsSync(`${version}.read`))
      const notified = vi.spyOn(harness.notifications, 'notify')
      return { harness, version, notified, before: view(harness.supervisor, 'app').pid }
    }

    it('takes back a version that does not stay up, and says so once', async () => {
      const { harness, version, notified, before } = await versioned(['bad'], ['good'])
      const result = await harness.supervisor.deploy('app')
      expect(result).toMatchObject({ ok: false, code: 'DEPLOY_UNHEALTHY' })
      expect(result.error).toMatch(/the new version is not up: .*; the undo steps ran, and the server is up again$/)
      expect(fs.readFileSync(version, 'utf8')).toBe('good')
      const after = view(harness.supervisor, 'app')
      expect(after).toMatchObject({ status: 'running', deploy: { running: false, lastOutcome: 'failed' } })
      expect(after.pid).not.toBe(before)
      expect(notified.mock.calls.filter(([event]) => event.reason === 'deploy')).toHaveLength(1)
    }, 45_000)

    it('leaves a good version alone', async () => {
      const { harness, version } = await versioned(['good'], ['undone'])
      expect(await harness.supervisor.deploy('app')).toMatchObject({ ok: true, restart: { outcome: 'started' } })
      expect(fs.readFileSync(version, 'utf8')).toBe('good')
    }, 45_000)

    it('undoes a failed step without restarting the process that still runs', async () => {
      const { harness, version, before } = await versioned(['bad', 'exit'], ['good'])
      const result = await harness.supervisor.deploy('app')
      expect(result.code).toBeUndefined()
      expect(result.error).toBe('step 2 exited with code 4; the undo steps ran')
      expect(result.failure).toMatchObject({ step: 2, exitCode: 4 })
      expect(fs.readFileSync(version, 'utf8')).toBe('good')
      expect(view(harness.supervisor, 'app')).toMatchObject({ status: 'running', pid: before })
    }, 45_000)

    it('starts the server again after a failed step that took the old process down', async () => {
      const { harness, before } = await versioned(['bad', 'exit'], ['good'])
      const down = `process.kill(${before}, "SIGKILL"); setTimeout(() => process.exit(4), 1000)`
      harness.store.updateServer('app', { deploy: { steps: [{ command: process.execPath, args: ['-e', down] }] } } as never)
      expect((await harness.supervisor.deploy('app')).error).toBe('step 1 exited with code 4; the undo steps ran, and the server is up again')
      expect(view(harness.supervisor, 'app').status).toBe('running')
    }, 45_000)

    it('replaces a process the panel restarted from the bad version before the undo', async () => {
      const { harness, version, before } = await versioned(['bad'], ['good'])
      const down = `require("node:fs").writeFileSync(${JSON.stringify(version)}, "bad"); process.kill(${before}, "SIGKILL"); setTimeout(() => process.exit(4), 2500)`
      harness.store.updateServer('app', {
        args: ['-e', `require("node:fs").appendFileSync(${JSON.stringify(`${version}.runs`)}, require("node:fs").readFileSync(${JSON.stringify(version)}, "utf8") + " "); setInterval(() => {}, 1000)`],
        restart: { enabled: true, baseDelayMs: 100 },
        deploy: { steps: [{ command: process.execPath, args: ['-e', down] }] },
      } as never)
      expect((await harness.supervisor.deploy('app')).error).toContain('the server is up again')
      expect(fs.readFileSync(`${version}.runs`, 'utf8')).toBe('bad good ')
    }, 45_000)

    it('stops at an undo step that fails, and tries nothing more', async () => {
      const { harness, version } = await versioned(['bad'], ['exit', 'good'])
      const result = await harness.supervisor.deploy('app')
      expect(result.error).toContain('the undo failed too: step 1 exited with code 4')
      expect(result.failure).toMatchObject({ step: 1, steps: 2 })
      expect(fs.readFileSync(version, 'utf8')).toBe('bad')
    }, 45_000)

    it('undoes a version that answers but is unhealthy, whatever restarts the panel would make meanwhile', async () => {
      const { harness, version } = await versioned(['sick'], ['good'])
      const port = await testPort()
      const probe = { enabled: true, mode: 'http', startTimeoutMs: 3000, intervalMs: 500, timeoutMs: 400, unhealthyThreshold: 1, forceRestartAfterMs: 300 }
      harness.store.updateServer('app', {
        port,
        health: probe,
        restart: { enabled: true, maxRetries: 5 },
        args: ['-e', `const bad = require("node:fs").readFileSync(${JSON.stringify(version)}, "utf8") !== "good"; require("node:http").createServer((q, r) => { r.statusCode = bad ? 500 : 200; r.end() }).listen(${port}, "127.0.0.1")`],
      } as never)
      await harness.supervisor.restart('app')
      await waitFor(() => view(harness.supervisor, 'app').health === 'healthy')
      const result = await harness.supervisor.deploy('app')
      expect(result).toMatchObject({ ok: false, code: 'DEPLOY_UNHEALTHY', error: expect.stringContaining('the server is up again') })
      const events = harness.history.all().filter(event => event.serverId === 'app')
      expect(events.filter(event => event.type === 'forced-restart')).toEqual([])
      expect(events.filter(event => event.type === 'deploy').map(event => event.outcome)).toEqual(['failed'])
    }, 45_000)

    it('does not undo what a person stopped meanwhile', async () => {
      const { harness, version } = await versioned(['good'], ['undone'])
      harness.store.updateServer('app', { port: 1, health: { enabled: true, startTimeoutMs: 20_000 } } as never)
      const deploying = harness.supervisor.deploy('app')
      const before = view(harness.supervisor, 'app').pid
      await waitFor(() => (view(harness.supervisor, 'app').pid ?? before) !== before)
      await harness.supervisor.stop('app', { actor: 'user' })
      expect(await deploying).toMatchObject({ ok: true })
      expect(fs.readFileSync(version, 'utf8')).toBe('good')
      expect(view(harness.supervisor, 'app').status).toBe('stopped')
    }, 45_000)

    it('knows the commit from before the deploy, and deploys nothing without one', async () => {
      const harness = await makeSupervisor([])
      const repo = path.join(harness.dir, 'repo')
      fs.mkdirSync(repo)
      const step = { command: process.execPath, args: ['-e', 'require("node:fs").writeFileSync("commit", process.argv[1])', '{previousCommit}'] }
      harness.store.addServer({ ...deployable(harness.dir, []), cwd: repo, deploy: { steps: [step] } } as never)
      expect((await harness.supervisor.deploy('app')).error).toMatch(/^nothing was deployed: .*git names no commit/)
      expect(fs.existsSync(path.join(repo, 'commit'))).toBe(false)
      expect(harness.history.all().filter(event => event.type === 'deploy').map(event => event.outcome)).toEqual(['failed'])

      const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { cwd: repo, encoding: 'utf8' }).trim()
      git('init', '-q')
      git('commit', '-q', '--allow-empty', '-m', 'one')
      expect((await harness.supervisor.deploy('app')).ok).toBe(true)
      expect(fs.readFileSync(path.join(repo, 'commit'), 'utf8')).toBe(git('rev-parse', 'HEAD'))
    }, 45_000)
  })

  it('refuses a second deploy while one is running', async () => {
    const harness = await makeSupervisor([])
    harness.store.addServer(deployable(harness.dir, [
      // Long enough that the second call lands inside the first.
      { command: process.execPath, args: ['-e', 'setTimeout(() => {}, 1500)'] },
    ]) as never)

    const first = harness.supervisor.deploy('app')
    // Let the first one take the flag before the second asks.
    await waitFor(() => view(harness.supervisor, 'app').deploy?.running === true, 10_000)
    const second = await harness.supervisor.deploy('app')
    expect(second.ok).toBe(false)
    expect(second.code).toBe('DEPLOY_RUNNING')

    expect((await first).ok, 'the first deploy still finished').toBe(true)
  }, 45_000)

  it('refuses an entry with no deploy steps', async () => {
    const harness = await makeSupervisor([{ id: 'plain', command: process.execPath, args: ['-e', ''], port: null }])
    const result = await harness.supervisor.deploy('plain')
    expect(result.ok).toBe(false)
    expect(result.code).toBe('NO_DEPLOY')
    void view
  })
})

describe('the environment a step runs with', () => {
  const NAMES = ['PLAIN', 'FROM_FILE', 'IN_BOTH', 'DB_URL', 'DB_PASSWORD', 'REGISTRY_TOKEN'] as const

  /** What one step saw, its log, and what the restarted server saw. */
  async function deployed(deploy: Record<string, unknown>, inherited: Record<string, string> = {}) {
    const harness = await makeSupervisor([])
    const step = path.join(harness.dir, 'step.json')
    const server = path.join(harness.dir, 'server.json')
    const dump = (file: string): string => `require("node:fs").writeFileSync(${JSON.stringify(file)}, JSON.stringify(Object.fromEntries(${JSON.stringify(NAMES)}.map(name => [name, process.env[name]]))))`
    harness.secrets.setServerEnv('app', { DB_PASSWORD: 'pw-value', REGISTRY_TOKEN: 'token-value' })
    const envFile = path.join(harness.dir, 'app.env')
    fs.writeFileSync(envFile, 'FROM_FILE=from-file\nDB_PASSWORD=file-pw\n')
    harness.store.addServer({
      id: 'app',
      command: process.execPath,
      args: ['-e', `${dump(server)}; setInterval(() => {}, 1000)`],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
      env: { PLAIN: 'from-config', DB_URL: 'db://$' + '{DB_PASSWORD}' },
      envFile,
      secretEnv: ['DB_PASSWORD', 'REGISTRY_TOKEN'],
      deploy: { steps: [{ command: process.execPath, args: ['-e', dump(step)] }], ...deploy },
    } as never)
    const before = { ...process.env }
    Object.assign(process.env, inherited)
    try {
      await harness.supervisor.start('app')
      await waitFor(() => fs.existsSync(server))
      const result = await harness.supervisor.deploy('app')
      expect(result.ok, result.error).toBe(true)
    }
    finally {
      for (const name of Object.keys(inherited)) {
        if (before[name] === undefined)
          delete process.env[name]
        else
          process.env[name] = before[name]
      }
    }
    const read = (file: string) => JSON.parse(fs.readFileSync(file, 'utf8')) as Partial<Record<typeof NAMES[number], string>>
    return { step: read(step), server: read(server), log: harness.supervisor.logLines('app').map(line => line.text).join('\n') }
  }

  it('carries env and envFile, withholds every declared secret, and says which by name', async () => {
    const { step, server, log } = await deployed({ restart: false })
    expect(step.PLAIN, 'the tracked env').toBe('from-config')
    expect(step.FROM_FILE, 'envFile, which a build may rely on').toBe('from-file')
    expect(step).not.toHaveProperty('REGISTRY_TOKEN')
    expect(server, 'the server itself still has them').toMatchObject({ DB_PASSWORD: 'pw-value', REGISTRY_TOKEN: 'token-value' })
    expect(log).toMatch(/the steps run without DB_PASSWORD, REGISTRY_TOKEN .*deploy\.secretEnv/)
    expect(log).not.toMatch(/pw-value|token-value|file-pw/)
  }, 45_000)

  it('closes the other ways to a withheld name: envFile, an expanded variable and the panel\'s own environment', async () => {
    const { step } = await deployed({ restart: false }, { REGISTRY_TOKEN: 'inherited-token', DB_PASSWORD: 'inherited-pw' })
    expect(step).not.toHaveProperty('REGISTRY_TOKEN')
    expect(step).not.toHaveProperty('DB_PASSWORD')
    expect(JSON.stringify(step)).not.toMatch(/inherited|file-pw/)
  }, 45_000)

  it('gives a step only the secrets deploy.secretEnv names', async () => {
    const { step, log } = await deployed({ restart: false, secretEnv: ['REGISTRY_TOKEN'] })
    expect(step.REGISTRY_TOKEN).toBe('token-value')
    expect(step).not.toHaveProperty('DB_PASSWORD')
    expect(log).toMatch(/the steps run without DB_PASSWORD —/)
  }, 45_000)

  it('withholds a secret declared while the deploy runs, and one undeclared meanwhile', async () => {
    const harness = await makeSupervisor([])
    const file = (name: string): string => path.join(harness.dir, name)
    const js = (code: string) => ({ command: process.execPath, args: ['-e', code] })
    const envFile = file('app.env')
    fs.writeFileSync(envFile, 'EARLY=early-value\n')
    harness.store.addServer({
      id: 'app',
      command: process.execPath,
      port: null,
      envFile,
      secretEnv: ['EARLY'],
      deploy: {
        steps: [
          js(`const fs = require("node:fs"); fs.writeFileSync(${JSON.stringify(file('one'))}, ""); setInterval(() => fs.existsSync(${JSON.stringify(file('go'))}) && process.exit(0), 20)`),
          js(`require("node:fs").writeFileSync(${JSON.stringify(file('two'))}, JSON.stringify([process.env.EARLY, process.env.LATE]))`),
        ],
      },
    } as never)

    const deploying = harness.supervisor.deploy('app')
    await waitFor(() => fs.existsSync(file('one')))
    harness.store.updateServer('app', { secretEnv: ['LATE'] })
    harness.secrets.setServerEnv('app', { LATE: 'late-value' })
    fs.writeFileSync(file('go'), '')
    expect(await deploying).toMatchObject({ ok: true })

    expect(JSON.parse(fs.readFileSync(file('two'), 'utf8'))).toEqual([null, null])
    const log = harness.supervisor.logLines('app').map(line => line.text).filter(text => text.includes('run without'))
    expect(log).toEqual([expect.stringContaining('without EARLY —'), expect.stringContaining('without LATE —')])
  }, 45_000)
})

describe('what a deploy says about its restart', () => {
  const entry = (extra: Record<string, unknown> = {}): never => ({
    id: 'app',
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    port: null,
    restart: { enabled: false },
    health: { enabled: false },
    ...extra,
    deploy: { steps: [{ command: process.execPath, args: ['-e', ''] }], ...extra.deploy as object },
  }) as never

  it('names the run it started, and a restart that was not wanted', async () => {
    const { supervisor, store } = await makeSupervisor([])
    store.addServer(entry())
    expect(await supervisor.deploy('app'), 'it was not running').toEqual({ ok: true, restart: { outcome: 'skipped' } })

    await supervisor.start('app')
    const result = await supervisor.deploy('app')
    expect(result).toEqual({ ok: true, restart: { outcome: 'started', startedAt: view(supervisor, 'app').startedAt } })
  }, 45_000)

  it('reports a refused restart, while the deploy itself stays a success everywhere it is recorded', async () => {
    const harness = await makeSupervisor([])
    const { supervisor, store, history, dir } = harness
    const cwd = path.join(dir, 'release')
    fs.mkdirSync(cwd)
    store.addServer(entry({ cwd, deploy: { steps: [{ command: process.execPath, args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(path.join(dir, 'ran'))}, "")`], cwd: dir }] } }))
    store.addServer({ id: 'db', command: process.execPath, enabled: false } as never)
    await supervisor.start('app')
    await waitForStatus(supervisor, 'app', 'running')
    store.updateServer('app', { dependsOn: ['db'] })

    const result = await supervisor.deploy('app')
    expect(result).toEqual({ ok: true, restart: { outcome: 'refused', error: expect.stringContaining('dependency "db"') } })
    expect(view(supervisor, 'app').deploy).toMatchObject({ lastOutcome: 'ok' })
    expect(view(supervisor, 'app').deploy).not.toHaveProperty('lastError')
    expect(history.all().filter(event => event.type === 'deploy').map(event => event.outcome)).toEqual(['ok'])
  }, 45_000)
})

describe('a deploy that a stop interrupts', () => {
  it('records and reports it as stopped, not as failed', async () => {
    const harness = await makeSupervisor([])
    harness.store.addServer({
      id: 'app',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
      deploy: {
        steps: [{ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'], timeoutMs: 25_000 }],
        restart: false,
      },
    } as never)
    await harness.supervisor.start('app')
    await waitForStatus(harness.supervisor, 'app', 'running')

    const deploying = harness.supervisor.deploy('app')
    await waitFor(() => view(harness.supervisor, 'app').deploy?.running === true, 10_000)
    await harness.supervisor.stop('app')
    const result = await deploying

    expect(result.ok).toBe(false)
    expect(result.error, 'the sentence says it was stopped').toMatch(/stopped/i)
    expect(result.error).not.toMatch(/timed out|exit code/)
  }, 45_000)
})
