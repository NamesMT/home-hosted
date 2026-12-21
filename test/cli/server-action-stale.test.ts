import type net from 'node:net'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { isProcessAlive } from '#src/providers/port'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, runCli, servers, panel, writeRuntime, recycledPid } = await cliPanelFixture()

describe('a stale run.json naming a live stranger\'s pid', () => {
  /** The record is kept: a clock step can make a live panel look recycled, and deleting it would orphan the panel. */
  it('`down` does not signal the stranger, and leaves its record alone', async () => {
    const recycled = await recycledPid()
    writeRuntime('http://127.0.0.1:1', '0.7.19', recycled)

    const result = await runCli(['down'])

    expect(result.stdout).toContain('not running')
    expect(result.stdout).toContain('belongs to another process')
    expect(isProcessAlive(recycled.pid), 'the stranger must not be signalled').toBe(true)
    expect(fs.existsSync(path.join(home, '.hh', 'run.json')), 'a possibly-live record is not deleted').toBe(true)
  })

  it('`down` never escalates to the recycled pid, even when a panel accepts the stop', async () => {
    // Accepts the shutdown (200) but never exits, so the escalation path is reached.
    const created = await panel(200, JSON.stringify({ ok: true }))
    const recycled = await recycledPid()
    writeRuntime(created.url, '0.7.19', recycled)

    const result = await runCli(['down'])

    expect(result.stdout).toContain('left alone')
    expect(isProcessAlive(recycled.pid), 'the stranger must survive the escalation').toBe(true)
  })

  it.each([200, 403])('protects a replacement during down when the old panel answers %i', async (status) => {
    const original = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    const file = path.join(home, '.hh', 'run.json')
    const marker = path.join(home, '.hh', '.last-stop.json')
    const server = http.createServer((_req, res) => {
      writeRuntime('http://127.0.0.1:1', 'replacement')
      res.statusCode = status
      res.end('{}')
      if (status === 200)
        original.kill()
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      fs.rmSync(marker, { force: true })
      writeRuntime(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, 'old', { pid: original.pid! })
      const result = await runCli(['down'])
      expect(result.status, result.stderr).toBe(status === 200 ? 0 : 1)
      if (status === 403) {
        expect(original.signalCode).toBeNull()
        expect(result.stderr).toContain('not signalled')
      }
      expect(JSON.parse(fs.readFileSync(file, 'utf8')).version).toBe('replacement')
      expect(fs.existsSync(marker)).toBe(false)
    }
    finally {
      original.kill()
    }
  })

  it('`down` removes a record whose pid is really gone', async () => {
    const dead = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise<void>(resolve => dead.once('exit', () => resolve()))
    writeRuntime('http://127.0.0.1:1', '0.7.19', { pid: dead.pid!, startedAt: Date.now() })
    const result = await runCli(['down'])

    expect(result.stdout).toContain('stale run.json')
    expect(fs.existsSync(path.join(home, '.hh', 'run.json'))).toBe(false)
  })

  it('`status` reports stale and exits 1, rather than "running, but not answering"', async () => {
    const recycled = await recycledPid()
    writeRuntime('http://127.0.0.1:1', '0.7.19', recycled)

    const result = await runCli(['status'])

    expect(result.status, result.stderr).toBe(1)
    expect(result.stdout).toContain('stale')
    expect(result.stdout, 'a recycled pid is not a panel that is merely wedged').not.toContain('running, but not answering')
    const json = JSON.parse((await runCli(['status', '--json'])).stdout) as { running?: boolean, liveness?: string }
    expect(json.running).toBe(false)
    expect(json.liveness).toBe('recycled')
  })

  it('believes a record whose pid really is that live process', async () => {
    writeRuntime('http://127.0.0.1:1', '0.7.19', { pid: process.pid, startedAt: Date.now() })
    const result = await runCli(['status', '--json'])

    const json = JSON.parse(result.stdout) as { liveness?: string }
    expect(json.liveness).toBe('live')
  })
})

describe('free-port, and start --free-port', () => {
  it('reports what it stopped, and the path it called', async () => {
    const fake = await panel(200, JSON.stringify({
      ok: true,
      port: 4010,
      terminated: [4242],
      forced: [],
      skipped: [],
      free: true,
    }))
    writeRuntime(fake.url)

    const result = await runCli(['free-port', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('freed port 4010')
    expect(result.stdout).toContain('4242')
    expect(fake.seen.path).toBe('/_hh/servers/web/free-port')
    expect(fake.seen.token).toBe('local-token')
  })

  it('names a port it had to kill, separately from one it asked to stop', async () => {
    const fake = await panel(200, JSON.stringify({
      ok: true,
      port: 4010,
      terminated: [11],
      forced: [22],
      skipped: [],
      free: true,
    }))
    writeRuntime(fake.url)

    const result = await runCli(['free-port', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('pid 11 stopped')
    expect(result.stdout).toContain('pid 22 had to be killed')
  })

  it('reports a holder this panel supervises instead of signalling it', async () => {
    const fake = await panel(409, JSON.stringify({
      ok: true,
      port: 4010,
      terminated: [],
      forced: [],
      skipped: [33],
      free: true,
    }))
    writeRuntime(fake.url)

    const result = await runCli(['free-port', 'web'])
    expect(result.stdout).toContain('pid 33 left alone')
    expect(result.stdout).toContain('supervises')
  })

  it('refuses when nothing is listening, because that is not what was asked', async () => {
    const fake = await panel(409, JSON.stringify({
      ok: false,
      port: 4010,
      terminated: [],
      forced: [],
      skipped: [],
      free: false,
      error: 'nothing is listening on port 4010 any more',
    }))
    writeRuntime(fake.url)

    const result = await runCli(['free-port', 'web'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('nothing is listening on port 4010')
  })

  it('lets start --free-port proceed when the port is already idle', async () => {
    // The stub answers by path: a real panel refuses `free-port` with "nothing is listening", then starts the entry.
    const seen: string[] = []
    const server = http.createServer((req, res) => {
      if (req.method === 'GET') {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        // Stopped until the start lands: `start` asks first whether there is anything to do.
        const started = seen.some(url => url.endsWith('/start'))
        res.end(JSON.stringify({ id: 'web', status: started ? 'running' : 'stopped', lastError: null }))
        return
      }
      seen.push(req.url ?? '')
      const isFreePort = (req.url ?? '').includes('free-port')
      res.statusCode = isFreePort ? 409 : 200
      res.setHeader('content-type', 'application/json')
      res.end(isFreePort
        ? JSON.stringify({
            ok: false,
            port: 4010,
            terminated: [],
            forced: [],
            skipped: [],
            free: false,
            error: 'nothing is listening on port 4010 any more',
          })
        : JSON.stringify({ ok: true }))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as net.AddressInfo
    writeRuntime(`http://127.0.0.1:${address.port}`)

    const result = await runCli(['start', 'web', '--free-port'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('port is free')
    expect(result.stdout).toContain('started web')
    expect(seen).toEqual(['/_hh/servers/web/free-port', '/_hh/servers/web/start'])
  })

  it('never lets start --free-port continue when the port stays taken', async () => {
    const fake = await panel(200, JSON.stringify({
      ok: true,
      port: 4010,
      terminated: [11],
      forced: [],
      skipped: [],
      free: false,
    }))
    writeRuntime(fake.url)

    const result = await runCli(['start', 'web', '--free-port'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('still in use')
    expect(result.stdout).not.toContain('started web')
  })

  it('does not accept --free-port on a command that has no use for it', async () => {
    const result = await runCli(['stop', 'web', '--free-port'])
    expect(result.status).not.toBe(0)
  })
})
