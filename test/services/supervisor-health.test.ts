import net from 'node:net'
import process from 'node:process'
import { aroundEach, describe, expect, it, vi } from 'vitest'
import { freePort, makeSupervisor, portAccepts, view, waitFor, waitForStatus, withSupervisorScope } from '../support/supervisor-harness'

aroundEach(withSupervisorScope)

describe.concurrent('the health restart budget', () => {
  it('stops a permanently unhealthy entry, and says why, instead of restarting it forever', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'sick',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 200, startTimeoutMs: 5000 },
      restart: { enabled: true, maxRetries: 2, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
    }])

    await harness.supervisor.start('sick')
    await waitFor(() => view(harness.supervisor, 'sick').status === 'stopped' && view(harness.supervisor, 'sick').lastError !== null, 45000)

    const givenUp = view(harness.supervisor, 'sick')
    expect(givenUp.lastError).toContain('health restarts')
    expect(givenUp.pid, 'a stopped entry must have no pid').toBeNull()
    expect(givenUp.status).toBe('stopped')
    expect(await portAccepts(port), 'the stopped entry must have released its port').toBe(false)
    expect(givenUp.history.forcedRestarts).toBeLessThanOrEqual(2)
  })

  it('does not restart a health-failing entry at all when restarts are disabled', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'sick',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 200, startTimeoutMs: 5000 },
      restart: { enabled: false, maxRetries: 3, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
    }])

    await harness.supervisor.start('sick')
    await waitFor(() => view(harness.supervisor, 'sick').status === 'stopped' && view(harness.supervisor, 'sick').lastError !== null, 30000)
    expect(view(harness.supervisor, 'sick').pid).toBeNull()
    expect(view(harness.supervisor, 'sick').history.forcedRestarts).toBe(0)
  })
})

describe.concurrent('health of a dead entry', () => {
  it('does not keep a healthy verdict after the process is gone', async () => {
    const port = await freePort()
    const stranger = net.createServer()
    await new Promise<void>(resolve => stranger.listen(port, '127.0.0.1', () => resolve()))

    const harness = await makeSupervisor([{
      id: 'clash',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1"); setInterval(()=>{},1000)'],
      env: { PORT: '{port}' },
      port,
      onPortConflict: 'warn',
      health: { intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 3, forceRestartAfterMs: 0, startTimeoutMs: 3000 },
      restart: { maxRetries: 0, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
    }])

    try {
      await harness.supervisor.start('clash')
      await waitFor(() => view(harness.supervisor, 'clash').status === 'crashed', 20000)
      const dead = view(harness.supervisor, 'clash')
      expect(dead.pid).toBeNull()
      expect(dead.health, `a dead entry must not report healthy — got ${JSON.stringify({ status: dead.status, health: dead.health })}`).not.toBe('healthy')
    }
    finally {
      await new Promise<void>(resolve => stranger.close(() => resolve()))
    }
  })
})

describe.concurrent('dependsOn readiness', () => {
  it('starts both sides of a dependsOn cycle without waiting out a timeout', async () => {
    const worker = (id: string, dependsOn: string[]): Record<string, unknown> => ({
      id,
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      dependsOn,
      health: { enabled: false, startTimeoutMs: 15000 },
      restart: { enabled: false },
    })
    const { supervisor } = await makeSupervisor([worker('a', ['b']), worker('b', ['a'])])

    const began = Date.now()
    expect((await supervisor.start('a')).ok).toBe(true)
    await waitFor(() => view(supervisor, 'a').status === 'running' && view(supervisor, 'b').status === 'running', 20000)
    expect(Date.now() - began).toBeLessThan(8000)
  }, 30000)

  it('does not start the dependent until the dependency is accepting connections', async () => {
    const slowPort = await freePort()
    const needsPort = await freePort()
    const harness = await makeSupervisor([
      {
        id: 'slow',
        command: process.execPath,
        // Takes a full second to bind, so "spawned" and "serving" are far apart.
        args: ['-e', 'setTimeout(()=>require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1"),1000); setInterval(()=>{},1000)'],
        env: { PORT: '{port}' },
        port: slowPort,
        health: { intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 3, forceRestartAfterMs: 0, startTimeoutMs: 15000 },
        restart: { maxRetries: 0, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      },
      {
        id: 'needs',
        command: process.execPath,
        args: ['-e', 'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")'],
        env: { PORT: '{port}' },
        port: needsPort,
        dependsOn: ['slow'],
        health: { intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 3, forceRestartAfterMs: 0, startTimeoutMs: 15000 },
        restart: { maxRetries: 0, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      },
    ])

    await harness.supervisor.startAll()
    await waitFor(() => harness.supervisor.views().every(view => view.status === 'running'), 25000)

    const slowLines = harness.supervisor.logLines('slow', 50).map(line => line.text)
    const slowReady = slowLines.find(text => text.includes('accepting connections'))
    expect(slowReady, `slow log was: ${JSON.stringify(slowLines)}`).toBeDefined()
    const slowStart = view(harness.supervisor, 'slow').startedAt ?? 0
    const needsStart = view(harness.supervisor, 'needs').startedAt ?? 0
    expect(needsStart - slowStart).toBeGreaterThanOrEqual(900)
  })
})

describe.concurrent('http health and dependsOn', () => {
  it('does not treat a listening-but-failing dependency as ready', async () => {
    const dependsPort = await freePort()
    const brokenPort = await freePort()
    const harness = await makeSupervisor([
      {
        id: 'broken',
        command: process.execPath,
        args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
        env: { PORT: '{port}' },
        port: brokenPort,
        health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 0, startTimeoutMs: 3000 },
        restart: { maxRetries: 0, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      },
      {
        id: 'dependent',
        command: process.execPath,
        args: ['-e', 'setInterval(()=>{},1000)'],
        port: dependsPort,
        dependsOn: ['broken'],
        health: { mode: 'port', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 3, forceRestartAfterMs: 0, startTimeoutMs: 3000 },
        restart: { maxRetries: 0, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      },
    ])

    await harness.supervisor.startAll()
    await waitFor(() => harness.supervisor.views().every(entry => entry.status === 'running'), 20000)

    const lines = harness.supervisor.logLines('dependent', 50).map(line => line.text)
    expect(lines.some(text => text.includes('starting anyway')), `dependent log: ${JSON.stringify(lines)}`).toBe(true)
    expect(harness.supervisor.views().find(entry => entry.id === 'broken')?.health).toBe('unhealthy')
  })
})

describe.concurrent('stopping a dependency', () => {
  it('names the dependents left running, and stays quiet when there are none', async () => {
    const harness = await makeSupervisor([
      { id: 'db', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] },
      { id: 'app', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], dependsOn: ['db'] },
    ])

    await harness.supervisor.startAll()
    const started = await waitFor(() => harness.supervisor.views().filter(view => view.status === 'running').length === 2)
    expect(started, 'both servers must be running for this to prove anything').toBe(true)

    expect(await harness.supervisor.stop('db')).toEqual({ ok: true, dependents: ['app'] })

    const lines = harness.supervisor.logLines('db', 50).map(line => line.text)
    expect(lines.some(text => text.includes('still running and depending on this: app')), `log was: ${JSON.stringify(lines.slice(-6))}`).toBe(true)

    const alone = await makeSupervisor([{ id: 'solo', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }])
    await alone.supervisor.startAll()
    await waitFor(() => alone.supervisor.views()[0]?.status === 'running')
    expect(await alone.supervisor.stop('solo')).toEqual({ ok: true })
    const soloLines = alone.supervisor.logLines('solo', 50).map(line => line.text)
    expect(soloLines.some(text => text.includes('still running and depending on this'))).toBe(false)
  })
})

describe.concurrent('the health budget and the recovery it announces', () => {
  it('does not announce a restart as served when http mode has not probed yet', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'liar',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { mode: 'http', intervalMs: 2000, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 0, startTimeoutMs: 5000 },
      restart: { enabled: true, maxRetries: 2, baseDelayMs: 50, factor: 1, maxDelayMs: 50, resetAfterMs: 60000 },
    }])

    await harness.supervisor.start('liar')
    await waitFor(() => view(harness.supervisor, 'liar').health === 'unhealthy', 15000)

    const entry = harness.supervisor as unknown as { entries: Map<string, { pendingRestart: unknown }> }
    const e = entry.entries.get('liar')!
    e.pendingRestart = { cause: 'the test forced one' }
    const notify = vi.spyOn(harness.supervisor as unknown as { notify: () => void }, 'notify')
    await harness.supervisor.restart('liar')
    await waitFor(() => view(harness.supervisor, 'liar').health === 'unhealthy', 15000)

    const announced = notify.mock.calls.some(call => (call as unknown as [string, string])[1] === 'restart-ok')
    expect(announced, 'a server answering 500 was announced as serving again').toBe(false)
  }, 60000)

  it('does not refill the budget after one healthy probe', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'flaky',
      command: process.execPath,
      args: ['-e', 'let n=0;require("node:http").createServer((q,s)=>{n++;s.statusCode=n===1?200:500;s.end("x")}).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 400, startTimeoutMs: 5000 },
      restart: { enabled: true, maxRetries: 2, baseDelayMs: 30, factor: 1, maxDelayMs: 30, resetAfterMs: 600000 },
    }])

    const res = await harness.supervisor.start('flaky')
    expect(res.ok, `the fixture must actually start: ${res.error ?? ''}`).toBe(true)
    const stopped = (): boolean =>
      harness.supervisor.views().some(entry => entry.id === 'flaky' && (entry.status === 'stopped' || entry.status === 'crashed'))
    await waitFor(stopped, 45000)
    const finished = harness.supervisor.views().find(entry => entry.id === 'flaky')
    expect(finished, 'the entry must have reached a settled state').toBeDefined()
    expect(finished!.history.forcedRestarts).toBeLessThanOrEqual(3)
  }, 60000)
})

/** The flag is seeded, not produced by a real give-up: that sequence races the probe against the restart timer. */
describe.concurrent('the give-up flag does not outlive the give-up', () => {
  it('is cleared by a manual start', async () => {
    const harness = await makeSupervisor([{ id: 'sick', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }])

    const entries = (harness.supervisor as unknown as { entries: Map<string, { status: string, lastError: string | null, stoppedByPanel: boolean }> }).entries
    const entry = entries.get('sick')!
    entry.status = 'stopped'
    entry.stoppedByPanel = true
    entry.lastError = 'stopped after 1 health restarts'
    expect(view(harness.supervisor, 'sick').stoppedByPanel, 'the fixture must start from a give-up').toBe(true)

    await harness.supervisor.start('sick')
    await waitFor(() => harness.supervisor.views().some(candidate => candidate.id === 'sick' && candidate.status === 'running'), 30000)
    expect(view(harness.supervisor, 'sick').stoppedByPanel, 'a start someone asked for ends the give-up').toBeUndefined()
  }, 60000)
})

describe.concurrent('an entry the panel stopped', () => {
  it('reports stoppedByPanel for a give-up, and not for a stop someone asked for', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'sick',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 400, startTimeoutMs: 5000 },
      restart: { enabled: true, maxRetries: 1, baseDelayMs: 30, factor: 1, maxDelayMs: 30, resetAfterMs: 600000 },
    }])

    await harness.supervisor.start('sick')
    await waitFor(() => view(harness.supervisor, 'sick').status === 'stopped', 45000)
    const givenUp = view(harness.supervisor, 'sick')
    expect(givenUp.stoppedByPanel, 'the panel must say it was the one that stopped it').toBe(true)

    const other = await makeSupervisor([{ id: 'fine', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }])
    await other.supervisor.start('fine')
    await other.supervisor.stop('fine')
    expect(view(other.supervisor, 'fine').stoppedByPanel).toBeUndefined()
  }, 60000)
})

describe.concurrent('an explicit stop clears the health sequence it ends', () => {
  it('forgets when the entry became unhealthy', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'sickly',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 0, startTimeoutMs: 5000 },
    }])

    const res = await harness.supervisor.start('sickly')
    expect(res.ok, `the fixture must actually start: ${res.error ?? ''}`).toBe(true)
    await waitFor(() => view(harness.supervisor, 'sickly').health === 'unhealthy', 20000)
    // Asserted first: a fixture that never went unhealthy would pass on a timestamp that was never set.
    expect(view(harness.supervisor, 'sickly').unhealthySince, 'the fixture never became unhealthy').not.toBeNull()

    await harness.supervisor.stop('sickly')

    const stopped = view(harness.supervisor, 'sickly')
    expect(stopped.status).toBe('stopped')
    expect(stopped.health).toBe('unknown')
    expect(stopped.unhealthySince, 'a stopped entry still claims how long it has been unhealthy').toBeNull()
  }, 60000)

  it('says "disabled" rather than "unknown" when the probe is switched off', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'unprobed',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { enabled: false },
    }])

    const res = await harness.supervisor.start('unprobed')
    expect(res.ok, `the fixture must actually start: ${res.error ?? ''}`).toBe(true)
    await harness.supervisor.stop('unprobed')
    expect(view(harness.supervisor, 'unprobed').health).toBe('disabled')
  }, 60000)
})

describe.concurrent('an exit clears the health streak of the process it ends', () => {
  it('forgets when the entry became unhealthy when the process exits', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([{
      id: 'sickly',
      command: process.execPath,
      args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 0, startTimeoutMs: 5000 },
      restart: { enabled: false, maxRetries: 0, baseDelayMs: 50, factor: 1, maxDelayMs: 50, resetAfterMs: 600000 },
    }])

    const res = await harness.supervisor.start('sickly')
    expect(res.ok, `the fixture must actually start: ${res.error ?? ''}`).toBe(true)
    await waitFor(() => view(harness.supervisor, 'sickly').unhealthySince !== null, 20000)
    // Asserted, not assumed: a fixture that never went unhealthy cannot prove the clearing.
    expect(view(harness.supervisor, 'sickly').health).toBe('unhealthy')

    // The exit is driven here, not by a timer in the child: a fixed delay races the first probe on slow hosts.
    const pid = view(harness.supervisor, 'sickly').pid
    expect(pid, 'the fixture must be running for its exit to be driven').not.toBeNull()
    process.kill(pid!, 'SIGTERM')

    await waitForStatus(harness.supervisor, 'sickly', 'crashed')
    const crashed = view(harness.supervisor, 'sickly')
    expect(crashed.health, 'a crashed entry is not being probed').toBe('unknown')
    expect(crashed.unhealthySince, 'a crashed entry still claims how long it has been unhealthy').toBeNull()
  }, 60000)
})

describe.concurrent('a portless entry waits for its process to exist', () => {
  it('never publishes running for a command that cannot start', async () => {
    const harness = await makeSupervisor([{
      id: 'ghost',
      // Nothing resolves this: `spawn` fails asynchronously with `ENOENT`.
      command: 'hh-no-such-program-anywhere',
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    }])

    const seen: string[] = []
    harness.hub.subscribe('default/ghost', (message) => {
      if (message.type === 'server')
        seen.push(message.server.status)
    })

    await harness.supervisor.start('ghost')
    await waitForStatus(harness.supervisor, 'ghost', 'crashed')

    // Asserted on the published frames, not the final view: the defect was transient.
    expect(seen, `frames were ${seen.join(' → ')}`).not.toContain('running')
    expect(seen).toContain('starting')
    expect(view(harness.supervisor, 'ghost').lastError).toMatch(/ENOENT|not found|no such file/i)
  }, 30000)

  it('publishes running once the process is really there', async () => {
    const harness = await makeSupervisor([{
      id: 'worker',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    }])

    const running: Array<{ pid: number | null }> = []
    harness.hub.subscribe('default/worker', (message) => {
      if (message.type === 'server' && message.server.status === 'running')
        running.push({ pid: message.server.pid })
    })

    const started = await harness.supervisor.start('worker')
    expect(started.ok, `the fixture must start: ${started.error ?? ''}`).toBe(true)
    await waitForStatus(harness.supervisor, 'worker', 'running')
    await harness.supervisor.stop('worker')

    expect(running.length, 'the transition must be published').toBeGreaterThan(0)
    expect(running.every(frame => typeof frame.pid === 'number')).toBe(true)
  }, 30000)
})

describe.concurrent('a dependency that could not start', () => {
  const worker = (id: string, extra: Record<string, unknown> = {}): Record<string, unknown> => ({
    id,
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    port: null,
    restart: { enabled: false },
    health: { enabled: false },
    ...extra,
  })

  it('keeps a running service up when its dependency disappears before a batch restart', async () => {
    const { supervisor } = await makeSupervisor([worker('db'), worker('app', { dependsOn: ['db'] })])
    await supervisor.start('app')
    const pid = view(supervisor, 'app').pid
    expect(pid).toBeTypeOf('number')
    await supervisor.stop('db')
    expect(await supervisor.restart('app', { requireRunningDependencies: true })).toMatchObject({ ok: false })
    expect(view(supervisor, 'app').pid).toBe(pid)
  })

  it('does not start a missing dependency behind a bulk operation', async () => {
    const { supervisor } = await makeSupervisor([worker('db'), worker('app', { dependsOn: ['db'] })])
    for (const action of ['start', 'restart'] as const) {
      const result = await supervisor[action]('app', { requireRunningDependencies: true })
      expect(result.reason).toBe('dependency-failed')
      expect(view(supervisor, 'db').pid).toBeNull()
    }
  })

  it('refuses the dependent, naming the dependency', async () => {
    const harness = await makeSupervisor([
      worker('db', { enabled: false }),
      worker('app', { dependsOn: ['db'] }),
    ])

    const started = await harness.supervisor.start('app')
    expect(started.ok, 'the dependency cannot start, so neither can this').toBe(false)
    expect(started.reason).toBe('dependency-failed')
    expect(started.error).toContain('db')

    expect(view(harness.supervisor, 'app').status).not.toBe('running')
    expect(view(harness.supervisor, 'app').pid).toBeNull()
  })

  it('leaves a running but unhealthy dependency to start anyway', async () => {
    const brokenPort = await freePort()
    const harness = await makeSupervisor([
      {
        id: 'sickly',
        command: process.execPath,
        args: ['-e', 'require("node:http").createServer((q,s)=>{s.statusCode=500;s.end("no")}).listen(Number(process.env.PORT),"127.0.0.1")'],
        env: { PORT: '{port}' },
        port: brokenPort,
        health: { mode: 'http', intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 0, startTimeoutMs: 2000 },
        restart: { maxRetries: 0, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      },
      worker('app', { dependsOn: ['sickly'] }),
    ])

    const started = await harness.supervisor.start('app')
    expect(started.ok, `an unhealthy dependency is still up: ${started.error ?? ''}`).toBe(true)
    await waitForStatus(harness.supervisor, 'app', 'running')
  }, 30000)
})
