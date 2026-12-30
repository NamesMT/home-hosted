import type net from 'node:net'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { runCliAsync } from '../support/run-cli'
import { writeRunRecord } from '../support/run-record'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-start-settle-'))

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

const servers: http.Server[] = []

function runCli(args: string[]): Promise<{ status: number | null, stdout: string, stderr: string }> {
  return runCliAsync(args, { env: { HHOSTED_HOME: home, HHOSTED_PROJECT: home } })
}

afterEach(async () => {
  for (const server of servers.splice(0)) {
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
  fs.rmSync(path.join(home, '.hh', 'run.json'), { force: true })
})

/** `before` answers a read made before the action — `start`/`stop` ask first whether there is anything to do. */
async function panel(action: { status: number, body: unknown }, readBack: { status: number, body: unknown }, before: { status: number, body: unknown } = { status: 404, body: {} }): Promise<string> {
  let acted = false
  const server = http.createServer((req, res) => {
    const isRead = req.method === 'GET'
    const chosen = isRead ? (acted || req.url?.startsWith('/_hh/usage') === true ? readBack : before) : action
    if (!isRead)
      acted = true
    res.statusCode = chosen.status
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(chosen.body))
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address() as net.AddressInfo
  return `http://127.0.0.1:${port}`
}

function writeRuntime(url: string): void {
  writeRunRecord(home, url, { version: '0.11.0' })
}

it('diagnoses an unhealthy server without printing launch details or configuration', async () => {
  const response = { status: 200, body: { server: {
    id: 'web',
    workspaceId: 'dev',
    status: 'running',
    health: 'unhealthy',
    config: { env: { PRIVATE: 'hidden' } },
    restartRequired: true,
    restartFields: ['args'],
    history: { events: [
      { ts: 1, type: 'start', detail: 'hidden' },
      { ts: 2, type: 'unhealthy', detail: 'HTTP 503' },
    ] },
  } } }
  writeRuntime(await panel(response, response, response))
  const result = await runCli(['diagnose', 'dev/web', '--json'])
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).not.toContain('hidden')
  expect(JSON.parse(result.stdout)).toMatchObject({
    workspaceId: 'dev',
    attention: true,
    lastError: 'HTTP 503',
    restartFields: ['args'],
    checks: [expect.stringContaining('probe'), expect.stringContaining('pending')],
    events: [{ type: 'start' }, { type: 'unhealthy' }],
  })
})

describe('start reports what actually happened', () => {
  it('refuses an entry that exited on startup, naming the reason', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      { status: 200, body: { id: 'web', status: 'backoff', lastError: 'exited with code 1' } },
    ))

    const result = await runCli(['start', 'web'])

    expect(result.status, `a process that is already gone is not a success\n${result.stderr}`).toBe(1)
    expect(result.stderr).toContain('did not stay up')
    expect(result.stderr).toContain('exited with code 1')
    expect(result.stdout).not.toContain('started web')
  })

  it('quotes the last stderr lines of the entry that died', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      { status: 200, body: { id: 'web', status: 'backoff', lastError: 'exited with code 1' } },
    ))
    const logs = path.join(home, '.hh', 'default', '.logs')
    fs.mkdirSync(logs, { recursive: true })
    const rows = [
      { ts: 1, stream: 'stdout', text: 'booting' },
      ...Array.from({ length: 7 }, (_, index) => ({ ts: 2 + index, stream: 'stderr', text: `trace ${index}` })),
      { ts: 20, stream: 'system', text: 'exited with code 1' },
    ]
    fs.writeFileSync(path.join(logs, 'web.log'), `${rows.map(row => JSON.stringify(row)).join('\n')}\n`)
    try {
      const result = await runCli(['start', 'web'])
      expect(result.status).toBe(1)
      expect(result.stderr).not.toContain('It was spawned')
      expect(result.stderr).toContain('its last output:')
      expect(result.stderr).toContain('trace 6')
      expect(result.stderr).toContain('trace 2')
      expect(result.stderr).not.toContain('trace 1')
      expect(result.stderr).not.toContain('booting')
    }
    finally {
      fs.rmSync(logs, { recursive: true, force: true })
    }
  })

  it('says which dependents a stop left running', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true, dependents: ['worker'] } },
      { status: 200, body: {} },
    ))
    const result = await runCli(['stop', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('stopped web')
    expect(result.stdout).toContain('still running and depending on this: worker')
  })

  it('still reports a healthy start as success', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      { status: 200, body: { id: 'web', status: 'running', lastError: null } },
    ))

    const result = await runCli(['start', 'web'])

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('started web')
    expect(result.stderr).toBe('')
  })

  it('refuses a restart whose entry exited on startup', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      { status: 200, body: { id: 'web', status: 'backoff', lastError: 'exited with code 1' } },
    ))

    const result = await runCli(['restart', 'web'])

    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('did not stay up')
  })

  it('does not read back after stop', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      { status: 500, body: { ok: false, error: 'stop must not read back' } },
    ))

    const result = await runCli(['stop', 'web'])

    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('stopped web')
  })
})

describe('start and stop say what was already so', () => {
  it('says "already running" for a running entry and sends no start', async () => {
    const running = { status: 200, body: { id: 'web', status: 'running', lastError: null } }
    writeRuntime(await panel({ status: 500, body: { ok: false, error: 'start must not be sent' } }, running, running))
    const result = await runCli(['start', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('already running web')
    expect(result.stdout).not.toContain('started')
  })

  it('says "already stopped" for a stopped entry and sends no stop', async () => {
    const stopped = { status: 200, body: { id: 'web', status: 'stopped', lastError: null } }
    writeRuntime(await panel({ status: 500, body: { ok: false, error: 'stop must not be sent' } }, stopped, stopped))
    const result = await runCli(['stop', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('already stopped web')
  })

  it('names the nearest id for an unknown one, and points at ls', async () => {
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.url?.startsWith('/_hh/servers?') === true || req.url === '/_hh/servers') {
        res.end(JSON.stringify({ servers: [{ id: 'web' }, { id: 'api' }] }))
        return
      }
      res.statusCode = 404
      res.end(JSON.stringify({ message: 'unknown server "wev"', code: 'UNKNOWN_SERVER' }))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    writeRuntime(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`)

    const result = await runCli(['start', 'wev'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('unknown server "wev"')
    expect(result.stderr).toContain('did you mean `web`?')
    expect(result.stderr).toMatch(/`.+ ls` lists them/)
  })

  it('points at ls, not status, when the id is missing', async () => {
    const result = await runCli(['start'])
    expect(result.status).toBe(1)
    expect(result.stderr).toMatch(/`.+ ls` lists them/)
    const freePort = await runCli(['free-port'])
    expect(freePort.stderr).toMatch(/`.+ ls` lists them/)
  })
})

describe('start waits for an entry with a port to be ready', () => {
  it('reports success only once the entry is running', async () => {
    let reads = 0
    const server = http.createServer((req, res) => {
      res.setHeader('content-type', 'application/json')
      if (req.method !== 'GET') {
        res.end(JSON.stringify({ ok: true }))
        return
      }
      reads += 1
      // The pre-check, then two reads still starting (past the 1 s settle), then running.
      const status = reads === 1 ? 'stopped' : reads <= 6 ? 'starting' : 'running'
      res.end(JSON.stringify({ id: 'web', status, lastError: null, config: { port: 4010, health: { startTimeoutMs: 20_000 } } }))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    writeRuntime(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`)

    const result = await runCli(['start', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('started web')
    expect(reads, 'it kept reading until the entry was running').toBeGreaterThanOrEqual(7)
  })

  it('says so when the panel gave up waiting and supervises it unhealthy', async () => {
    const before = { status: 200, body: { id: 'web', status: 'stopped', lastError: null, config: { port: 4010 } } }
    const unhealthy = { status: 200, body: { id: 'web', status: 'running', health: 'unhealthy', lastError: null, config: { port: 4010, health: { startTimeoutMs: 0 } } } }
    writeRuntime(await panel({ status: 200, body: { ok: true } }, unhealthy, before))
    const result = await runCli(['start', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('started web')
    expect(result.stdout).toContain('never answered on port 4010, so it is marked unhealthy')
  })

  it('refuses one still starting when its readiness timeout runs out', async () => {
    const starting = { status: 200, body: { id: 'web', status: 'starting', lastError: null, config: { port: 4010, health: { startTimeoutMs: 0 } } } }
    writeRuntime(await panel({ status: 200, body: { ok: true } }, starting))
    const result = await runCli(['start', 'web'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('is not ready after')
    expect(result.stdout).not.toContain('started web')
  })
})

describe('edit says what the change means for the process', () => {
  const view = (status: string, restartRequired?: boolean): { status: number, body: unknown } =>
    ({ status: 200, body: { server: { id: 'web', status, ...(restartRequired === undefined ? {} : { restartRequired }), config: { id: 'web', command: 'node', env: {} } } } })

  it('follows the panel\'s restartRequired, and says a stopped entry takes it at its next start', async () => {
    for (const [after, expected] of [
      [view('running', true), 'keeps its old settings until'],
      [view('running'), 'needs no restart'],
      [view('stopped'), 'it is not running'],
    ] as const) {
      writeRuntime(await panel({ status: 200, body: { server: { id: 'web' } } }, after, view('running')))
      const result = await runCli(['edit', 'web', '--set', 'label=Web'])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain(expected)
    }
  })
})

describe('usage', () => {
  it('ranks by memory and never prints a zero for a reading it does not have', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      {
        status: 200,
        body: {
          servers: [
            { id: 'quiet', workspaceId: 'default', label: 'quiet', status: 'stopped' },
            { id: 'small', workspaceId: 'default', label: 'small', status: 'running', cpuPercent: 1.5, rssBytes: 10 * 1024 * 1024, processes: 1 },
            { id: 'big', workspaceId: 'default', label: 'big', status: 'running', cpuPercent: 42, rssBytes: 900 * 1024 * 1024, processes: 3 },
          ],
          sampledAt: Date.now(),
        },
      },
    ))

    const result = await runCli(['usage'])

    expect(result.status, result.stderr).toBe(0)
    const lines = result.stdout.trim().split('\n')
    expect(lines[0]).toContain('SERVER')
    expect(lines[1]).toContain('big')
    expect(lines[2]).toContain('small')
    expect(lines[3]).toContain('quiet')
    expect(lines[3]).toContain('—')
    expect(lines[3]).not.toMatch(/\b0\.0%/)
  })

  it('shows the history window, so a flapping entry is visible without a browser', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      {
        status: 200,
        body: {
          servers: [
            { id: 'steady', workspaceId: 'default', label: 'steady', status: 'running', cpuPercent: 0.4, rssBytes: 40 * 1024 * 1024, processes: 1, crashes: 0, uptimeRatio: 1 },
            { id: 'flaps', workspaceId: 'default', label: 'flaps', status: 'crashed', crashes: 9, uptimeRatio: 0.25 },
            { id: 'loops', workspaceId: 'default', label: 'loops', status: 'running', restarts: 37, crashes: 0, uptimeRatio: 0.9 },
          ],
          sampledAt: Date.now(),
        },
      },
    ))

    const result = await runCli(['usage'])

    expect(result.status, result.stderr).toBe(0)
    const lines = result.stdout.trim().split('\n')
    expect(lines[0]).toContain('CRASH')
    expect(lines[1]).toContain('steady')
    expect(lines[2]).toContain('flaps')
    expect(lines[2]).toMatch(/\b9\b/)
    expect(lines[2]).toContain('25%')
    expect(lines[0]).toContain('STARTS')
    expect(lines.find(line => line.includes('loops'))).toMatch(/\b37\b/)
  })

  it('names the column STARTS, so it cannot be read as the API\'s crash budget', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      {
        status: 200,
        body: {
          servers: [
            { id: 'fresh', workspaceId: 'default', label: 'fresh', status: 'running', restarts: 1, crashes: 0, uptimeRatio: 1 },
          ],
          sampledAt: Date.now(),
        },
      },
    ))

    const result = await runCli(['usage'])
    expect(result.status, result.stderr).toBe(0)
    const header = result.stdout.split('\n')[0]!
    expect(header).toContain('STARTS')
    expect(header, 'RESTARTS is the API\'s crash-budget field, a different number').not.toContain('RESTARTS')
  })

  it('reports the count as `starts` in --json too, dropping the wire name', async () => {
    writeRuntime(await panel(
      { status: 200, body: { ok: true } },
      {
        status: 200,
        body: {
          servers: [
            { id: 'a', workspaceId: 'default', label: 'a', status: 'running', restarts: 5, crashes: 2 },
            { id: 'b', workspaceId: 'default', label: 'b', status: 'running', starts: 7, crashes: 0 },
            { id: 'c', workspaceId: 'default', label: 'c', status: 'stopped' },
          ],
          sampledAt: 1_700_000_000_000,
        },
      },
    ))

    const result = await runCli(['usage', '--json'])
    expect(result.status, result.stderr).toBe(0)
    const body = JSON.parse(result.stdout) as { servers: Array<Record<string, unknown>>, sampledAt?: number }
    const byId = new Map(body.servers.map(server => [server.id as string, server]))
    expect(byId.get('a')!.starts).toBe(5)
    expect(byId.get('a')).not.toHaveProperty('restarts')
    expect(byId.get('b')!.starts).toBe(7)
    expect(byId.get('c')).not.toHaveProperty('starts')
    expect(body.sampledAt, 'the rest of the document is passed through').toBe(1_700_000_000_000)
  })
})

it('stops a batch after a process crashes and leaves remaining entries untouched', async () => {
  const servers = ['web', 'db'].map(id => ({ id, status: 'stopped', config: { id, enabled: true, dependsOn: [] } }))
  writeRuntime(await panel(
    { status: 200, body: { ok: true } },
    { status: 200, body: { id: 'web', status: 'crashed', lastError: 'exited immediately' } },
    { status: 200, body: { workspaceId: 'dev', servers } },
  ))
  const result = await runCli(['bulk', 'start', 'web,db', '-w', 'dev', '--apply'])
  expect(result.status).toBe(1)
  expect(JSON.parse(result.stdout).entries).toMatchObject([
    { id: 'web', result: 'failed', error: expect.stringContaining('exited immediately') },
    { id: 'db', result: 'skipped' },
  ])
})
