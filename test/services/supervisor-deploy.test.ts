import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { aroundEach, describe, expect, it } from 'vitest'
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
  it('carries env, envFile and a declared secret', async () => {
    const harness = await makeSupervisor([])
    const out = path.join(harness.dir, 'env.json')
    harness.secrets.setServerEnv('app', { REGISTRY_TOKEN: 'from-secret' })
    const envFile = path.join(harness.dir, 'app.env')
    fs.writeFileSync(envFile, 'FROM_FILE=from-file\n')

    harness.store.addServer({
      id: 'app',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
      env: { PLAIN: 'from-config' },
      envFile,
      secretEnv: ['REGISTRY_TOKEN'],
      deploy: {
        steps: [{
          command: process.execPath,
          args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(out)}, JSON.stringify({ plain: process.env.PLAIN, file: process.env.FROM_FILE, secret: process.env.REGISTRY_TOKEN }))`],
        }],
        restart: false,
      },
    } as never)

    const result = await harness.supervisor.deploy('app')
    expect(result.ok, result.error).toBe(true)
    const seen = JSON.parse(fs.readFileSync(out, 'utf8')) as Record<string, string | undefined>
    expect(seen.plain, 'the tracked env').toBe('from-config')
    expect(seen.file, 'envFile is part of the entry\'s environment').toBe('from-file')
    expect(seen.secret, 'and so is a declared secret').toBe('from-secret')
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
