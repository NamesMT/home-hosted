import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { aroundEach, describe, expect, it, vi } from 'vitest'
import { projectDir } from '#src/helpers/paths'
import { entryStatePath, readEntryState, writeEntryState } from '#src/providers/entry-state'
import { buildControlView, buildWorkspaceView } from '#src/services/state'
import { outputFiles } from '#src/services/supervisor/output'
import { stopOrphanProcess } from '#src/services/supervisor/records'
import { needsAttention } from '#src/shared/server-attention'
import { freePort, httpServerConfig, isAlive, makeSupervisor, onCleanup, portAccepts, scratchDir, trackChild, view, waitFor, waitForStatus, withSupervisorScope } from '../support/supervisor-harness'

aroundEach(withSupervisorScope)

describe.concurrent('supervisor', () => {
  // Start the multi-tick check first so other cases run during its sample interval.
  it('keeps publishing state for an idle server, so the charts get samples', async () => {
    const harness = await makeSupervisor([{
      id: 'idle',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      health: { enabled: false },
    }])
    const { supervisor } = harness

    await supervisor.start('idle')
    await waitForStatus(supervisor, 'idle', 'running')
    const signalsAtStart = harness.stateChanges()

    const sampledAt: number[] = []
    // Resources are sampled every 5 s, and reading them is slow on a busy Windows runner; two distinct
    // samples prove they keep moving.
    const deadline = Date.now() + 45_000
    while (new Set(sampledAt.filter(value => value > 0)).size < 2 && Date.now() < deadline) {
      sampledAt.push(view(supervisor, 'idle').resources?.sampledAt ?? 0)
      await new Promise(resolve => setTimeout(resolve, 200))
    }

    const distinct = new Set(sampledAt.filter(value => value > 0))
    expect(distinct.size).toBeGreaterThanOrEqual(2)
    expect(harness.stateChanges()).toBeGreaterThan(signalsAtStart)
    expect(view(supervisor, 'idle').status).toBe('running')
    expect(view(supervisor, 'idle').health).toBe('disabled')
  }, 60_000)

  it('detaches from the store when disposed', async () => {
    const harness = await makeSupervisor([])
    const { supervisor, store } = harness

    const attached = store.listenerCount
    expect(attached).toBeGreaterThan(0)

    await supervisor.dispose()
    expect(store.listenerCount).toBe(attached - 1)
  })

  it('starts a configured server, reports it running, then stops it and frees the port', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port)])

    const result = await supervisor.start('web')
    expect(result.ok, `start failed: ${result.error}`).toBe(true)

    await waitForStatus(supervisor, 'web', 'running')
    expect(await portAccepts(port)).toBe(true)
    expect(view(supervisor, 'web').pid).toBeGreaterThan(0)
    expect(view(supervisor, 'web').url).toBe(`http://127.0.0.1:${port}`)
    expect(view(supervisor, 'web').portState).toBe('in-use')

    const pid = view(supervisor, 'web').pid!
    await supervisor.stop('web')

    expect(view(supervisor, 'web').status).toBe('stopped')
    expect(view(supervisor, 'web').pid).toBeNull()
    expect(view(supervisor, 'web').portState).not.toBe('in-use')
    await waitFor(() => !isAlive(pid))
    await waitFor(async () => !(await portAccepts(port)))
  })

  it('loads a staged dump once, even when start is called twice', async () => {
    const port = await freePort()
    const dir = await scratchDir('hh-load2-')
    const marker = path.join(dir, 'runs.txt')
    const dumpDir = await scratchDir('hh-dump2-')
    await fs.promises.writeFile(path.join(dumpDir, 'db.archive'), 'X')

    const { supervisor } = await makeSupervisor([{
      ...httpServerConfig(port),
      load: {
        command: process.execPath,
        args: ['-e', `require("node:fs").appendFileSync(${JSON.stringify(marker)}, "run\\n")`, '{dumpDir}'],
        timeoutMs: 10_000,
      },
    }])

    supervisor.stagePendingLoad('web', dumpDir)
    await Promise.all([supervisor.start('web'), supervisor.start('web')])
    await waitFor(() => fs.existsSync(marker), 15_000)
    await new Promise(resolve => setTimeout(resolve, 1500))

    const runs = fs.readFileSync(marker, 'utf8').trim().split('\n').length
    expect(runs, 'the dump must load exactly once').toBe(1)
  })

  it('loads a dump staged while the entry is already running', async () => {
    const port = await freePort()
    const dir = await scratchDir('hh-load4-')
    const marker = path.join(dir, 'loaded.txt')
    const dumpDir = await scratchDir('hh-dump4-')
    await fs.promises.writeFile(path.join(dumpDir, 'db.archive'), 'LATE')

    const { supervisor } = await makeSupervisor([{
      ...httpServerConfig(port),
      load: {
        command: process.execPath,
        args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(marker)}, require("node:fs").readFileSync(process.argv[1] + "/db.archive", "utf8"))`, '{dumpDir}'],
        timeoutMs: 10_000,
      },
    }])

    await supervisor.start('web')
    await waitForStatus(supervisor, 'web', 'running')
    supervisor.stagePendingLoad('web', dumpDir)

    await waitFor(() => fs.existsSync(marker), 15_000)
    expect(fs.readFileSync(marker, 'utf8')).toBe('LATE')
  })

  it('drops a staged dump when the entry has no load hook', async () => {
    const port = await freePort()
    const dumpDir = await scratchDir('hh-dump3-')
    const { supervisor } = await makeSupervisor([httpServerConfig(port)])

    supervisor.stagePendingLoad('web', dumpDir)
    await supervisor.start('web')
    await waitFor(() => supervisor.logLines('web').some(entry => entry.text.includes('load:')), 10_000)
    await new Promise(resolve => setTimeout(resolve, 500))

    const staged = supervisor.logLines('web').filter(entry => entry.text.includes('a restored dump is waiting')).length
    expect(staged, 'the pending load must be cleared once it is known it cannot run').toBe(1)
  })

  it('keeps a staged dump when the entry stops before it is ready', async () => {
    const port = await freePort()
    const marker = path.join(await scratchDir('hh-load5-'), 'loaded.txt')
    const dumpDir = await scratchDir('hh-dump5-')
    const { supervisor } = await makeSupervisor([{
      ...httpServerConfig(port),
      // Binds only after 2 s, so the stop lands while the load is still waiting.
      args: ['-e', 'setTimeout(()=>require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1"),2000)'],
      load: {
        command: process.execPath,
        args: ['-e', `require("node:fs").appendFileSync(${JSON.stringify(marker)}, "run\\n")`, '{dumpDir}'],
        timeoutMs: 10_000,
      },
    }])

    supervisor.stagePendingLoad('web', dumpDir)
    await supervisor.start('web')
    await new Promise(resolve => setTimeout(resolve, 300))
    await supervisor.stop('web')
    await waitFor(() => supervisor.logLines('web').some(line => line.text.includes('waits for the next start')), 10_000)
    expect(fs.existsSync(marker), 'no load may run against a stopped server').toBe(false)

    await supervisor.start('web')
    await waitFor(() => fs.existsSync(marker), 15_000)
    expect(fs.readFileSync(marker, 'utf8').trim().split('\n')).toHaveLength(1)
  })

  it('runs a staged load once the entry is up, and clears it', async () => {
    const port = await freePort()
    const marker = path.join(await scratchDir('hh-load-'), 'loaded.txt')
    const dumpDir = await scratchDir('hh-dump-')
    await fs.promises.writeFile(path.join(dumpDir, 'db.archive'), 'FROM-DUMP')

    const { supervisor } = await makeSupervisor([{
      ...httpServerConfig(port),
      load: {
        command: process.execPath,
        args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(marker)}, require("node:fs").readFileSync(process.argv[1] + "/db.archive", "utf8"))`, '{dumpDir}'],
        timeoutMs: 10_000,
      },
    }])

    supervisor.stagePendingLoad('web', dumpDir)
    expect(view(supervisor, 'web').status).toBe('stopped')

    await supervisor.start('web')
    await waitFor(() => fs.existsSync(marker), 15_000)
    expect(fs.readFileSync(marker, 'utf8')).toBe('FROM-DUMP')

    await waitFor(() => supervisor.logLines('web').some(entry => entry.text.includes('load: the restored dump was applied')), 15_000)
  })

  it('defers a crash retry until maintenance ends and preserves the retry budget', async () => {
    const { supervisor, notifications } = await makeSupervisor([{
      id: 'boom',
      command: process.execPath,
      args: ['-e', 'process.exit(3)'],
      restart: { maxRetries: 1, baseDelayMs: 50 },
      health: { enabled: false },
    }])
    const until = Date.now() + 60_000
    notifications.snooze('boom', until, true)
    await supervisor.start('boom')
    await waitFor(() => view(supervisor, 'boom').nextRetryAt === until)
    expect(view(supervisor, 'boom')).toMatchObject({ status: 'backoff', recoveryPaused: true, restarts: 1 })
    notifications.resume('boom')
    await waitForStatus(supervisor, 'boom', 'crashed')
    expect(view(supervisor, 'boom').recoveryPaused).toBeUndefined()
  })

  it('clears the previous exit code when the next launch cannot open its output', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([{
      id: 'boom',
      command: process.execPath,
      args: ['-e', 'process.exit(3)'],
      restart: { enabled: false },
      health: { enabled: false },
    }])
    await supervisor.start('boom')
    await waitFor(() => view(supervisor, 'boom').exitCode === 3)
    const { stdout } = outputFiles(nannyDir, 'boom')
    fs.rmSync(stdout, { force: true })
    fs.mkdirSync(stdout)
    expect(await supervisor.start('boom')).toMatchObject({ ok: false })
    expect(view(supervisor, 'boom')).toMatchObject({ status: 'crashed', exitCode: null, exitSignal: null })
  })

  it('restarts a crashed server with exponential backoff and gives up after maxRetries', async () => {
    const { supervisor } = await makeSupervisor([{
      id: 'boom',
      command: process.execPath,
      args: ['-e', 'process.exit(3)'],
      restart: { maxRetries: 2, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      health: { enabled: false },
    }])

    await supervisor.start('boom')
    await waitFor(() => view(supervisor, 'boom').status === 'crashed')

    const crashed = view(supervisor, 'boom')
    expect(crashed.restarts).toBe(2)
    expect(crashed.exitCode).toBe(3)
    expect(crashed.lastError).toContain('gave up after 2 retries')

    const lines = supervisor.logLines('boom').map(entry => entry.text)
    expect(lines.some(text => text.includes('restart 1/2 in 50ms'))).toBe(true)
    expect(lines.some(text => text.includes('restart 2/2 in 100ms'))).toBe(true)
  })

  it('puts the failed run\'s last stderr lines beside a crash, and drops them once it runs again', async () => {
    const { supervisor } = await makeSupervisor([{
      id: 'boom',
      command: process.execPath,
      // A thrown error: Node's message sits above a stack longer than any short window.
      args: ['-e', 'console.log("booting"); throw new Error("boom: missing env DATABASE_URL")'],
      restart: { maxRetries: 0 },
      health: { enabled: false },
    }])

    await supervisor.start('boom')
    await waitFor(() => view(supervisor, 'boom').status === 'crashed')
    const crashed = view(supervisor, 'boom')
    expect(crashed.lastError).toContain('code 1')
    expect(crashed.lastStderr?.at(-1)).toBe('Error: boom: missing env DATABASE_URL')
    expect(crashed.lastStderr?.some(line => line.startsWith('    at ')), 'stack frames crowd out the cause').toBe(false)

    await supervisor.stop('boom')
    expect(view(supervisor, 'boom').lastStderr, 'a stopped entry carries no crash cause').toBeUndefined()
  })

  /** Pins why no series carrying this budget may end in `_total`: an operator's start makes it fall. */
  it('resets the crash-sequence budget when a start someone asked for ends the sequence', async () => {
    const { supervisor } = await makeSupervisor([{
      id: 'boom',
      command: process.execPath,
      args: ['-e', 'process.exit(3)'],
      restart: { maxRetries: 2, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      health: { enabled: false },
    }])

    await supervisor.start('boom')
    await waitFor(() => view(supervisor, 'boom').status === 'crashed')
    expect(view(supervisor, 'boom').restarts, 'the crash sequence spent its budget').toBe(2)

    await supervisor.start('boom', { actor: 'user' })
    expect(view(supervisor, 'boom').restarts, 'a start someone asked for begins a new sequence').toBe(0)
  })

  it('logs the placeholder, never the value it expands to', async () => {
    const secret = 'super-secret-token-value'
    // The token comes from the env file: an entry's own `env` is not used to expand its argv.
    const envFile = path.join(await scratchDir('hh-leaky-'), 'test.env')
    await fs.promises.writeFile(envFile, `LEAKY_TOKEN=${secret}\n`)
    const { supervisor, logDir, logFiles } = await makeSupervisor([{
      id: 'leaky',
      command: process.execPath,
      // eslint-disable-next-line no-template-curly-in-string -- the literal placeholder is the point
      args: ['-e', 'setTimeout(() => {}, 250)', '${LEAKY_TOKEN}'],
      envFile,
    }])

    await supervisor.start('leaky')
    await waitForStatus(supervisor, 'leaky', 'running')

    const lines = supervisor.logLines('leaky').map(entry => entry.text).join('\n')
    expect(lines, 'the expanded secret must never be logged').not.toContain(secret)

    // Lines are buffered, so flush before reading rather than racing the interval.
    logFiles.flush()
    const written = (fs.existsSync(logDir) ? fs.readdirSync(logDir) : []).map(name => path.join(logDir, name))
    expect(written.length, 'the entry should have written a log').toBeGreaterThan(0)
    for (const file of written) {
      const content = fs.readFileSync(file, 'utf8')
      expect(content, `${path.basename(file)} must not carry the secret`).not.toContain(secret)
    }

    await supervisor.dispose()
  })

  it('keeps the spawn error when a command cannot be started', async () => {
    const { supervisor } = await makeSupervisor([{
      id: 'missing',
      command: 'definitely-not-a-real-command-xyz',
      args: [],
      restart: { enabled: true, maxRetries: 1, baseDelayMs: 50, factor: 2 },
    }])

    await supervisor.start('missing')
    await waitForStatus(supervisor, 'missing', 'crashed')

    const error = view(supervisor, 'missing').lastError ?? ''
    expect(error).not.toContain('code null')
    expect(error).toMatch(/ENOENT|not found|no such file/i)
    expect(supervisor.logLines('missing').some(line => line.text.includes('did not start'))).toBe(true)
  })

  it('stops an already-stopped server without wedging it', async () => {
    const { supervisor } = await makeSupervisor([{
      id: 'web',
      command: process.execPath,
      args: ['-e', 'setTimeout(() => {}, 5000)'],
      health: { enabled: false },
    }])

    expect(view(supervisor, 'web').status).toBe('stopped')
    expect(await supervisor.stop('web')).toEqual({ ok: true })

    const started = await supervisor.start('web')
    expect(started.ok, `start failed: ${started.error}`).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')

    expect((await supervisor.restart('web')).ok).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')
  })

  it('does not restart when automatic restart is disabled', async () => {
    const { supervisor } = await makeSupervisor([{
      id: 'once',
      command: process.execPath,
      args: ['-e', 'process.exit(0)'],
      restart: { enabled: false },
      health: { enabled: false },
    }])

    await supervisor.start('once')
    await waitFor(() => view(supervisor, 'once').status === 'crashed')
    expect(view(supervisor, 'once').restarts).toBe(0)
    expect(view(supervisor, 'once').lastError).toContain('automatic restart disabled')
  })

  it('blocks a start when the port is already taken and onPortConflict is block', async () => {
    const port = await freePort()
    const squatter = net.createServer()
    await new Promise<void>(resolve => squatter.listen(port, '127.0.0.1', resolve))
    onCleanup(() => new Promise<void>(resolve => squatter.close(() => resolve())))

    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'block' })])
    const result = await supervisor.start('web')

    expect(result.ok).toBe(false)
    expect(result.error).toContain('already in use')
    expect(view(supervisor, 'web').status).toBe('conflict')
  })

  /** A separate process: listPortHolders ignores a listener inside the test process. */
  async function squatterOn(port: number): Promise<number> {
    const child = spawn(process.execPath, ['-e', 'require("node:net").createServer().listen(Number(process.env.PORT),"127.0.0.1")'], {
      env: { ...process.env, PORT: String(port) },
      stdio: 'ignore',
    })
    const pid = trackChild(child)

    const deadline = Date.now() + 10000
    while (Date.now() < deadline) {
      if (await portAccepts(port))
        return pid
      await new Promise(resolve => setTimeout(resolve, 50))
    }
    throw new Error(`the squatter never took port ${port}`)
  }

  it('frees a port held by a foreign process, and clears the conflict', async () => {
    const port = await freePort()
    const squatter = await squatterOn(port)
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'block' })])

    const blocked = await supervisor.start('web')
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toContain(`port ${port} is already in use`)
    expect(blocked.error).toContain(`pid ${squatter}`)
    expect(view(supervisor, 'web').status).toBe('conflict')

    const freed = await supervisor.freePort('web')
    expect(freed.ok).toBe(true)
    expect(freed.free).toBe(true)
    expect(freed.terminated).toContain(squatter)
    expect(freed.skipped).toEqual([])

    const after = view(supervisor, 'web')
    expect(after.status).toBe('stopped')
    expect(after.lastError).toBeNull()
    expect(after.portState).toBe('free')
    expect(supervisor.logLines('web').some(line => line.text.includes(`port ${port} is free`))).toBe(true)
  })

  it('refuses to kill a port held by a server this panel supervises', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([
      httpServerConfig(port, { id: 'owner' }),
      httpServerConfig(port, { id: 'twin', onPortConflict: 'block' }),
    ])

    await supervisor.start('owner')
    await waitForStatus(supervisor, 'owner', 'running')

    const result = await supervisor.freePort('twin')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('supervises')
    expect(result.skipped.length).toBeGreaterThan(0)
    expect(view(supervisor, 'owner').status).toBe('running')
  })

  it('kills a foreign holder when the policy says so, then starts', async () => {
    const port = await freePort()
    const squatter = await squatterOn(port)
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'kill' })])

    const result = await supervisor.start('web')
    expect(result.ok).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')

    await waitFor(() => !isAlive(squatter))
    expect(isAlive(squatter)).toBe(false)
    expect(supervisor.logLines('web').some(line => line.text.includes(`held by pid ${squatter}`) && line.text.includes('onPortConflict: kill'))).toBe(true)
  })

  it('will not kill a port held by a server this panel supervises, even under `kill`', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([
      httpServerConfig(port, { id: 'owner' }),
      httpServerConfig(port, { id: 'twin', onPortConflict: 'kill' }),
    ])

    await supervisor.start('owner')
    await waitForStatus(supervisor, 'owner', 'running')

    const blocked = await supervisor.start('twin')
    expect(blocked.ok).toBe(false)
    expect(blocked.error).toContain('which this panel supervises')
    expect(view(supervisor, 'owner').status).toBe('running')
    expect(view(supervisor, 'twin').status).toBe('conflict')
  })

  it('names the server that owns a supervised port holder', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([
      httpServerConfig(port, { id: 'owner' }),
      httpServerConfig(port, { id: 'twin' }),
    ])

    await supervisor.start('owner')
    await waitForStatus(supervisor, 'owner', 'running')

    const blocked = await supervisor.start('twin')
    expect(blocked.ok).toBe(false)
    expect(blocked.error, 'the sentence must name the entry to stop').toContain('/owner')
    expect(blocked.error).not.toContain('/twin')

    const freed = await supervisor.freePort('twin')
    expect(freed.ok).toBe(false)
    expect(freed.error, 'free-port says the same thing').toContain('/owner')
  })

  it('says so when there is nothing to free', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'block' })])

    const missing = await supervisor.freePort('nope')
    expect(missing.ok).toBe(false)
    expect(missing.error).toContain('unknown server')

    const idle = await supervisor.freePort('web')
    expect(idle.ok).toBe(false)
    expect(idle.error).toContain(`nothing is listening on port ${port}`)
  })

  /** Linux throws from spawn synchronously, macOS and Windows emit 'error', so this pins only the outcome. */
  it('reports a bootstrap that cannot spawn, and still starts the server', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, {
      bootstrap: { command: '', args: [], timeoutMs: 5000 },
    })])

    const result = await supervisor.start('web')
    expect(result.ok).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')

    const lines = supervisor.logLines('web').map(entry => entry.text)
    expect(lines.some(text => text.includes('bootstrap could not start') || text.includes('bootstrap failed'))).toBe(true)
    expect(view(supervisor, 'web').pid).not.toBeNull()
  })

  /** A bootstrap gives a controllable pause inside start: the window a stop can land in. */
  it('lets a stop that lands mid-start win, leaving no process behind', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, {
      // Long enough to land a stop inside it, short enough not to slow the suite.
      bootstrap: { command: process.execPath, args: ['-e', 'setTimeout(() => {}, 4000)'], timeoutMs: 8000 },
    })])

    // Not awaited: it is meant to still be in flight when the stop arrives.
    const starting = supervisor.start('web')
    // Wait until the entry is genuinely inside the start, or the stop lands before there is a race.
    await waitFor(() => view(supervisor, 'web').status === 'starting')

    const stopped = await supervisor.stop('web')
    expect(stopped.ok, 'a stop must be accepted while a start is in flight').toBe(true)

    const started = await starting
    expect(started.ok, 'a start overtaken by a stop must not report success').toBe(false)

    await waitFor(() => view(supervisor, 'web').status === 'stopped')
    const finalView = view(supervisor, 'web')
    expect(finalView.pid, 'the abandoned start left a process running').toBeNull()
    expect(await portAccepts(port), 'the abandoned start still bound the port').toBe(false)
  })

  it('survives a bootstrap command that is unusable, not only an empty one', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, {
      bootstrap: { command: 'node\0evil', args: [], timeoutMs: 5000 },
    })])

    const result = await supervisor.start('web')
    expect(result.ok).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')
    expect(view(supervisor, 'web').status).toBe('running')
  })

  it('does not mark a run-once bootstrap done when its program cannot be spawned', async () => {
    const port = await freePort()
    const { supervisor, nannyDir } = await makeSupervisor([httpServerConfig(port, {
      bootstrap: { command: 'hh-no-such-program-xyz', args: [], timeoutMs: 5000, runOnce: true },
    })])

    expect((await supervisor.start('web')).ok).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')
    expect(readEntryState(entryStatePath(nannyDir, 'web'))?.bootstrapDone ?? false).toBe(false)
  })

  it.skipIf(process.platform === 'win32')('a stop during the bootstrap kills its grandchildren too', async () => {
    const dir = await scratchDir('hh-boot-tree-')
    const pidFile = path.join(dir, 'grandchild.pid')
    onCleanup(() => {
      try {
        const pid = Number(fs.readFileSync(pidFile, 'utf8'))
        if (Number.isSafeInteger(pid) && pid > 1)
          process.kill(pid, 'SIGKILL')
      }
      catch {
      }
    })
    const { supervisor } = await makeSupervisor([{
      id: 'w',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      health: { enabled: false },
      restart: { enabled: false },
      bootstrap: { command: 'sh', args: ['-c', `sleep 30 & echo $! > ${pidFile}; wait`], timeoutMs: 20000, runOnce: false },
    }])

    const starting = supervisor.start('w')
    await waitFor(() => fs.existsSync(pidFile) && fs.readFileSync(pidFile, 'utf8').trim().length > 0)
    const grandchild = Number(fs.readFileSync(pidFile, 'utf8'))
    await supervisor.stop('w')
    await starting
    await waitFor(() => !isAlive(grandchild), 3000)
  })

  it('runs bootstrap once, streams its output, and then starts the server', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, {
      bootstrap: {
        command: process.execPath,
        args: ['-e', 'console.log("bootstrapped")'],
        timeoutMs: 10000,
      },
    })])

    await supervisor.start('web')
    await waitFor(() => view(supervisor, 'web').status === 'running')

    const lines = supervisor.logLines('web').map(entry => entry.text)
    expect(lines.some(text => text.includes('bootstrap: '))).toBe(true)
    expect(lines.some(text => text.includes('[bootstrap] bootstrapped'))).toBe(true)

    await supervisor.restart('web')
    await waitFor(() => view(supervisor, 'web').status === 'running')
    const afterRestart = supervisor.logLines('web').filter(entry => entry.text.includes('[bootstrap]'))
    expect(afterRestart).toHaveLength(1)
  })

  it('keeps a bootstrap\'s stdout and stderr partial lines apart', async () => {
    const port = await freePort()
    const script = [
      'const wait = ms => new Promise(resolve => setTimeout(resolve, ms))',
      ';(async () => {',
      '  process.stdout.write("out-"); await wait(100)',
      '  process.stderr.write("err-"); await wait(100)',
      '  process.stdout.write("A\\n"); await wait(100)',
      '  process.stderr.write("B\\n"); await wait(100)',
      '  process.stdout.write("tail-without-newline")',
      '})()',
    ].join('\n')
    const { supervisor } = await makeSupervisor([httpServerConfig(port, {
      bootstrap: { command: process.execPath, args: ['-e', script], timeoutMs: 10000 },
    })])

    await supervisor.start('web')
    await waitFor(() => view(supervisor, 'web').status === 'running')

    const lines = supervisor.logLines('web').map(entry => entry.text).filter(text => text.startsWith('[bootstrap]'))
    expect(lines).toEqual(['[bootstrap] out-A', '[bootstrap] err-B', '[bootstrap] tail-without-newline'])
  })

  it('exports data envs to the process, over `env`', async () => {
    const dir = await scratchDir('hh-dataenv-')
    const out = path.join(dir, 'env.json')

    const { supervisor } = await makeSupervisor([{
      id: 'web',
      command: process.execPath,
      args: ['-e', `require("node:fs").writeFileSync(process.env.OUT, JSON.stringify({ data: process.env.APP_DATA, port: process.env.PORT }))`],
      env: { OUT: out, PORT: '1', APP_DATA: 'ignored' },
      dataEnvs: { APP_DATA: '{projectDir}/data' },
      port: null,
      restart: { enabled: false },
    }])

    await supervisor.start('web')
    await waitFor(() => fs.existsSync(out))
    const written = JSON.parse(fs.readFileSync(out, 'utf8')) as { data: string, port: string }
    expect(written.data).toBe(path.join(projectDir, 'data'))
    expect(written.port).toBe('1')
  })

  it('kills the whole process tree on stop when killGroup is set', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([{
      id: 'tree',
      command: process.execPath,
      args: ['-e', 'require("node:child_process").spawn(process.execPath,["-e","setInterval(()=>{},1000)"],{stdio:"ignore"}); require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")'],
      env: { PORT: '{port}' },
      port,
      health: { intervalMs: 500, timeoutMs: 500, unhealthyThreshold: 2, forceRestartAfterMs: 0, startTimeoutMs: 8000 },
      stop: { killGroup: true, graceMs: 1000 },
    }])

    await supervisor.start('tree')
    await waitForStatus(supervisor, 'tree', 'running')
    const pid = view(supervisor, 'tree').pid!

    await supervisor.stop('tree')
    await waitFor(() => !isAlive(pid))
    expect(view(supervisor, 'tree').status).toBe('stopped')
  })

  it('exposes config and state through the control and workspace views', async () => {
    const port = await freePort()
    const { supervisor, store, settings, auth, control, tls, notifications, ddns, logDir } = await makeSupervisor([httpServerConfig(port)])

    const controlView = buildControlView(settings, auth, control, tls)
    expect(controlView.port).toBe(3999)

    const workspace = buildWorkspaceView({
      id: 'default',
      label: 'default',
      store,
      logsDir: logDir,
      notifications,
      ddns,
      supervisor,
    })
    expect(workspace.configPath).toBe(store.path)
    expect(workspace.servers).toHaveLength(1)
    expect(workspace.servers[0]?.status).toBe('stopped')
    expect(workspace.configError).toBeNull()
  })

  it('adds and removes runtime entries when the config changes on disk', async () => {
    const port = await freePort()
    const { supervisor, store } = await makeSupervisor([httpServerConfig(port)])

    store.addServer({ id: 'extra', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] })
    await waitFor(() => supervisor.views().some(entry => entry.id === 'extra'))

    store.removeServer('extra')
    await waitFor(() => !supervisor.views().some(entry => entry.id === 'extra'))
  })
  it('follows a detached restart of itself instead of reporting a conflict', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'follow' })])

    const successor = spawn(process.execPath, [
      '-e',
      'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")',
    ], {
      env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
      stdio: 'ignore',
    })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    const result = await supervisor.start('web')
    expect(result.ok).toBe(true)

    const adopted = view(supervisor, 'web')
    expect(adopted.status).toBe('running')
    expect(adopted.pid).toBe(successorPid)
    expect(adopted.adopted).toBe(true)
    expect(adopted.lastError).toBeNull()
    expect(supervisor.logLines('web').some(line => line.text.includes('adopted pid'))).toBe(true)

    await supervisor.stop('web')
    await waitFor(() => !isAlive(successorPid))
    const stopped = view(supervisor, 'web')
    expect(stopped.status).toBe('stopped')
    expect(stopped.adopted).toBeUndefined()
    expect(stopped.pid).toBeNull()
  })

  it('drops the measurements of an adopted successor when it is stopped', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'follow' })])

    const successor = spawn(process.execPath, httpServerConfig(port).args as string[], {
      env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
      stdio: 'ignore',
    })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    await supervisor.start('web')
    await waitFor(() => {
      const live = view(supervisor, 'web')
      return live.resources !== null && live.responseMs !== null ? live : undefined
    }, 15000)
    const live = view(supervisor, 'web')
    expect(live.adopted).toBe(true)
    expect(live.responseMs, 'the probe must have reported a latency before the stop').not.toBeNull()

    await supervisor.stop('web')
    await waitFor(() => !isAlive(successorPid))

    const stopped = view(supervisor, 'web')
    expect(stopped.status).toBe('stopped')
    expect(stopped.pid).toBeNull()
    expect(stopped.responseMs, 'a stopped entry must not keep the probe latency of the process it stopped').toBeNull()
    expect(stopped.resources, 'a stopped entry must not keep the CPU and RSS of the process it stopped').toBeNull()
  })

  it('restarts an adopted successor that exceeds its memory ceiling', async () => {
    const port = await freePort()
    // The entry declares the successor's own script: on Windows a successor is recognised by its command line.
    const hog = 'const hold = []; for (let i = 0; i < 64; i++) hold.push(Buffer.alloc(1024 * 1024, i));'
      + 'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")'
    const harness = await makeSupervisor([httpServerConfig(port, {
      args: ['-e', hog],
      onPortConflict: 'follow',
      // Above the plain node process this spawns, far below what it holds below.
      resources: { maxRssBytes: 8 * 1024 * 1024 },
      restart: { maxRetries: 3, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
    })])

    const sent: string[] = []
    const original = harness.notifications.notify.bind(harness.notifications)
    vi.spyOn(harness.notifications, 'notify').mockImplementation((event) => {
      sent.push(event.reason)
      original(event)
    })

    const successor = spawn(process.execPath, ['-e', hog], {
      env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
      stdio: 'ignore',
    })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    await harness.supervisor.start('web')
    expect(view(harness.supervisor, 'web').adopted).toBe(true)

    await waitFor(() => sent.includes('rss'), 40000)
    const logged = harness.supervisor.logLines('web').map(line => line.text).join('\n')
    expect(logged, 'the message must name what was measured').toContain('process tree use')
    await waitFor(() => view(harness.supervisor, 'web').pid !== successorPid, 20000)
  }, 120000)

  // Not on macOS: `ps -o command=` joins args unquoted, so a `-e` script with spaces cannot be matched.
  it.skipIf(process.platform === 'darwin')('follows a detached restart that lost the environment marker, by its argv', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'follow' })])

    const env: Record<string, string> = { ...process.env, PORT: String(port) }
    delete env.HHOSTED_SERVER_ID
    const successor = spawn(process.execPath, httpServerConfig(port).args as string[], { env, stdio: 'ignore' })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    const result = await supervisor.start('web')
    expect(result.ok).toBe(true)

    const adopted = view(supervisor, 'web')
    expect(adopted.status).toBe('running')
    expect(adopted.pid).toBe(successorPid)
    expect(adopted.adopted).toBe(true)
  })

  it('blocks on a stranger under the follow policy too', async () => {
    const port = await freePort()
    const squatter = await squatterOn(port)
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'follow' })])

    const result = await supervisor.start('web')
    expect(result.ok).toBe(false)
    expect(result.error).toContain('already in use')
    expect(view(supervisor, 'web').status).toBe('conflict')
    expect(view(supervisor, 'web').adopted).toBeUndefined()
    expect(isAlive(squatter)).toBe(true)
  })

  it('starts its own process again once an adopted one exits', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'follow' })])

    const successor = spawn(process.execPath, [
      '-e',
      'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")',
    ], {
      env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
      stdio: 'ignore',
    })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    await supervisor.start('web')
    expect(view(supervisor, 'web').adopted).toBe(true)

    process.kill(successorPid, 'SIGKILL')
    await waitFor(() => {
      const current = view(supervisor, 'web')
      return current.status === 'running' && current.adopted !== true && current.pid !== successorPid && current.pid !== null
    }, 20000)
    expect(await portAccepts(port)).toBe(true)
  })

  it('stops an adopted successor when the entry is disabled', async () => {
    const port = await freePort()
    const { supervisor, store } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'follow' })])

    const successor = spawn(process.execPath, [
      '-e',
      'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")',
    ], {
      env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
      stdio: 'ignore',
    })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    await supervisor.start('web')
    expect(view(supervisor, 'web').adopted).toBe(true)

    store.updateServer('web', { enabled: false })
    await waitFor(() => !isAlive(successorPid), 20000)
    expect(isAlive(successorPid)).toBe(false)
  })

  it('reclaims the port from a detached successor, for a fully supervised process', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'reclaim' })])

    const successor = spawn(process.execPath, [
      '-e',
      'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")',
    ], {
      env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
      stdio: 'ignore',
    })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    const result = await supervisor.start('web')
    expect(result.ok).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')

    const current = view(supervisor, 'web')
    expect(current.adopted).toBeUndefined()
    expect(current.pid).not.toBe(successorPid)
    await waitFor(() => !isAlive(successorPid))
    expect(supervisor.logLines('web').some(line => line.text.includes('replacing it with a supervised process'))).toBe(true)

    await supervisor.stop('web')
  })

  it('treats our own detached successor like `reclaim` under `kill`, not like `block`', async () => {
    const port = await freePort()
    const { supervisor } = await makeSupervisor([httpServerConfig(port, { onPortConflict: 'kill' })])

    const successor = spawn(process.execPath, [
      '-e',
      'require("node:http").createServer((q,s)=>s.end("ok")).listen(Number(process.env.PORT),"127.0.0.1")',
    ], {
      env: { ...process.env, PORT: String(port), HHOSTED_SERVER_ID: 'web' },
      stdio: 'ignore',
    })
    const successorPid = trackChild(successor)
    await waitFor(() => portAccepts(port))

    const result = await supervisor.start('web')
    expect(result.ok).toBe(true)
    await waitForStatus(supervisor, 'web', 'running')

    const current = view(supervisor, 'web')
    expect(current.adopted).toBeUndefined()
    expect(current.pid).not.toBe(successorPid)
    await waitFor(() => !isAlive(successorPid))
    expect(supervisor.logLines('web').some(line => line.text.includes('onPortConflict: kill'))).toBe(true)

    await supervisor.stop('web')
  })

  it('announces that a force-restarted entry came back, not only that it restarted', async () => {
    const port = await freePort()
    // Listens, then drops the listener while staying alive, so the probe fails and a restart is forced.
    const harness = await makeSupervisor([{
      id: 'flaky',
      command: process.execPath,
      args: ['-e', 'const s=require("node:http").createServer((q,r)=>r.end("ok")); s.listen(Number(process.env.PORT),"127.0.0.1"); setTimeout(()=>s.close(),700); setInterval(()=>{},1000)'],
      env: { PORT: '{port}' },
      port,
      health: { intervalMs: 500, timeoutMs: 300, unhealthyThreshold: 1, forceRestartAfterMs: 100, startTimeoutMs: 8000 },
      restart: { maxRetries: 3, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
    }])
    const { supervisor, notifications } = harness

    const sent: string[] = []
    const original = notifications.notify.bind(notifications)
    vi.spyOn(notifications, 'notify').mockImplementation((event) => {
      sent.push(event.reason)
      original(event)
    })

    await supervisor.start('flaky')
    await waitForStatus(supervisor, 'flaky', 'running')

    await waitFor(() => sent.includes('forced-restart'), 30000)
    await waitFor(() => sent.includes('restart-ok'), 30000)
    expect(sent.filter(reason => reason === 'restart-ok')).toHaveLength(1)
  })
})

describe.concurrent('a non-persistent child that outlived the panel', () => {
  const code = 'require("node:fs").appendFileSync(process.env.PID_FILE, process.pid + "\\n"); setInterval(() => {}, 1000)'

  function portlessConfig(pidFile: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'worker',
      command: process.execPath,
      args: ['-e', code],
      env: { PID_FILE: pidFile },
      port: null,
      autostart: true,
      restart: { enabled: false },
      health: { enabled: false },
      ...overrides,
    }
  }

  function recordedPids(pidFile: string): number[] {
    if (!fs.existsSync(pidFile))
      return []
    return fs.readFileSync(pidFile, 'utf8').split('\n').filter(Boolean).map(Number)
  }

  /** Pushed after the harness's own cleanup, so it runs first, while the state directory still exists. */
  function cleanupPids(pids: number[]): void {
    onCleanup(() => {
      for (const pid of pids) {
        try {
          process.kill(pid, 'SIGKILL')
        }
        catch {
        }
      }
    })
  }

  it('adopts the child recorded in its state file instead of spawning a duplicate', async () => {
    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    const servers = [portlessConfig(pidFile)]
    harness.store.addServer(servers[0] as never)

    await harness.supervisor.startAll({ autostartOnly: true })
    // Readiness of a portless entry is assumed on spawn, so the child's first write proves it is up.
    await waitFor(() => recordedPids(pidFile).length === 1 ? true : undefined)
    const firstPid = view(harness.supervisor, 'worker').pid!
    const firstStartedAt = view(harness.supervisor, 'worker').startedAt
    cleanupPids([firstPid])
    expect(recordedPids(pidFile)).toEqual([firstPid])

    const state = readEntryState(entryStatePath(harness.nannyDir, 'worker'))
    expect(state?.lastPid, 'the spawned child must be recorded for a later boot to find').toBe(firstPid)
    expect(isAlive(firstPid)).toBe(true)

    const second = await makeSupervisor(servers, undefined, harness.dir)
    await second.supervisor.startAll({ autostartOnly: true })

    // Linux and macOS adopt the survivor by its HHOSTED_SERVER_ID marker; Windows cannot read it, so refuses.
    const after = await waitFor(() => {
      const current = view(second.supervisor, 'worker')
      if (current.status !== 'running' && current.status !== 'conflict')
        return undefined
      if (current.status === 'running' && current.pid !== firstPid && recordedPids(pidFile).length < 2)
        return undefined
      return current
    }, 5000)

    const pids = recordedPids(pidFile)
    expect(pids, `a duplicate was spawned: ${JSON.stringify(pids)}`).toEqual([firstPid])
    expect(pids.filter(isAlive), `expected only ${firstPid} alive, got ${JSON.stringify(pids)}`).toEqual([firstPid])
    expect(after.pid === null || after.pid === firstPid, 'never a pid beside the survivor').toBe(true)

    if (process.platform === 'linux' || process.platform === 'darwin') {
      expect(after.pid, 'the second panel must adopt the survivor, not spawn beside it').toBe(firstPid)
      expect(after.adopted).toBe(true)
      expect(after.startedAt, 'the adopted run keeps its recorded start').toBe(firstStartedAt)
      expect(second.supervisor.logLines('worker').some(line => line.text.includes(`adopted pid ${firstPid}`) && line.text.includes('before it died'))).toBe(true)
    }
    else {
      expect(after.status).toBe('conflict')
      expect(after.adopted, '`adopted` is only present when true').toBeUndefined()
      expect(after.lastError).toContain(`pid ${firstPid}`)
      expect(second.supervisor.logLines('worker').some(line => line.text.includes('not starting a second copy'))).toBe(true)
    }
  })

  it('starts normally when the recorded pid is stale', async () => {
    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    writeEntryState(entryStatePath(harness.nannyDir, 'worker'), {
      restarts: 0,
      bootstrapDone: true,
      lastPid: 999_999,
      lastStartedAt: Date.now(),
    })
    harness.store.addServer(portlessConfig(pidFile) as never)

    await harness.supervisor.startAll({ autostartOnly: true })
    await waitForStatus(harness.supervisor, 'worker', 'running')

    const current = view(harness.supervisor, 'worker')
    expect(current.adopted).toBeUndefined()
    expect(current.pid).not.toBe(999_999)
    await waitFor(() => recordedPids(pidFile).length === 1 ? true : undefined)
    cleanupPids([current.pid!])
    expect(recordedPids(pidFile)).toEqual([current.pid])
  })

  it('does not adopt a live pid that is not this entry', async () => {
    const sibling = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {
      env: { ...process.env, HHOSTED_SERVER_ID: 'someone-else' },
      stdio: 'ignore',
    })
    const siblingPid = trackChild(sibling)

    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    writeEntryState(entryStatePath(harness.nannyDir, 'worker'), {
      restarts: 0,
      bootstrapDone: true,
      lastPid: siblingPid,
      lastStartedAt: Date.now(),
    })
    harness.store.addServer(portlessConfig(pidFile) as never)

    await harness.supervisor.startAll({ autostartOnly: true })
    const result = view(harness.supervisor, 'worker')

    expect(result.adopted, 'a stranger must never be adopted as this entry').toBeUndefined()
    expect(result.pid, 'and no child of our own may be started beside it').toBeNull()
    if (process.platform === 'linux' || process.platform === 'darwin') {
      expect(result.status).toBe('conflict')
      expect(result.lastError).toContain(`pid ${siblingPid}`)
      expect(harness.supervisor.logLines('worker').some(line => line.text.includes('not starting a second copy'))).toBe(true)
    }
    expect(isAlive(siblingPid)).toBe(true)
    expect(recordedPids(pidFile)).toEqual([])
  })

  it('clears the recorded child once it has exited, so a later boot does not chase it', async () => {
    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    harness.store.addServer(portlessConfig(pidFile) as never)

    await harness.supervisor.startAll({ autostartOnly: true })
    await waitFor(() => recordedPids(pidFile).length === 1 ? true : undefined)
    const pid = view(harness.supervisor, 'worker').pid!
    expect(readEntryState(entryStatePath(harness.nannyDir, 'worker'))?.lastPid).toBe(pid)

    await harness.supervisor.stop('worker')
    await waitFor(() => !isAlive(pid))
    await waitFor(() => readEntryState(entryStatePath(harness.nannyDir, 'worker'))?.lastPid === null ? true : undefined)
    expect(readEntryState(entryStatePath(harness.nannyDir, 'worker'))?.lastPid).toBeNull()
  })
})

describe.concurrent('a removed server', () => {
  it('takes its log files with it, so a re-added id starts clean', async () => {
    const harness = await makeSupervisor([{ id: 'web', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }])
    const { supervisor, store, logFiles, history } = harness

    history.record('web', { type: 'crash', detail: 'THE OLD ENTRY' })
    expect(history.summarize('web', 86_400_000).lastCrashAt).not.toBeNull()

    await supervisor.start('web')
    await waitFor(() => view(supervisor, 'web').status === 'running')
    supervisor.logLines('web') // touch the buffer so the entry is live
    logFiles.append('web', { ts: 1, stream: 'stdout', text: 'HISTORY OF THE OLD ENTRY' })
    logFiles.flush()
    expect((await logFiles.readTail('web', 10)).some(line => line.text.includes('HISTORY OF THE OLD ENTRY'))).toBe(true)

    store.removeServer('web')
    await waitFor(() => supervisor.views().length === 0)

    expect(
      (await logFiles.readTail('web', 10)).some(line => line.text.includes('HISTORY OF THE OLD ENTRY')),
      'the removed entry\'s log lines must not survive to be served under the same id',
    ).toBe(false)
    expect(history.summarize('web', 86_400_000).lastCrashAt, 'nor its crash history').toBeNull()
  })

  it('takes its stored secret values with it, so a re-added id starts clean', async () => {
    const harness = await makeSupervisor([{ id: 'web', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], secretEnv: ['API_KEY'] }])
    const { supervisor, store, secrets } = harness

    secrets.setServerEnv('web', { API_KEY: 'THE OLD ENTRY VALUE' })
    expect(secrets.serverEnv('web')).toEqual({ API_KEY: 'THE OLD ENTRY VALUE' })
    await waitFor(() => (view(supervisor, 'web').secretEnvSet ?? []).length === 1)

    store.removeServer('web')
    await waitFor(() => supervisor.views().length === 0)

    expect(secrets.serverEnv('web'), 'the removed entry\'s values must not survive under the same id').toEqual({})
  })

  it('takes the transport output files with it', async () => {
    const harness = await makeSupervisor([{ id: 'web', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }])
    const { supervisor, store, nannyDir } = harness

    await supervisor.start('web')
    await waitFor(() => view(supervisor, 'web').status === 'running')
    const files = outputFiles(nannyDir, 'web')
    expect(fs.existsSync(files.stdout), 'the running entry has its transport files').toBe(true)

    store.removeServer('web')
    await waitFor(() => supervisor.views().length === 0)
    await waitFor(() => !fs.existsSync(files.stdout) ? true : undefined)
    expect(fs.existsSync(files.stderr)).toBe(false)
  })

  it('does not let the exit that follows put its state file back', async () => {
    const harness = await makeSupervisor([{ id: 'web', command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'] }])
    const { supervisor, store, nannyDir } = harness
    const statePath = entryStatePath(nannyDir, 'web')

    await supervisor.start('web')
    await waitFor(() => view(supervisor, 'web').status === 'running')
    await waitFor(() => fs.existsSync(statePath) ? true : undefined)

    store.removeServer('web')
    await waitFor(() => supervisor.views().length === 0)
    // Past the child's exit, which is the window the late write landed in.
    await new Promise(resolve => setTimeout(resolve, 1500))

    expect(fs.existsSync(statePath), 'a removed entry must not have its state file resurrected').toBe(false)
  })
})

describe.concurrent('orphaned processes', () => {
  it('reports a live child whose entry no longer exists', async () => {
    const harness = await makeSupervisor([])
    const { supervisor, nannyDir } = harness

    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true })
    child.unref()
    try {
      writeEntryState(entryStatePath(nannyDir, 'renamed-away'), {
        restarts: 0,
        bootstrapDone: false,
        lastPid: child.pid ?? null,
        lastStartedAt: Date.now(),
      })

      await (supervisor as unknown as { refreshOrphans: (n?: number) => Promise<void> }).refreshOrphans()
      expect(supervisor.orphans()).toContainEqual({
        serverId: 'renamed-away',
        pid: child.pid,
        startedAt: expect.any(Number),
      })
    }
    finally {
      if (child.pid !== undefined)
        process.kill(child.pid, 'SIGKILL')
    }
  })

  it('stops a reported orphan and reclaims its record', async () => {
    const harness = await makeSupervisor([])
    const { supervisor, nannyDir } = harness

    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true })
    child.unref()
    const pid = child.pid!
    const statePath = entryStatePath(nannyDir, 'stray')
    writeEntryState(statePath, { restarts: 0, bootstrapDone: false, lastPid: pid, lastStartedAt: Date.now() })

    try {
      expect(await supervisor.stopOrphan('stray')).toEqual({ ok: true })
      await waitFor(() => !isAlive(pid))
      expect(fs.existsSync(statePath)).toBe(false)
      expect(supervisor.orphans()).toEqual([])
    }
    finally {
      if (isAlive(pid))
        process.kill(pid, 'SIGKILL')
    }
  })

  it('refuses an id that is not an orphan', async () => {
    const harness = await makeSupervisor([])
    const result = await harness.supervisor.stopOrphan('nothing')
    expect(result.ok).toBe(false)
    expect(result.ok ? undefined : result.error).toContain('no orphaned process')
  })

  it('reads an orphan\'s liveness fresh before signalling it, never from the scan', async () => {
    const nannyDir = await scratchDir('hh-orphan-stop-')
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true })
    child.unref()
    const pid = child.pid!
    const statePath = entryStatePath(nannyDir, 'stray')
    const startedAt = Date.now() - 60_000
    writeEntryState(statePath, { restarts: 0, bootstrapDone: false, lastPid: pid, lastStartedAt: startedAt })

    try {
      // The scan saw the orphan; since then it exited and the OS handed its pid to this stranger.
      const result = await stopOrphanProcess(nannyDir, { serverId: 'stray', pid, startedAt }, {
        readBirth: async () => ({ startMs: Date.now(), zombie: false }),
      })
      expect(result).toMatchObject({ ok: false, reason: 'gone' })
      expect(isAlive(pid), 'the stranger holding the pid now is never signalled').toBe(true)
      expect(fs.existsSync(statePath), 'the stale record is reclaimed').toBe(false)
    }
    finally {
      if (isAlive(pid))
        process.kill(pid, 'SIGKILL')
    }
  })

  it('never reports a pid the OS recycled to a different process', async () => {
    const harness = await makeSupervisor([])
    const { supervisor, nannyDir } = harness

    // Alive now, but the record claims it started an hour ago, so it reads as recycled.
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore', detached: true })
    child.unref()
    const pid = child.pid!
    writeEntryState(entryStatePath(nannyDir, 'recycled-name'), {
      restarts: 0,
      bootstrapDone: false,
      lastPid: pid,
      lastStartedAt: Date.now() - 3_600_000,
    })

    try {
      await (supervisor as unknown as { refreshOrphans: (n?: number) => Promise<void> }).refreshOrphans()
      expect(supervisor.orphans(), 'a recycled pid belongs to a stranger').toEqual([])
      expect((await supervisor.stopOrphan('recycled-name')).ok).toBe(false)
      expect(isAlive(pid), 'the stranger must still be alive').toBe(true)
    }
    finally {
      if (isAlive(pid))
        process.kill(pid, 'SIGKILL')
    }
  })

  it('says nothing about a state file whose process is gone', async () => {
    const harness = await makeSupervisor([])
    const { supervisor, nannyDir } = harness

    writeEntryState(entryStatePath(nannyDir, 'long-gone'), {
      restarts: 0,
      bootstrapDone: false,
      lastPid: 2 ** 22 + 12345,
      lastStartedAt: Date.now(),
    })

    await (supervisor as unknown as { refreshOrphans: (n?: number) => Promise<void> }).refreshOrphans()
    expect(supervisor.orphans()).toEqual([])
  })

  it('never reports an id a configured entry owns', async () => {
    const port = await freePort()
    const harness = await makeSupervisor([httpServerConfig(port)])
    await harness.supervisor.start('web')
    await waitForStatus(harness.supervisor, 'web', 'running')

    await (harness.supervisor as unknown as { refreshOrphans: (n?: number) => Promise<void> }).refreshOrphans()
    expect(harness.supervisor.orphans()).toEqual([])
  })
})

describe.concurrent('a recorded child that is gone when the panel boots', () => {
  const DEAD_PID = 999_999

  function portless(pidFile: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'worker',
      command: process.execPath,
      args: ['-e', `require("node:fs").appendFileSync(${JSON.stringify(pidFile)}, process.pid + "\\n"); setInterval(() => {}, 1000)`],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
      ...overrides,
    }
  }

  it('is a crash with a reason at boot, not a clean stop', async () => {
    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    writeEntryState(entryStatePath(harness.nannyDir, 'worker'), {
      restarts: 0,
      bootstrapDone: true,
      lastPid: DEAD_PID,
      lastStartedAt: Date.now() - 60_000,
    })
    harness.store.addServer(portless(pidFile) as never)

    await harness.supervisor.startAll({ autostartOnly: true })

    const events = harness.history.all().filter(event => event.serverId === 'worker')
    const crash = events.find(event => event.type === 'crash')
    expect(crash, 'the end of that run must be recorded as a crash').toBeDefined()
    expect(crash!.detail).toContain(String(DEAD_PID))
    expect(events.some(event => event.type === 'exit')).toBe(true)
    expect(harness.supervisor.logLines('worker').some(line => line.text.includes(String(DEAD_PID)))).toBe(true)
    expect(fs.existsSync(pidFile), 'nothing may be spawned for a non-autostart entry').toBe(false)

    const after = view(harness.supervisor, 'worker')
    expect(after.status, 'a run that ended while nobody watched is not a clean stop').toBe('crashed')
    expect(after.lastError).toContain('gone now')
    expect(needsAttention(after), 'the panel must count this as something to look at').toBe(true)
  })

  it('does not report it twice: the start that follows consumes the record', async () => {
    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    writeEntryState(entryStatePath(harness.nannyDir, 'worker'), {
      restarts: 0,
      bootstrapDone: true,
      lastPid: DEAD_PID,
      lastStartedAt: Date.now() - 60_000,
    })
    harness.store.addServer(portless(pidFile, { autostart: true }) as never)

    await harness.supervisor.startAll({ autostartOnly: true })
    await waitForStatus(harness.supervisor, 'worker', 'running')

    const crashes = harness.history.all().filter(event => event.serverId === 'worker' && event.type === 'crash')
    expect(crashes, 'one dead run is one crash, however many paths look at the record').toHaveLength(1)
    expect(view(harness.supervisor, 'worker').lastError).toBeNull()
  })

  it('reports it on a boot that starts nothing, so a later Start cannot lose it', async () => {
    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    writeEntryState(entryStatePath(harness.nannyDir, 'worker'), {
      restarts: 0,
      bootstrapDone: true,
      lastPid: DEAD_PID,
      lastStartedAt: Date.now() - 60_000,
    })
    harness.store.addServer(portless(pidFile) as never)

    await harness.supervisor.reportAwayChildren()
    expect(view(harness.supervisor, 'worker').status, 'a boot that starts nothing still reports the loss').toBe('crashed')
    expect(harness.history.all().filter(event => event.serverId === 'worker' && event.type === 'crash'))
      .toHaveLength(1)

    await harness.supervisor.start('worker')
    await waitForStatus(harness.supervisor, 'worker', 'running')
    expect(harness.history.all().filter(event => event.serverId === 'worker' && event.type === 'crash'))
      .toHaveLength(1)
  })

  it('reports nothing when the recorded pid belongs to a live process again', async () => {
    // Recorded with a birth stamp after the process was born, which reads as 'recycled'.
    const harness = await makeSupervisor([])
    const pidFile = path.join(harness.dir, 'pids.txt')
    writeEntryState(entryStatePath(harness.nannyDir, 'worker'), {
      restarts: 0,
      bootstrapDone: true,
      lastPid: process.pid,
      lastStartedAt: Date.now(),
    })
    harness.store.addServer(portless(pidFile) as never)

    await harness.supervisor.startAll({ autostartOnly: true })

    expect(harness.history.all().filter(event => event.serverId === 'worker')).toEqual([])
    expect(fs.existsSync(pidFile), 'and it must not spawn beside a live pid').toBe(false)
  })
})

describe.concurrent('an environment key with a null byte', () => {
  it('is dropped, and the rest of the environment still loads', async () => {
    // Built with String.fromCharCode(0): a literal NUL in the source makes spawn refuse the args array.
    const NUL = String.fromCharCode(0)
    const harness = await makeSupervisor([{
      id: 'web',
      command: process.execPath,
      args: ['-e', 'console.log(JSON.stringify({ good: process.env.GOOD, nulls: Object.keys(process.env).filter(k => k.charCodeAt(0) === 0).length }))'],
      env: { GOOD: 'yes', [`ODD${NUL}KEY`]: 'would have crashed spawn' },
    }])

    const result = await harness.supervisor.start('web')
    expect(result.ok, `spawn must not throw: ${result.error ?? ''}`).toBe(true)
    await waitFor(() => harness.supervisor.logLines('web').some(line => line.text.includes('null byte')))
    await waitFor(() => harness.supervisor.logLines('web').some(line => line.text.includes('"good":"yes"')))
    await waitFor(() => harness.supervisor.logLines('web').some(line => line.text.includes('"nulls":0')))
  })
})

describe.concurrent('the real server view', () => {
  it('satisfies serverViewSchema', async () => {
    const { serverViewSchema } = await import('#src/shared/contracts')
    const { type } = await import('arktype')
    const harness = await makeSupervisor([{ id: 'web', command: process.execPath, args: ['-e', 'null'] }])
    const view = harness.supervisor.views().find(entry => entry.id === 'web')
    expect(view, 'the supervisor must report the entry').toBeDefined()
    const parsed = serverViewSchema(view)
    expect(parsed instanceof type.errors, `real view violates its contract: ${String((parsed as { summary?: string }).summary)}`).toBe(false)
  })
})

/** State entries are read from paths.ts, not a copied list, so a new state directory cannot go unlisted. */
describe.concurrent('the documented state layout', () => {
  it('names every top-level entry under .hh', () => {
    const paths = fs.readFileSync(fileURLToPath(new URL('../../src/helpers/paths.ts', import.meta.url)), 'utf8')
    const topLevel = new Set([...paths.matchAll(/path\.join\(hhDir,\s*'([^']+)'/g)].map(m => m[1]!))

    expect(topLevel.size, 'the hhDir joins must have been parsed').toBeGreaterThanOrEqual(8)
    expect(topLevel.has('settings.json')).toBe(true)

    const readme = fs.readFileSync(fileURLToPath(new URL('../../README.md', import.meta.url)), 'utf8')
    // Scoped to the layout table's rows: README prose (e.g. "logs") would otherwise match a missing entry.
    const layoutRows = readme.split('\n').filter(line => line.includes('`.hh/') || line.includes('$HHOSTED_HOME/.hh'))
    const missing = [...topLevel].filter(entry =>
      !layoutRows.some(row => row.includes(entry)),
    )
    expect(missing, 'a state entry the layout table never mentions').toEqual([])
    expect(layoutRows.length, 'no README layout rows matched').toBeGreaterThan(1)
  })
})

describe.concurrent('the documented field reference', () => {
  it('names every field serverSchema accepts', () => {
    const contracts = fs.readFileSync(fileURLToPath(new URL('../../src/shared/contracts/servers.ts', import.meta.url)), 'utf8')
    const start = contracts.indexOf('export const serverSchema = lazy(() => type({')
    let depth = 0
    let end = start
    for (let i = contracts.indexOf('{', start); i < contracts.length; i++) {
      if (contracts[i] === '{') {
        depth += 1
      }
      else if (contracts[i] === '}') {
        depth -= 1
        if (depth === 0) {
          end = i
          break
        }
      }
    }
    const fields = [...contracts.slice(start, end).matchAll(/^\s+'?(\w+)'?\s*:/gm)]
      .map(m => m[1]!)
      .filter(name => name !== 'return')

    expect(fields.length, 'serverSchema must have been parsed').toBeGreaterThanOrEqual(20)
    expect(fields).toContain('enabled')

    const doc = fs.readFileSync(fileURLToPath(new URL('../../docs/SERVERS.md', import.meta.url)), 'utf8')
    const missing = fields.filter(name => !doc.includes(name))
    expect(missing, 'a field the config accepts but the reference never names').toEqual([])
  })
})

describe.concurrent('the documented placeholder table', () => {
  it('lists exactly what the code expands', async () => {
    const { serverTemplateVars } = await import('#src/providers/server-vars')
    const provided = new Set(Object.keys(serverTemplateVars({
      id: 'web',
      command: 'node',
      label: 'Web',
      port: 4010,
      bind: 'local',
      cwd: '.',
    } as never)))

    expect(provided.size).toBeGreaterThanOrEqual(11)
    expect(provided.has('id')).toBe(true)

    const doc = fs.readFileSync(fileURLToPath(new URL('../../docs/SERVERS.md', import.meta.url)), 'utf8')
    const documented = new Set([...doc.matchAll(/`\{(\w+)\}`/g)].map(m => m[1]))

    const undocumented = [...provided].filter(name => !documented.has(name))
    expect(undocumented, 'a placeholder the code expands but the docs never mention').toEqual([])
  })
})

describe.concurrent('a stop records who asked for it', () => {
  it('carries the actor onto the exit it causes, and leaves a self-exit unattributed', async () => {
    const { supervisor, history } = await makeSupervisor([{
      id: 'web',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    }])

    await supervisor.start('web', { actor: 'user' })
    await waitForStatus(supervisor, 'web', 'running')
    await supervisor.stop('web', { actor: 'agent' })

    const exits = history.all().filter(event => event.serverId === 'web' && event.type === 'exit')
    expect(exits, 'one stop is one exit').toHaveLength(1)
    expect(exits[0]!.actor, 'the token that stopped it, not an unexplained exit').toBe('agent')
  })

  it('records no actor for a process that ends on its own', async () => {
    const { supervisor, history } = await makeSupervisor([{
      id: 'brief',
      command: process.execPath,
      args: ['-e', 'process.exitCode = 0'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
    }])

    await supervisor.start('brief', { actor: 'user' })
    await waitForStatus(supervisor, 'brief', 'crashed')

    const exits = history.all().filter(event => event.serverId === 'brief' && event.type === 'exit')
    expect(exits).toHaveLength(1)
    expect(exits[0]!.actor, 'nobody stopped this one').toBeUndefined()
  })

  it('a deploy names who asked for it, not who started the process it replaces', async () => {
    const { supervisor, history } = await makeSupervisor([{
      id: 'app',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      port: null,
      restart: { enabled: false },
      health: { enabled: false },
      deploy: { steps: [{ command: process.execPath, args: ['-e', '0'] }] },
    }])
    await supervisor.start('app', { actor: 'user', via: 'ui', account: 'default' })
    await waitForStatus(supervisor, 'app', 'running')
    const asked = { actor: 'agent', via: 'api', account: 'agents', client: 'dsh' } as const
    expect(await supervisor.deploy('app', asked)).toMatchObject({ ok: true })

    const events = history.all().filter(event => event.serverId === 'app')
    expect(events.map(event => event.type)).toEqual(['start', 'deploy', 'exit', 'start'])
    expect(events[0]).toMatchObject({ actor: 'user', account: 'default' })
    for (const event of events.slice(1))
      expect(event, event.type).toMatchObject(asked)
  })

  it('a retry is the panel\'s own, whoever asked for the first start', async () => {
    const { supervisor, history } = await makeSupervisor([{
      id: 'boom',
      command: process.execPath,
      args: ['-e', 'process.exitCode = 1'],
      port: null,
      restart: { maxRetries: 1, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      health: { enabled: false },
    }])
    await supervisor.start('boom', { actor: 'agent', account: 'agents' })
    await waitForStatus(supervisor, 'boom', 'crashed')
    const starts = history.all().filter(event => event.serverId === 'boom' && event.type === 'start')
    expect(starts.map(event => [event.actor, event.account])).toEqual([['agent', 'agents'], ['policy', undefined]])
  })
})
