import type net from 'node:net'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { isProcessAlive } from '#src/providers/port'
import { downPersistentFixture } from '../support/down-persistent'
import { runCliAsync } from '../support/run-cli'

const { home, runCli, spawned, spawnStub, writePersistent } = downPersistentFixture()

describe('down --with-persistent', () => {
  it('stops through a running panel, which is the path that must report what it stopped', async () => {
    // Through a spawned CLI with its own home: an in-process `runDown` inherits `HHOSTED_HOME` and drives a real panel.
    const pid = spawnStub()
    writePersistent('default', 'keep', pid)

    const seen: string[] = []
    const server = http.createServer((request, response) => {
      seen.push(`${request.method} ${request.url ?? ''}`)
      response.setHeader('content-type', 'application/json')
      response.end(JSON.stringify({ ok: true }))
      // A real panel exits once shutdown is answered; the pid must go too, or `down` waits out its 20 s window.
      if (request.url === '/_hh/shutdown')
        process.kill(pid, 'SIGTERM')
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as net.AddressInfo).port
    const runFile = path.join(home, '.hh', 'run.json')
    fs.mkdirSync(path.dirname(runFile), { recursive: true })
    fs.writeFileSync(runFile, JSON.stringify({
      version: '0.10.0',
      // Started just now, so `startedAt` matches and the CLI does not read the pid as recycled.
      pid,
      url: `http://127.0.0.1:${port}`,
      probeUrl: `http://127.0.0.1:${port}`,
      protocol: 'http',
      port,
      bindHost: '127.0.0.1',
      startedAt: Date.now(),
      projectDir: home,
      dataRoot: home,
      configPath: path.join(home, '.hh', 'default', 'servers.config.json'),
      logFile: path.join(home, '.hh', '.logs', 'home-hosted.log'),
      token: 'local-token',
    }))

    try {
      const result = await runCli(['down', '--with-persistent'])
      expect(result.stderr, 'the CLI failed').toBe('')
      expect(seen).toContain('POST /_hh/shutdown?withPersistent=true')
      expect(result.stdout).toContain('stopped persistent default/keep')
    }
    finally {
      server.closeAllConnections()
      await new Promise<void>(resolve => server.close(() => resolve()))
      fs.rmSync(runFile, { force: true })
    }
  })

  // Windows has no catchable SIGINT: `process.kill(pid, 'SIGINT')` terminates the process instead of running a handler.
  it.runIf(process.platform !== 'win32')('honours the entry’s own stop policy instead of a hard-coded grace period', async () => {
    const script = `
      const fs = require('node:fs')
      process.on('SIGINT', () => {
        fs.writeFileSync(process.env.MARKER, 'int')
        process.exit(0)
      })
      process.on('SIGTERM', () => {
        fs.writeFileSync(process.env.MARKER, 'term')
        process.exit(0)
      })
      setInterval(() => {}, 1000)
    `
    const marker = path.join(home, 'signal.txt')
    const child = spawn(process.execPath, ['-e', script], { detached: true, stdio: 'ignore', env: { ...process.env, MARKER: marker } })
    child.unref()
    spawned.push(child)

    const stateFile = writePersistent('default', 'keep', child.pid!, { childPid: child.pid! }, {
      stop: { signal: 'SIGINT', killGroup: false, graceMs: 4000, killPortHolders: false },
    })

    const result = await runCli(['down', '--with-persistent'])
    expect(result.status, result.stderr).toBe(0)
    expect(fs.readFileSync(marker, 'utf8'), 'the configured signal was not the one delivered').toBe('int')
    expect(fs.existsSync(stateFile)).toBe(false)
  })

  it('keeps the record of an entry the stop could not end', async () => {
    // SIGKILL is not survivable, so the survivor comes from the terminator seam; the sweep itself is shipped code.
    const pid = spawnStub()
    const stateFile = writePersistent('default', 'keep', pid)

    const { livePersistentEntries, stopPersistentEntries } = await import('#src/providers/nanny-sweep')
    const handles = await livePersistentEntries(path.join(home, '.hh'))
    expect(handles.map(handle => handle.serverId)).toEqual(['keep'])

    const results = await stopPersistentEntries(handles, {
      // Reports success and leaves the process alive: the shape a real EPERM produces.
      terminate: async () => 'exited',
    })

    expect(results[0]!.stopped).toBe(false)
    expect(results[0]!.error).toContain('survived the stop')
    expect(fs.existsSync(stateFile), 'the record of a live nanny was consumed').toBe(true)
  })

  it('a survivor makes the command exit 1 rather than claim the host is down', async () => {
    // Pure over its argument and reads no state dir, so importing it cannot reach a real host.
    const { exitCodeForStops } = await import('#src/cli/down')
    expect(exitCodeForStops([{ stopped: true }])).toBe(0)
    expect(exitCodeForStops([{ stopped: true }, { stopped: false }])).toBe(1)
  })

  // Only the CLI child simulates EPERM. Its target is our own stub, including on privileged runners.
  it.runIf(process.platform === 'linux')('reports a forced stop that failed, keeps the record, and exits 1', async () => {
    const runFile = path.join(home, '.hh', 'run.json')
    const pid = spawnStub()
    const guard = path.join(home, 'deny-stop.cjs')
    fs.writeFileSync(guard, `
      const kill = process.kill
      process.kill = function (target, signal) {
        if (target === ${pid} && signal !== 0) {
          process.stderr.write('denied ' + signal + '\\n')
          throw Object.assign(new Error('permission denied'), { code: 'EPERM' })
        }
        return kill.call(process, target, signal)
      }
    `)
    fs.mkdirSync(path.dirname(runFile), { recursive: true })
    fs.writeFileSync(runFile, JSON.stringify({
      version: '0.10.0',
      pid,
      url: 'http://127.0.0.1:1',
      probeUrl: 'http://127.0.0.1:1',
      protocol: 'http',
      port: 1,
      bindHost: '127.0.0.1',
      startedAt: Date.now(),
      projectDir: home,
      dataRoot: home,
      configPath: path.join(home, '.hh', 'default', 'servers.config.json'),
      logFile: path.join(home, '.hh', '.logs', 'home-hosted.log'),
      token: 'local-token',
    }))

    try {
      const result = await runCliAsync(['down'], {
        home,
        env: { HHOSTED_PROJECT: home, NODE_OPTIONS: `${process.env.NODE_OPTIONS ?? ''} --require ${JSON.stringify(guard)}` },
      })

      expect(result.stderr).toContain('denied SIGTERM')
      expect(result.stderr).toContain('denied SIGKILL')
      expect(result.status, `a stop that failed must not exit 0\n${result.stderr}`).toBe(1)
      expect(result.stderr, 'the refusal belongs on stderr').toContain(`could not stop pid ${pid}`)
      expect(result.stderr, 'the remedy is part of the refusal').toContain(`kill -9 ${pid}`)
      expect(result.stdout, 'stdout carries only an answer, and this is not one').not.toContain(`could not stop pid ${pid}`)
      expect(result.stdout).not.toContain('stopped (forced)')
      expect(fs.existsSync(runFile), 'the record of a live panel must be kept').toBe(true)
      expect(isProcessAlive(pid), 'the stub must survive both failed signals').toBe(true)
    }
    finally {
      fs.rmSync(runFile, { force: true })
    }
  })
})
