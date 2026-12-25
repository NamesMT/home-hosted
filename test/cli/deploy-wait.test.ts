import type net from 'node:net'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { describe, expect } from 'vitest'
import { cliTest } from '../support/cli-case'
import { writeRunRecord } from '../support/run-record'

type View = Record<string, unknown>

const RUN = 1000
const health = { enabled: true, mode: 'http', startTimeoutMs: 600, intervalMs: 100, timeoutMs: 100, unhealthyThreshold: 2 }
const web = (view: View = {}): View => ({ id: 'web', status: 'running', health: 'healthy', startedAt: RUN, lastError: null, config: { port: 8080, health }, ...view })
const started = { ok: true, restart: { outcome: 'started', startedAt: RUN } }

/** A panel whose deploy answers `answer`; each later read takes the next view, and the last one stays. */
const it = cliTest.extend('panel', async ({ home, onTestFinished }) => async (answer: unknown, views: View[]) => {
  let deployed = false
  let reads = 0
  const server = http.createServer((req, res) => {
    res.setHeader('content-type', 'application/json')
    if (req.method === 'POST')
      deployed = true
    const view = deployed ? views[Math.min(reads, views.length - 1)] : web()
    if (req.method === 'GET' && deployed && req.url!.startsWith('/_hh/servers/web'))
      reads += 1
    res.end(JSON.stringify(req.method === 'POST' ? answer : view))
  })
  onTestFinished(() => {
    server.closeAllConnections()
    server.close()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  writeRunRecord(home, `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, { version: '0.28.0' })
  return { reads: () => reads }
})

describe.concurrent('deploy waits for the server it restarted', () => {
  it('says what it waits for, and ends once the health check passes', async ({ panel, runCli }) => {
    // A start window no busy machine outlasts: an unhealthy verdict inside it does not count.
    const slow = (view: View): View => web({ config: { port: 8080, health: { ...health, startTimeoutMs: 60_000 } }, ...view })
    await panel(started, [slow({ status: 'starting', health: 'unknown' }), slow({ health: 'unknown' }), slow({ health: 'unhealthy' }), slow({})])
    const run = await runCli(['deploy', 'web'])
    expect(run.status, run.output).toBe(0)
    expect(run.stdout).toMatch(/waiting until web is healthy on port 8080, at most \d+s/)
    expect(run.stdout).toContain('deployed web — running, healthy')
  })

  it('exits 1 when the new process crashes, is replaced, is stopped or stays unhealthy, and says the steps succeeded', async ({ panel, runCli }) => {
    const cases: Array<[View, string]> = [
      [web({ status: 'backoff', lastError: 'exited with code 3' }), 'exited with code 3'],
      [web({ startedAt: RUN + 5 }), 'another one was started'],
      [web({ status: 'stopping' }), 'stopped during the wait'],
      [web({ health: 'unhealthy' }), 'unhealthy after'],
      [web({ health: 'unknown' }), 'not healthy after'],
      [web({ health: 'disabled', portState: 'free', config: { port: 8080, health: { ...health, enabled: false } } }), 'nothing answered on port 8080 after'],
    ]
    for (const [view, reason] of cases) {
      await panel(started, [view])
      const run = await runCli(['deploy', 'web'])
      expect(run.status, `${reason}\n${run.output}`).toBe(1)
      expect(run.stderr).toContain('the deploy steps of web succeeded, but the restarted server is not up')
      expect(run.stderr).toContain(reason)
      expect(run.stdout).not.toContain('deployed web')
    }
  })

  it('does not show the log of a crashed server, whose last lines can be the deploy steps\'', async ({ home, panel, runCli }) => {
    await panel(started, [web({ status: 'crashed', lastError: 'code 3' })])
    const logs = path.join(home, '.hh', 'default', '.logs')
    fs.mkdirSync(logs, { recursive: true })
    fs.writeFileSync(path.join(logs, 'web.log'), `${JSON.stringify({ stream: 'stderr', text: '[deploy] npm warn' })}\n`)
    const run = await runCli(['deploy', 'web'])
    expect(run.status).toBe(1)
    expect(run.stderr).toContain('is not up: code 3')
    expect(run.stderr).toContain('logs web')
    expect(run.output).not.toContain('npm warn')
  })

  it('reports a refused restart instead of hiding it, waiting or not', async ({ panel, runCli }) => {
    await panel({ ok: true, restart: { outcome: 'refused', error: 'port 8080 is taken' } }, [web()])
    for (const flags of [[], ['--no-wait']]) {
      const run = await runCli(['deploy', 'web', ...flags])
      expect(run.status).toBe(1)
      expect(run.stderr).toContain('succeeded, but the restart was refused: port 8080 is taken')
    }
    const json = await runCli(['deploy', 'web', '--json'])
    expect(json.status).toBe(1)
    expect(JSON.parse(json.stdout)).toMatchObject({ server: 'web', ok: false, deployed: true, restart: { outcome: 'refused' }, error: expect.stringContaining('port 8080 is taken') })
  })

  it('does not wait with --no-wait, for a restart that was not wanted, or on an older panel', async ({ panel, runCli }) => {
    for (const [answer, flags, note] of [
      [started, ['--no-wait'], 'not waited for'],
      [{ ok: true, restart: { outcome: 'skipped' } }, [], 'not restarted'],
      [{ ok: true }, [], 'older'],
    ] as const) {
      const { reads } = await panel(answer, [web({ status: 'crashed' })])
      const run = await runCli(['deploy', 'web', ...flags])
      expect(run.status, run.output).toBe(0)
      expect(run.stdout).toContain(note)
      expect(reads()).toBe(0)
    }
  })

  it('takes a port that answers as up when the health check is off', async ({ panel, runCli }) => {
    const unchecked = (portState: string): View => web({ health: 'disabled', portState, config: { port: 8080, health: { ...health, enabled: false } } })
    const { reads } = await panel(started, [unchecked('free'), unchecked('in-use')])
    const run = await runCli(['deploy', 'web'])
    expect(run.status, run.output).toBe(0)
    expect(run.stdout).toContain('waiting until web is accepting connections on port 8080')
    expect(reads(), 'running alone was not enough').toBe(2)
  })

  it('takes a server nothing checks as up once it stays running, and prints one document with --json', async ({ panel, runCli }) => {
    await panel(started, [web({ health: 'unknown', config: { port: null, health } })])
    const run = await runCli(['deploy', 'web', '--json'])
    expect(run.status, run.output).toBe(0)
    expect(JSON.parse(run.stdout)).toEqual({ server: 'web', ok: true, deployed: true, restart: { outcome: 'started' }, status: 'running', health: 'unknown' })
  })
})
