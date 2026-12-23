import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { homeFingerprint } from '#src/helpers/paths'
import { isProcessAlive } from '#src/providers/port'
import { downPersistentFixture } from '../support/down-persistent'

/** Real processes and files: the behaviour is "did that pid die, and did its record go", which a stub cannot answer. */

const { home, runCli, spawnStub, listening, zshHome, writeSettings, writePersistent } = downPersistentFixture()

describe('down --with-persistent', () => {
  it('stops a persistent entry and consumes its record, with no panel running', async () => {
    const pid = spawnStub()
    const stateFile = writePersistent('default', 'keep', pid)

    const result = await runCli(['down', '--with-persistent'])
    expect(result.stdout).toContain('home-hosted is not running')
    expect(result.status, result.stderr).toBe(0)

    expect(isProcessAlive(pid), 'the nanny is still running').toBe(false)
    expect(fs.existsSync(stateFile), 'the state file is kept past its process').toBe(false)
    expect(result.stdout).toContain('stopped persistent default/keep')
  })

  it('leaves them running without the flag, and names them instead', async () => {
    const pid = spawnStub()
    const stateFile = writePersistent('default', 'keep', pid)

    const result = await runCli(['down'])
    expect(result.status, result.stderr).toBe(0)

    expect(isProcessAlive(pid)).toBe(true)
    expect(fs.existsSync(stateFile)).toBe(true)
    expect(result.stdout).toContain('1 persistent server(s) left running: default/keep')
    expect(result.stdout).toContain('--with-persistent')
  })

  it('refuses --with-persistent when a server id names one entry', async () => {
    const result = await runCli(['restart', 'web', '--with-persistent'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('restart <id> restarts one server')
  })

  it('is named by status once the panel is gone', async () => {
    const pid = spawnStub()
    writePersistent('default', 'keep', pid)
    try {
      const text = await runCli(['status'])
      expect(text.stdout).toContain('home-hosted is not running')
      expect(text.stdout).toContain('1 persistent server(s) still running without the panel: default/keep')
      expect(text.stdout).toContain('down --with-persistent')

      const json = JSON.parse((await runCli(['status', '--json'])).stdout) as { persistentRunning?: Array<{ serverId: string, nannyPid: number }> }
      expect(json.persistentRunning).toEqual([expect.objectContaining({ workspaceId: 'default', serverId: 'keep', nannyPid: pid })])
    }
    finally {
      await runCli(['down', '--with-persistent'])
    }
  })

  it('is stopped by `stop <id>` through its nanny when no panel is running', async () => {
    const pid = spawnStub()
    const stateFile = writePersistent('default', 'keep', pid)

    const missing = await runCli(['stop', 'other'])
    expect(missing.status).toBe(1)
    expect(missing.stderr).toContain('no persistent entry "other"')
    expect(missing.stderr).toContain('down --with-persistent')
    expect(isProcessAlive(pid)).toBe(true)

    const result = await runCli(['stop', 'keep'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('stopped keep')
    expect(isProcessAlive(pid), 'the nanny is still running').toBe(false)
    expect(fs.existsSync(stateFile)).toBe(false)
  })

  it('says so in one document with --json', async () => {
    const pid = spawnStub()
    writePersistent('media', 'keep', pid)
    const result = await runCli(['stop', 'keep', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, id: 'keep', workspaceId: 'media', status: 'stopped' })
    expect(isProcessAlive(pid)).toBe(false)
  })

  it('does not signal a nanny whose pid is not the process it names', async () => {
    const pid = spawnStub()
    // Heartbeat two minutes old: liveness falls through to the identity check, which this stub fails.
    const stateFile = writePersistent('default', 'keep', pid, { heartbeatAt: Date.now() - 120_000 })

    const result = await runCli(['down', '--with-persistent'])
    expect(result.status, result.stderr).toBe(0)

    expect(isProcessAlive(pid), 'a stranger was signalled').toBe(true)
    expect(fs.existsSync(stateFile)).toBe(true)
  })
})

describe('down with no run.json but a panel still answering', () => {
  async function healthz(homeId: string | null): Promise<{ server: http.Server, port: number }> {
    const server = http.createServer((_req, res) => {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({ status: 'ok', uptimeMs: 1, ...(homeId === null ? {} : { home: homeId }) }))
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    listening.push(server)
    return { server, port: (server.address() as AddressInfo).port }
  }

  it('refuses, names the address, and touches nothing', async () => {
    zshHome()
    const { server, port } = await healthz(homeFingerprint(home))

    writeSettings(port)
    fs.rmSync(path.join(home, '.hh', 'run.json'), { force: true })

    try {
      const result = await runCli(['down'])

      expect(result.status, `a live panel is not a successful stop\n${result.stderr}`).toBe(1)
      expect(result.stderr).toContain(`127.0.0.1:${port}`)
      expect(result.stdout, 'no success line for a panel that is still there').not.toContain('is not running')
      expect(server.listening, 'down must not touch a process it cannot identify').toBe(true)

      // `--print-config` exits 0, so a `restart` that went on past the failed `down` would otherwise pass.
      const restart = await runCli(['restart', '--print-config'])
      expect(restart.status, restart.stderr).toBe(1)
      expect(restart.stdout, 'up must not run after a refused down').not.toContain('"servers"')
    }
    finally {
      fs.rmSync(path.join(home, '.hh', 'settings.json'), { force: true })
    }
  })

  it('treats another home\'s panel on the same port as not ours: exit 0, nothing touched', async () => {
    zshHome()
    for (const other of ['0123456789abcdef', null]) {
      const { server, port } = await healthz(other)
      writeSettings(port)
      try {
        const result = await runCli(['down'])
        expect(result.status, result.stderr).toBe(0)
        expect(result.stdout).toContain(`port ${port} is taken by another process`)
        expect(server.listening).toBe(true)
      }
      finally {
        fs.rmSync(path.join(home, '.hh', 'settings.json'), { force: true })
      }
    }
  })

  it('treats a listener that is not a panel at all as not ours', async () => {
    zshHome()
    const server = net.createServer(socket => socket.destroy())
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    listening.push(server)
    const { port } = server.address() as AddressInfo
    writeSettings(port)
    try {
      const result = await runCli(['down'])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('is taken by another process')
    }
    finally {
      fs.rmSync(path.join(home, '.hh', 'settings.json'), { force: true })
    }
  })

  it('still says "not running" when nothing answers on the configured port', async () => {
    zshHome()
    const probe = net.createServer()
    await new Promise<void>(resolve => probe.listen(0, '127.0.0.1', resolve))
    const { port } = probe.address() as AddressInfo
    await new Promise<void>(resolve => probe.close(() => resolve()))
    writeSettings(port)

    try {
      const result = await runCli(['down'])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain('home-hosted is not running')
    }
    finally {
      fs.rmSync(path.join(home, '.hh', 'settings.json'), { force: true })
    }
  })
})
