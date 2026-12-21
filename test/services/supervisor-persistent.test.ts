import type { NannyState } from '#src/shared/contracts'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { nannySpecPath, nannyStatePath, readNannyState, writeNannySpec, writeNannyState } from '#src/providers/nanny'
import { armRealNannySpawn, cleanups, freePort, isAlive, makeSupervisor, portAccepts, runCleanups, scratchDir, view, waitFor, waitForStatus } from '../support/supervisor-harness'

afterEach(runCleanups)

describe('persistent entries', () => {
  function spawnStub(): number {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    child.unref()
    const pid = child.pid!
    cleanups.push(() => {
      try {
        process.kill(pid, 'SIGKILL')
      }
      catch {
      }
    })
    return pid
  }

  async function fakeNanny(nannyDir: string, id: string, patch: Partial<NannyState> = {}): Promise<number> {
    const pid = spawnStub()
    writeNannyState(nannyStatePath(nannyDir, id), {
      serverId: id,
      nannyPid: pid,
      childPid: null,
      startedAt: Date.now(),
      logFile: '',
      heartbeatAt: Date.now(),
      ...patch,
    } as NannyState)
    return pid
  }

  function persistentConfig(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'keep',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      persistent: true,
      autostart: false,
      ...overrides,
    }
  }

  it('blocks a duplicate when a live nanny has unsupported proof metadata', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    const pid = await fakeNanny(nannyDir, 'keep', { proof: { version: 1, port: 0, key: 'bad' } })
    expect((await supervisor.start('keep')).ok).toBe(false)
    expect(view(supervisor, 'keep').status).toBe('conflict')
    expect(isAlive(pid)).toBe(true)
  })

  it('keeps an orphan record and refuses a duplicate when the nanny disappeared', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    const childPid = spawnStub()
    await fakeNanny(nannyDir, 'keep', { nannyPid: 999_999_999, childPid })
    const result = await supervisor.start('keep')
    expect(result.ok).toBe(false)
    expect(view(supervisor, 'keep').status).toBe('conflict')
    expect(readNannyState(nannyStatePath(nannyDir, 'keep'))?.childPid).toBe(childPid)
    expect((await supervisor.stop('keep')).ok).toBe(false)
    expect(isAlive(childPid)).toBe(true)
  })

  it('stops a live persistent entry the panel never attached to', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    const pid = await fakeNanny(nannyDir, 'keep')

    // Deliberately no startAll: this is the `--no-autostart` boot.
    expect(view(supervisor, 'keep').pid).toBeNull()

    const result = await supervisor.stop('keep')
    expect(result.ok).toBe(true)

    expect(isAlive(pid)).toBe(false)
    expect(view(supervisor, 'keep').status).toBe('stopped')
    expect(readNannyState(nannyStatePath(nannyDir, 'keep'))).toBeNull()
  })

  it('reattaches to a running entry instead of starting a second copy', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    const pid = await fakeNanny(nannyDir, 'keep')

    await supervisor.startAll({ autostartOnly: true })

    expect(view(supervisor, 'keep').status).toBe('running')
    expect(view(supervisor, 'keep').pid).toBe(pid)
    expect(supervisor.logLines('keep').some(line => line.text.includes('reattached'))).toBe(true)
    expect(supervisor.logLines('keep').some(line => line.text.startsWith('start'))).toBe(false)
  })

  it('fills the live buffer from the log file when it reattaches', async () => {
    const { supervisor, nannyDir, logDir } = await makeSupervisor([persistentConfig()])
    await fakeNanny(nannyDir, 'keep')
    fs.mkdirSync(logDir, { recursive: true })
    const file = path.join(logDir, 'keep.log')
    for (const text of ['old one', 'old two', 'old three'])
      fs.appendFileSync(file, `${JSON.stringify({ ts: Date.now(), stream: 'stdout', text })}\n`)

    await supervisor.startAll({ autostartOnly: true })

    const texts = supervisor.logLines('keep').map(line => line.text)
    expect(texts.slice(0, 3)).toEqual(['old one', 'old two', 'old three'])
    expect(texts[3]).toContain('reattached')
  })

  it('stops a persistent entry through stop-all when asked, leaving it otherwise', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    const pid = await fakeNanny(nannyDir, 'keep')
    await supervisor.startAll({ autostartOnly: true })

    await supervisor.stopAll({ withPersistent: true })
    expect(isAlive(pid)).toBe(false)
    expect(view(supervisor, 'keep').status).toBe('stopped')
    expect(readNannyState(nannyStatePath(nannyDir, 'keep'))).toBeNull()
  })

  it('leaves a persistent entry running through stop-all, and stops it explicitly', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    const pid = await fakeNanny(nannyDir, 'keep')
    await supervisor.startAll({ autostartOnly: true })

    await supervisor.stopAll()
    expect(isAlive(pid)).toBe(true)
    expect(view(supervisor, 'keep').status).toBe('running')

    const result = await supervisor.stop('keep')
    expect(result.ok).toBe(true)
    expect(isAlive(pid)).toBe(false)
    expect(readNannyState(nannyStatePath(nannyDir, 'keep'))).toBeNull()
  })

  it('stops the child of a persistent entry even when the stop cannot be forwarded', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([
      persistentConfig({ stop: { signal: 'SIGKILL', killGroup: false, graceMs: 1000, killPortHolders: false } }),
    ])
    const child = spawnStub()
    const pid = await fakeNanny(nannyDir, 'keep', { childPid: child })
    await supervisor.startAll({ autostartOnly: true })
    expect(view(supervisor, 'keep').pid).toBe(pid)

    const result = await supervisor.stop('keep')

    expect(result.ok).toBe(true)
    expect(isAlive(pid)).toBe(false)
    expect(isAlive(child)).toBe(false)
    expect(readNannyState(nannyStatePath(nannyDir, 'keep'))).toBeNull()
  })

  it('stops a persistent entry that was disabled while the panel was down', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig({ enabled: false })])
    const pid = await fakeNanny(nannyDir, 'keep')

    await supervisor.startAll({ autostartOnly: true })

    await waitFor(() => isAlive(pid) ? undefined : true)
    expect(readNannyState(nannyStatePath(nannyDir, 'keep'))).toBeNull()
  })

  it('sweeps a spawn spec left behind by a panel that died before its nanny read it', async () => {
    let specPath = ''
    await makeSupervisor([persistentConfig()], (dir) => {
      specPath = nannySpecPath(path.join(dir, 'state'), 'keep')
      writeNannySpec(specPath, {
        serverId: 'keep',
        command: process.execPath,
        args: [],
        cwd: dir,
        env: { SECRET: 'expanded' },
        logDir: path.join(dir, 'logs'),
        logs: { persist: true, maxBytes: 1_000_000, keep: 3 },
        stop: { signal: 'SIGTERM', killGroup: true, graceMs: 1000, killPortHolders: false },
      })
    })

    expect(fs.existsSync(specPath)).toBe(false)
  })

  it('starts tailing the log when it adopts a persistent entry\'s successor', async () => {
    const port = await freePort()
    // The successor runs the entry's own args: on Windows the argv is the only proof it is ours.
    const code = `require("node:http").createServer((q,s)=>s.end("ok")).listen(${port},"127.0.0.1"); setInterval(() => {}, 1000)`
    const { supervisor, logDir } = await makeSupervisor([
      persistentConfig({ args: ['-e', code], port, onPortConflict: 'follow' }),
    ])

    const successor = spawn(process.execPath, ['-e', code], {
      env: { ...process.env, HHOSTED_SERVER_ID: 'keep' },
      stdio: 'ignore',
    })
    const successorPid = successor.pid!
    cleanups.push(() => {
      try {
        process.kill(successorPid, 'SIGKILL')
      }
      catch {
      }
    })
    while (!(await portAccepts(port)))
      await new Promise(resolve => setTimeout(resolve, 50))

    expect((await supervisor.start('keep')).ok).toBe(true)
    expect(view(supervisor, 'keep').adopted).toBe(true)

    const logFile = path.join(logDir, 'keep.log')
    fs.mkdirSync(logDir, { recursive: true })
    fs.appendFileSync(logFile, `${JSON.stringify({ ts: Date.now(), stream: 'stdout', text: 'adopted-live' })}\n`)

    await waitFor(() => supervisor.logLines('keep').some(line => line.text === 'adopted-live') ? true : undefined)
  })

  it('reports how a persistent entry ended while the panel was away', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    writeNannyState(nannyStatePath(nannyDir, 'keep'), {
      serverId: 'keep',
      nannyPid: 999_999,
      childPid: 999_998,
      startedAt: Date.now() - 60_000,
      logFile: '',
      heartbeatAt: Date.now() - 120_000,
      lastExit: { code: 3, signal: null, at: Date.now() - 30_000, runtimeMs: 30_000 },
    })

    await supervisor.startAll({ autostartOnly: true })

    expect(view(supervisor, 'keep').status).toBe('crashed')
    expect(supervisor.logLines('keep').some(line => line.text.includes('while the panel was away with code 3'))).toBe(true)
    expect(readNannyState(nannyStatePath(nannyDir, 'keep'))).toBeNull()
  })

  it('consumes a dead nanny\'s ending quietly when a person stops the entry', async () => {
    const harness = await makeSupervisor([persistentConfig()])
    const sent: string[] = []
    vi.spyOn(harness.notifications, 'notify').mockImplementation((event) => {
      sent.push(event.reason)
    })
    writeNannyState(nannyStatePath(harness.nannyDir, 'keep'), {
      serverId: 'keep',
      nannyPid: 999_999,
      childPid: 999_998,
      startedAt: Date.now() - 60_000,
      logFile: '',
      heartbeatAt: Date.now() - 120_000,
      lastExit: { code: 3, signal: null, at: Date.now() - 30_000, runtimeMs: 30_000 },
    })

    expect((await harness.supervisor.stop('keep')).ok).toBe(true)
    expect(view(harness.supervisor, 'keep').status).toBe('stopped')
    expect(sent).toEqual([])
    expect(harness.history.all().some(event => event.type === 'crash')).toBe(false)
    expect(readNannyState(nannyStatePath(harness.nannyDir, 'keep')), 'still consumed').toBeNull()
  })

  it('ignores a state file whose recorded process is not there any more', async () => {
    const { supervisor, nannyDir } = await makeSupervisor([persistentConfig()])
    writeNannyState(nannyStatePath(nannyDir, 'keep'), {
      serverId: 'keep',
      nannyPid: 999_999,
      childPid: 999_998,
      startedAt: Date.now(),
      logFile: '',
      heartbeatAt: Date.now() - 120_000,
    })

    await supervisor.startAll({ autostartOnly: true })

    expect(view(supervisor, 'keep').status).toBe('stopped')
    expect(view(supervisor, 'keep').pid).toBeNull()
  })

  it('surfaces a persistent entry\'s crash output, not only its exit code', async () => {
    armRealNannySpawn()
    const detail = 'boom: the entry refuses to start'
    const { supervisor } = await makeSupervisor([
      persistentConfig({
        args: ['-e', `console.error(${JSON.stringify(detail)}); process.exit(1)`],
        health: { enabled: false },
        restart: { maxRetries: 0, baseDelayMs: 50, factor: 2, maxDelayMs: 200, resetAfterMs: 60000 },
      }),
    ])

    await supervisor.start('keep')
    await waitFor(() => view(supervisor, 'keep').status === 'crashed')

    const texts = supervisor.logLines('keep').map(line => line.text)
    expect(texts.some(text => text.includes(detail))).toBe(true)
    expect(texts.filter(text => text.startsWith('start (persistent)'))).toHaveLength(1)
  })
})

/** Drives a #!/bin/sh `docker` shim on PATH, so skipped on Windows; test/providers/docker.test.ts uses a real daemon. */
describe('a docker-backed entry', () => {
  const posixShim = it.runIf(process.platform !== 'win32')

  async function withDockerShim(rss: string, body: (dir: string) => Promise<void>): Promise<void> {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-sup-docker-'))
    const project = path.join(dir, 'blog')
    await fs.promises.mkdir(project, { recursive: true })
    await fs.promises.writeFile(path.join(project, 'compose.yaml'), 'services: {}\n')

    const stats = [
      JSON.stringify({ CPUPerc: '91.50%', ID: 'aaaa11112222', MemUsage: `${rss} / 1GiB`, Name: 'blog-web-1', PIDs: '1' }),
      JSON.stringify({ CPUPerc: '1.00%', ID: 'bbbb33334444', MemUsage: '1MiB / 1GiB', Name: 'blog-db-1', PIDs: '2' }),
    ].join('\n')
    const ps = [
      `aaaa11112222\tblog-web-1\tblog\t${path.join(project, 'compose.yaml')}`,
      `bbbb33334444\tblog-db-1\tblog\t${path.join(project, 'compose.yaml')}`,
    ].join('\n')
    await fs.promises.writeFile(path.join(dir, 'ps.out'), ps)
    await fs.promises.writeFile(path.join(dir, 'stats.out'), stats)

    await fs.promises.writeFile(path.join(dir, 'docker'), `#!/bin/sh
case "$1" in
  ps) cat '${dir}/ps.out' ;;
  stats) cat '${dir}/stats.out' ;;
  compose) sleep 120 ;;
esac
exit 0
`, { mode: 0o755 })

    const original = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${original ?? ''}`
    cleanups.push(async () => {
      process.env.PATH = original
      await fs.promises.rm(dir, { recursive: true, force: true })
    })
    await body(project)
  }

  function composeConfig(project: string, overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      id: 'blog',
      command: 'docker',
      args: ['compose', '-p', 'blog', 'up'],
      cwd: project,
      port: null,
      restart: { enabled: false },
      ...overrides,
    }
  }

  posixShim('reports the containers’ summed CPU and RSS, not the wrapper’s', async () => {
    await withDockerShim('64MiB', async (project) => {
      const { supervisor } = await makeSupervisor([composeConfig(project)])
      await supervisor.start('blog')
      await waitForStatus(supervisor, 'blog', 'running')

      const sampled = await waitFor(() => {
        const live = view(supervisor, 'blog')
        return live.resources?.rssBytes === 65 * 1024 * 1024 ? live : undefined
      }, 25000)
      expect(sampled.resources!.cpuPercent, 'the busy container’s CPU, summed with the idle one').toBeCloseTo(92.5, 1)
      expect(sampled.resources!.processes).toBe(3)

      const { ProcessSampler } = await import('#src/providers/proc')
      const tree = await new ProcessSampler().sample(view(supervisor, 'blog').pid!)
      expect(tree!.rssBytes, 'the wrapper is a different reading, which is why the tree sample was wrong').toBeLessThan(20 * 1024 * 1024)
    })
  }, 90000)

  posixShim('fires resources.maxRssBytes on the summed container RSS', async () => {
    await withDockerShim('64MiB', async (project) => {
      const harness = await makeSupervisor([composeConfig(project, {
        // 8 MB: above this shell's own tree, far below the 65 MB the containers report.
        resources: { maxRssBytes: 8 * 1024 * 1024 },
      })])

      const sent: string[] = []
      const original = harness.notifications.notify.bind(harness.notifications)
      vi.spyOn(harness.notifications, 'notify').mockImplementation((event) => {
        sent.push(event.reason)
        original(event)
      })

      await harness.supervisor.start('blog')
      await waitForStatus(harness.supervisor, 'blog', 'running')

      // The ceiling's restart resets the entry, so the notification text is the stable evidence that it fired.
      await waitFor(() => sent.includes('rss'), 40000)
      const logged = harness.supervisor.logLines('blog').map(line => line.text).join('\n')
      expect(logged, 'the message must name what was measured').toContain('containers use 65MB, over the 8MB limit')
    })
  }, 120000)

  posixShim('does not hold a compose entry to its ceiling on the wrapper tree', async () => {
    await withDockerShim('64MiB', async (project) => {
      await fs.promises.writeFile(path.join(path.dirname(project), 'ps.out'), '')
      const harness = await makeSupervisor([composeConfig(project, { resources: { maxRssBytes: 1 } })])
      const sent: string[] = []
      vi.spyOn(harness.notifications, 'notify').mockImplementation((event) => {
        sent.push(event.reason)
      })

      await harness.supervisor.start('blog')
      await waitForStatus(harness.supervisor, 'blog', 'running')
      // Long enough for two resource samples of the wrapper, each far over a 1-byte limit.
      await waitFor(() => view(harness.supervisor, 'blog').resources?.rssBytes !== undefined ? true : undefined, 20000)
      await new Promise(resolve => setTimeout(resolve, 6000))
      expect(sent, 'the wrapper tree is not what the ceiling measures').not.toContain('rss')
    })
  }, 120000)

  posixShim('leaves a non-docker entry on the process-tree sample', async () => {
    await withDockerShim('64MiB', async () => {
      const { supervisor } = await makeSupervisor([{
        id: 'wrapped',
        command: process.execPath,
        args: ['-e', 'setInterval(() => {}, 1000)'],
        port: null,
        restart: { enabled: false },
      }])
      await supervisor.start('wrapped')
      await waitForStatus(supervisor, 'wrapped', 'running')

      const sampled = await waitFor(() => {
        const live = view(supervisor, 'wrapped')
        return live.resources === null ? undefined : live
      }, 25000)
      expect(sampled.resources!.processes, 'a non-docker entry is still measured by its own tree').toBe(1)
      expect(sampled.resources!.rssBytes).toBeLessThan(64 * 1024 * 1024)
      expect(sampled.resources!.cpuPercent ?? 0, 'the container shim’s 91.5% must not leak in').toBeLessThan(50)
    })
  }, 90000)
})

/** A stateful docker shim: `stop` removes the name from what `ps` lists, so a later listing is the evidence. */
describe('stopping a docker-backed entry that this panel did not spawn', () => {
  const posixShim = it.runIf(process.platform !== 'win32')

  /** `survivors` are names `docker stop` will not remove, so a shim exiting 0 cannot pass for a stop. */
  async function withStack(body: (dir: string, running: () => string[], survivors: string[]) => Promise<void>, options: { survivors?: string[], gate?: boolean } = {}): Promise<void> {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-sup-stack-'))
    const project = path.join(dir, 'blog')
    await fs.promises.mkdir(project, { recursive: true })
    await fs.promises.writeFile(path.join(project, 'compose.yaml'), 'services: {}\n')

    const names = ['blog-web-1', 'blog-db-1']
    await fs.promises.writeFile(path.join(dir, 'running'), `${names.join('\n')}\n`)
    await fs.promises.writeFile(path.join(dir, 'survivors'), `${(options.survivors ?? []).join('\n')}\n`)

    // `stats` never answers, so the sampler keeps the tree reading.
    await fs.promises.writeFile(path.join(dir, 'docker'), `#!/bin/sh
case "$1" in
  ps)
    while read -r name; do
      [ -n "$name" ] && printf 'aaaa%s\\t%s\\tblog\\t%s\\n' "$name" "$name" '${project}/compose.yaml'
    done < '${dir}/running'
    ;;
  stop)
    ${options.gate === true
      ? `: > '${dir}/stopping'
    while [ ! -e '${dir}/release' ]; do sleep 0.05; done`
      : ''}
    # Every teardown is recorded, so a test can say how many ran rather than how many seemed to.
    echo stop >> '${dir}/stops'
    shift
    for name in "$@"; do
      if ! grep -qx "$name" '${dir}/survivors' 2>/dev/null; then
        grep -vx "$name" '${dir}/running' > '${dir}/running.tmp' || true
        mv '${dir}/running.tmp' '${dir}/running'
      fi
    done
    ;;
  compose) sleep 120 ;;
esac
exit 0
`, { mode: 0o755 })

    const original = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${original ?? ''}`
    cleanups.push(async () => {
      process.env.PATH = original
      await fs.promises.rm(dir, { recursive: true, force: true })
    })
    await body(project, () => fs.readFileSync(path.join(dir, 'running'), 'utf8').split('\n').filter(Boolean), options.survivors ?? [])
  }

  function stackConfig(project: string): Record<string, unknown> {
    return {
      id: 'blog',
      command: 'docker',
      args: ['compose', '-p', 'blog', 'up'],
      cwd: project,
      port: null,
      restart: { enabled: false },
    }
  }

  posixShim('stops the containers when nothing of ours is running', async () => {
    await withStack(async (project, running) => {
      const { supervisor } = await makeSupervisor([stackConfig(project)])
      expect(running(), 'the fixture must start with the stack up').toEqual(['blog-web-1', 'blog-db-1'])

      const result = await supervisor.stop('blog')
      expect(result, 'a stop that ended the whole stack is a success').toEqual({ ok: true })
      expect(running(), 'the containers are this entry’s server, so a stop must end them').toEqual([])
      expect(view(supervisor, 'blog').status).toBe('stopped')

      const logged = supervisor.logLines('blog').map(line => line.text).join('\n')
      expect(logged, 'the log must say which containers it stopped').toContain('stopped the containers blog-web-1, blog-db-1')
    })
  }, 60000)

  posixShim('refuses to claim "stopped" when the wrapper died but a container is still up', async () => {
    await withStack(async (project, running) => {
      const { supervisor } = await makeSupervisor([stackConfig(project)])
      await supervisor.start('blog')
      await waitForStatus(supervisor, 'blog', 'running')
      expect(view(supervisor, 'blog').pid, 'the fixture needs a wrapper of ours to stop').not.toBeNull()

      const result = await supervisor.stop('blog')
      expect(result.ok, 'a container that outlived the wrapper is still this entry’s server').toBe(false)
      expect(running()).toEqual(['blog-db-1'])
      const after = view(supervisor, 'blog')
      expect(after.status).toBe('conflict')
      expect(after.lastError).toContain('blog-db-1')
      expect(after.pid, 'the wrapper is gone, so its pid goes too, whatever the containers did').toBeNull()
    }, { survivors: ['blog-db-1'] })
  }, 60000)

  posixShim('refuses to claim "stopped" when a container is still up', async () => {
    await withStack(async (project, running) => {
      const { supervisor } = await makeSupervisor([stackConfig(project)])
      const result = await supervisor.stop('blog')

      expect(result.ok, 'the stack is still serving, so this is not a success').toBe(false)
      expect(result.error, 'the refusal must name the container that stayed up').toContain('blog-db-1')
      expect(running(), 'the surviving container is still running, which is the fact being reported').toEqual(['blog-db-1'])
      const after = view(supervisor, 'blog')
      expect(after.status, 'a stack that survived the stop is a conflict, never stopped').toBe('conflict')
      expect(after.lastError).toContain('still running')
    }, { survivors: ['blog-db-1'] })
  }, 60000)

  /** The shim's `stop` blocks until the test creates `release`, so the start lands inside the window. */
  posixShim('a start accepted while the stop is ending its stack is not clobbered by that stop', async () => {
    await withStack(async (project, running) => {
      const dir = path.dirname(project)
      const { supervisor } = await makeSupervisor([{
        ...stackConfig(project),
        /** Still `docker ... compose ...`: composeTarget decides on the command name, and `node` skips the tail under test. */
        args: ['compose', '-p', 'blog', 'up'],
      }])
      await supervisor.start('blog')
      await waitForStatus(supervisor, 'blog', 'running')
      const firstPid = view(supervisor, 'blog').pid
      expect(firstPid, 'the fixture needs a wrapper of ours to stop').not.toBeNull()

      const stopping = supervisor.stop('blog')
      await waitFor(() => fs.existsSync(path.join(dir, 'stopping')))

      const during = await supervisor.start('blog')
      expect(during.ok, 'a start during the teardown is refused, not spawned').toBe(false)
      expect(during.error, 'and it says why').toContain('stopping')

      await fs.promises.writeFile(path.join(dir, 'release'), '')
      await stopping

      const after = view(supervisor, 'blog')
      expect(after.status, 'the stop that finished publishes its own verdict').toBe('stopped')
      expect(after.pid, 'and nothing is left running that the panel has forgotten').toBeNull()
      expect(running(), 'the stack was stopped, which is what the stop was doing').toEqual([])

      const later = await supervisor.start('blog')
      expect(later.ok, 'a start after the stop is accepted').toBe(true)
      expect(view(supervisor, 'blog').pid, 'and it has a pid of its own').not.toBe(firstPid)
    }, { gate: true })
  }, 60000)

  /** The `stop` shim holds the window open, so the second stop arrives during the first one's teardown. */
  posixShim('a second stop joins the one in flight instead of racing its tail', async () => {
    await withStack(async (project, running) => {
      const dir = path.dirname(project)
      const { supervisor } = await makeSupervisor([{
        ...stackConfig(project),
        args: ['compose', '-p', 'blog', 'up'],
      }])
      await supervisor.start('blog')
      await waitForStatus(supervisor, 'blog', 'running')
      const firstPid = view(supervisor, 'blog').pid
      expect(firstPid, 'the fixture needs a wrapper of ours to stop').not.toBeNull()

      const stopping = supervisor.stop('blog')
      await waitFor(() => fs.existsSync(path.join(dir, 'stopping')))

      const second = supervisor.stop('blog')

      await fs.promises.writeFile(path.join(dir, 'release'), '')
      const [first, joined] = await Promise.all([stopping, second])

      expect(first).toEqual(joined)
      expect(joined.ok, 'the stack was stopped, so the joined stop reports the stop that happened').toBe(true)
      expect(fs.readFileSync(path.join(dir, 'stops'), 'utf8').trim().split('\n').length, 'exactly one teardown ran in all').toBe(1)

      const after = view(supervisor, 'blog')
      expect(after.status, 'one tail published the verdict').toBe('stopped')
      expect(after.pid, 'and nothing is left running that the panel has forgotten').toBeNull()
      expect(running(), 'the stack was stopped once').toEqual([])

      const later = await supervisor.start('blog')
      expect(later.ok, 'a start after the joined stop is accepted').toBe(true)
      const started = view(supervisor, 'blog')
      expect(started.pid, 'and it has a pid of its own').not.toBe(firstPid)
      expect(started.status, 'the start is not published as stopped').not.toBe('stopped')

      await supervisor.stop('blog')
    }, { gate: true })
  }, 60000)
})

describe('a stop during an in-flight start', () => {
  async function bootstrapped(bootMs = 3000): Promise<{ config: Record<string, unknown>, workerFile: string, bootFile: string }> {
    const dir = await scratchDir('hh-cancel-')
    const workerFile = path.join(dir, 'worker.pid')
    const bootFile = path.join(dir, 'boot.pid')
    cleanups.push(() => {
      for (const file of [workerFile, bootFile]) {
        try {
          process.kill(Number(fs.readFileSync(file, 'utf8')), 'SIGKILL')
        }
        catch {
        }
      }
    })
    const config = {
      id: 'w',
      command: process.execPath,
      args: ['-e', 'require("fs").writeFileSync(process.env.WP, String(process.pid)); setInterval(() => {}, 1000)'],
      env: { WP: workerFile },
      health: { enabled: false },
      restart: { enabled: false },
      bootstrap: {
        command: process.execPath,
        args: ['-e', `require("fs").writeFileSync(process.env.BP, String(process.pid)); setTimeout(() => {}, ${bootMs})`],
        env: { BP: bootFile },
        timeoutMs: 20000,
        runOnce: false,
      },
    }
    return { config, workerFile, bootFile }
  }

  async function settle(starting: Promise<{ ok: boolean }>): Promise<void> {
    expect((await starting).ok, 'the cancelled start must not report success').toBe(false)
    await new Promise(resolve => setTimeout(resolve, 400))
  }

  it('a stop during the bootstrap kills it and spawns nothing', async () => {
    const { config, workerFile, bootFile } = await bootstrapped()
    const { supervisor, history } = await makeSupervisor([config])

    const starting = supervisor.start('w', { actor: 'user' })
    await waitFor(() => fs.existsSync(bootFile))
    const bootPid = Number(fs.readFileSync(bootFile, 'utf8'))
    const began = Date.now()
    expect((await supervisor.stop('w')).ok).toBe(true)
    await settle(starting)

    expect(Date.now() - began, 'the stop does not wait out the bootstrap').toBeLessThan(2500)
    expect(isAlive(bootPid), 'the in-flight bootstrap is killed').toBe(false)
    expect(fs.existsSync(workerFile), 'no worker was spawned after the stop').toBe(false)
    expect(view(supervisor, 'w').status).toBe('stopped')
    expect(view(supervisor, 'w').pid).toBeNull()
    expect(history.all().filter(event => event.type === 'start')).toEqual([])
  })

  it('a stop while a dependency bootstraps neither waits for it nor spawns the dependent', async () => {
    const dependency = await bootstrapped()
    const dependent = await bootstrapped()
    const { supervisor } = await makeSupervisor([
      { ...dependency.config, id: 'db' },
      { ...dependent.config, id: 'app', bootstrap: null, dependsOn: ['db'] },
    ])

    const starting = supervisor.start('app', { actor: 'user' })
    await waitFor(() => fs.existsSync(dependency.bootFile))
    const began = Date.now()
    expect((await supervisor.stop('app')).ok).toBe(true)
    expect(Date.now() - began, 'the stop does not wait out the dependency’s bootstrap').toBeLessThan(1500)
    await settle(starting)

    expect(fs.existsSync(dependent.workerFile), 'the dependent was never spawned').toBe(false)
    await supervisor.stop('db')
  })

  it('a stop during the port preflight spawns nothing', async () => {
    const port = await freePort()
    const holder = net.createServer()
    await new Promise<void>(resolve => holder.listen(port, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => holder.close(() => resolve())))
    const { config, workerFile } = await bootstrapped()
    const { supervisor } = await makeSupervisor([{ ...config, bootstrap: null, port, onPortConflict: 'warn' }])

    const starting = supervisor.start('w', { actor: 'user' })
    await waitFor(() => view(supervisor, 'w').status === 'starting')
    expect((await supervisor.stop('w')).ok).toBe(true)
    await settle(starting)

    expect(fs.existsSync(workerFile)).toBe(false)
    expect(view(supervisor, 'w').status).toBe('stopped')
  })

  it('a disable during the bootstrap spawns nothing', async () => {
    const { config, workerFile, bootFile } = await bootstrapped()
    const { supervisor, store } = await makeSupervisor([config])

    const starting = supervisor.start('w', { actor: 'user' })
    await waitFor(() => fs.existsSync(bootFile))
    store.updateServer('w', { enabled: false })
    await settle(starting)

    expect(fs.existsSync(workerFile)).toBe(false)
    expect(view(supervisor, 'w').pid).toBeNull()
  })

  it('a removal during the bootstrap leaves no child and no history', async () => {
    const { config, workerFile, bootFile } = await bootstrapped()
    const { supervisor, store, history } = await makeSupervisor([config])

    const starting = supervisor.start('w', { actor: 'user' })
    await waitFor(() => fs.existsSync(bootFile))
    store.removeServer('w')
    await settle(starting)

    expect(fs.existsSync(workerFile)).toBe(false)
    expect(history.all().filter(event => event.serverId === 'w')).toEqual([])
  })

  it('a dispose during the port preflight spawns nothing', async () => {
    const port = await freePort()
    const holder = net.createServer()
    await new Promise<void>(resolve => holder.listen(port, '127.0.0.1', resolve))
    cleanups.push(() => new Promise<void>(resolve => holder.close(() => resolve())))
    const { config, workerFile } = await bootstrapped()
    const { supervisor } = await makeSupervisor([{ ...config, bootstrap: null, port, onPortConflict: 'warn' }])

    const starting = supervisor.start('w', { actor: 'user' })
    await waitFor(() => view(supervisor, 'w').status === 'starting')
    await supervisor.dispose()
    await settle(starting)

    expect(fs.existsSync(workerFile)).toBe(false)
  })
})

describe('a persistent entry whose nanny died while the panel was away', () => {
  it('is starting, then running, once a new nanny is attached', async () => {
    armRealNannySpawn()
    const { supervisor, nannyDir } = await makeSupervisor([{
      id: 'keep',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      persistent: true,
      autostart: false,
      health: { enabled: false },
    }])
    const dead = spawn(process.execPath, ['-e', ''])
    await new Promise(resolve => dead.once('exit', resolve))
    writeNannyState(nannyStatePath(nannyDir, 'keep'), {
      serverId: 'keep',
      nannyPid: dead.pid!,
      childPid: null,
      startedAt: Date.now() - 60000,
      logFile: '',
      heartbeatAt: Date.now() - 60000,
      lastExit: { code: 1, signal: null, at: Date.now() - 30000, runtimeMs: 30000 },
    } as NannyState)

    expect((await supervisor.start('keep', { actor: 'user' })).ok).toBe(true)
    await waitForStatus(supervisor, 'keep', 'running')
    expect(view(supervisor, 'keep').pid).not.toBeNull()
    expect((await supervisor.stop('keep')).ok).toBe(true)
  }, 20000)
})

/** POSIX only: it counts the SIGTERMs a trapping child receives. */
describe.skipIf(process.platform === 'win32')('a persistent entry’s stop signal', () => {
  it('reaches the child exactly once', async () => {
    armRealNannySpawn()
    const dir = await scratchDir('hh-sig-')
    const out = path.join(dir, 'signals.txt')
    const { supervisor } = await makeSupervisor([{
      id: 'keep',
      command: process.execPath,
      args: ['-e', 'process.on("SIGTERM", () => { require("fs").appendFileSync(process.env.OUT, "TERM\\n"); setTimeout(() => process.exit(0), 300) }); setInterval(() => {}, 1000)'],
      env: { OUT: out },
      persistent: true,
      autostart: false,
      health: { enabled: false },
      stop: { signal: 'SIGTERM', killGroup: true, graceMs: 3000 },
    }])

    expect((await supervisor.start('keep', { actor: 'user' })).ok).toBe(true)
    await waitForStatus(supervisor, 'keep', 'running')
    // The child has to be up and trapping before the stop, or the count says nothing.
    await waitFor(() => supervisor.logLines('keep').some(line => line.text.includes('runs this entry')))
    await new Promise(resolve => setTimeout(resolve, 500))
    expect((await supervisor.stop('keep')).ok).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(fs.readFileSync(out, 'utf8')).toBe('TERM\n')
  }, 20000)
})

/** POSIX only: it counts the SIGTERMs a trapping child receives. */
describe.skipIf(process.platform === 'win32')('turning persistent off while it runs', () => {
  it('stops the running nanny as a nanny, and leaves nothing to misreport later', async () => {
    armRealNannySpawn()
    const dir = await scratchDir('hh-flip-')
    const out = path.join(dir, 'signals.txt')
    const { supervisor, store, history, nannyDir } = await makeSupervisor([{
      id: 'keep',
      command: process.execPath,
      args: ['-e', 'process.on("SIGTERM", () => { require("fs").appendFileSync(process.env.OUT, "TERM\\n"); setTimeout(() => process.exit(0), 300) }); setInterval(() => {}, 1000)'],
      env: { OUT: out },
      persistent: true,
      autostart: false,
      health: { enabled: false },
      stop: { signal: 'SIGTERM', killGroup: true, graceMs: 3000 },
    }])

    expect((await supervisor.start('keep', { actor: 'user' })).ok).toBe(true)
    await waitForStatus(supervisor, 'keep', 'running')
    await waitFor(() => supervisor.logLines('keep').some(line => line.text.includes('runs this entry')))
    await new Promise(resolve => setTimeout(resolve, 500))

    store.updateServer('keep', { persistent: false })
    expect((await supervisor.stop('keep')).ok).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 300))

    expect(fs.readFileSync(out, 'utf8'), 'the child got one SIGTERM, as a nanny\'s stop sends').toBe('TERM\n')
    expect(fs.existsSync(nannyStatePath(nannyDir, 'keep')), 'the nanny\'s teardown ran').toBe(false)
    expect(history.all().some(event => event.serverId === 'keep' && event.type === 'crash')).toBe(false)
  }, 20000)
})

describe('a health probe in flight across a stop', () => {
  it('does not report its verdict against the stopped entry', async () => {
    const port = await freePort()
    const { supervisor, history } = await makeSupervisor([{
      id: 'w',
      command: process.execPath,
      // Accepts and never answers, so an http probe hangs until its timeout.
      args: ['-e', 'require("net").createServer(() => {}).listen(Number(process.env.P), "127.0.0.1")'],
      env: { P: String(port) },
      port,
      restart: { enabled: false },
      health: { enabled: true, mode: 'http', intervalMs: 500, timeoutMs: 2500, unhealthyThreshold: 1, forceRestartAfterMs: 0, startTimeoutMs: 8000 },
    }])

    await supervisor.start('w', { actor: 'user' })
    await waitForStatus(supervisor, 'w', 'running')
    await new Promise(resolve => setTimeout(resolve, 1500))
    expect((await supervisor.stop('w')).ok).toBe(true)
    await new Promise(resolve => setTimeout(resolve, 3000))

    expect(view(supervisor, 'w').health).not.toBe('unhealthy')
    expect(view(supervisor, 'w').unhealthySince).toBeNull()
    expect(history.all().filter(event => event.type === 'unhealthy')).toEqual([])
  }, 20000)
})
