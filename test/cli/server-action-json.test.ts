import type net from 'node:net'
import http from 'node:http'
import { describe, expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

/** `--json` on `start`, `stop`, `restart <id>` and `free-port`: one document, whatever happened. */
const { runCli, servers, writeRuntime } = await cliPanelFixture()

interface Answer { status: number, body: unknown }

/** Answers reads with `before` until an action arrives, then with `after`. */
async function panel(options: { before?: Answer, actions?: Record<string, Answer>, after?: Answer }): Promise<{ asked: string[] }> {
  const asked: string[] = []
  let acted = false
  const server = http.createServer((req, res) => {
    const action = req.method === 'GET' ? undefined : new URL(req.url!, 'http://x').pathname.split('/').at(-1)!
    const answer = action === undefined
      ? (acted ? options.after : options.before)
      : options.actions?.[action]
    if (action !== undefined) {
      asked.push(action)
      acted ||= action !== 'free-port' || options.actions?.start === undefined
    }
    res.statusCode = answer?.status ?? 404
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(answer?.body ?? {}))
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  writeRuntime(`http://127.0.0.1:${(server.address() as net.AddressInfo).port}`)
  return { asked }
}

function view(status: string, health: string, extra: object = {}): Answer {
  return { status: 200, body: { id: 'web', status, health, lastError: null, config: { port: 4010, health: { startTimeoutMs: 0 } }, ...extra } }
}
const done: Answer = { status: 200, body: { ok: true } }

describe('one document per action', () => {
  it('start: the state it came up in', async () => {
    await panel({ before: view('stopped', 'unknown'), actions: { start: done }, after: view('running', 'healthy') })
    const result = await runCli(['start', 'web', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, id: 'web', workspaceId: 'default', status: 'running', health: 'healthy' })
  })

  it('start: up but unhealthy is still exit 0, and the document says so', async () => {
    await panel({ before: view('stopped', 'unknown'), actions: { start: done }, after: view('running', 'unhealthy') })
    const result = await runCli(['start', 'web', '-w', 'media', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, id: 'web', workspaceId: 'media', status: 'running', health: 'unhealthy' })
  })

  it('start: already running', async () => {
    const { asked } = await panel({ before: view('running', 'healthy') })
    const result = await runCli(['start', 'web', '--json'])
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, already: true, status: 'running' })
    expect(asked).toEqual([])
  })

  it('start: a crash on boot is refused with the reason, in the document only', async () => {
    await panel({ before: view('stopped', 'unknown'), actions: { start: done }, after: view('backoff', 'unknown', { lastError: 'exited with code 1' }) })
    const result = await runCli(['start', 'web', '--json'])
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({ ok: false, id: 'web', workspaceId: 'default', status: 'backoff', health: 'unknown', error: 'server "web" did not stay up — exited with code 1' })
  })

  it('start --free-port: the port step prints nothing of its own', async () => {
    const { asked } = await panel({
      before: view('conflict', 'unknown'),
      actions: { 'free-port': { status: 200, body: { ok: true, port: 4010, terminated: [42], free: true } }, 'start': done },
      after: view('running', 'healthy'),
    })
    const result = await runCli(['start', 'web', '--free-port', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(asked).toEqual(['free-port', 'start'])
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, status: 'running' })
  })

  it('start --free-port: a port that stays taken is the one refusal, and nothing is started', async () => {
    const { asked } = await panel({
      before: view('conflict', 'unknown'),
      actions: { 'free-port': { status: 200, body: { ok: true, port: 4010, skipped: [42], free: false } }, 'start': done },
    })
    const result = await runCli(['start', 'web', '--free-port', '--json'])
    expect(result.status).toBe(1)
    expect(asked).toEqual(['free-port'])
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: false, status: 'conflict', error: expect.stringContaining('still in use') })
  })

  it('stop: the state after it, and who still depends on it', async () => {
    await panel({ before: view('running', 'healthy'), actions: { stop: { status: 200, body: { ok: true, dependents: ['worker'] } } }, after: view('stopped', 'unknown') })
    const result = await runCli(['stop', 'web', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual({ ok: true, id: 'web', workspaceId: 'default', status: 'stopped', health: 'unknown', dependents: ['worker'] })
  })

  it('free-port: which pids went', async () => {
    await panel({ actions: { 'free-port': { status: 200, body: { ok: true, port: 4010, terminated: [42], forced: [], skipped: [], free: true } } }, after: view('stopped', 'unknown') })
    const result = await runCli(['free-port', 'web', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ ok: true, id: 'web', status: 'stopped', port: 4010, terminated: [42], forced: [], skipped: [] })
  })

  it('a refusal carries the panel\'s code and the state it left', async () => {
    await panel({ before: view('running', 'healthy'), actions: { restart: { status: 409, body: { ok: false, error: 'server "web" is disabled', code: 'SERVER_DISABLED' } } }, after: view('stopped', 'disabled') })
    const result = await runCli(['restart', 'web', '--json'])
    expect(result.status).toBe(1)
    expect(result.stderr).toBe('')
    expect(JSON.parse(result.stdout)).toEqual({ ok: false, id: 'web', workspaceId: 'default', status: 'stopped', health: 'disabled', error: 'server "web" is disabled', code: 'SERVER_DISABLED' })
  })

  it('an unknown id, and a panel that is down', async () => {
    const down = await runCli(['start', 'web', '--json'])
    expect(down.status).toBe(1)
    expect(JSON.parse(down.stdout)).toMatchObject({ ok: false, id: 'web', error: expect.stringContaining('not running') })

    await panel({ before: { status: 404, body: { message: 'unknown server "web"', code: 'UNKNOWN_SERVER' } } })
    const unknown = await runCli(['start', 'web', '--json'])
    expect(unknown.status).toBe(1)
    expect(JSON.parse(unknown.stdout)).toMatchObject({ ok: false, code: 'UNKNOWN_SERVER' })
  })
})

describe('restart <id> in words', () => {
  it('says whether it is healthy, or that nothing checks', async () => {
    for (const [health, text] of [['healthy', 'running, healthy'], ['disabled', 'running, no health check'], ['unhealthy', 'running, unhealthy'], ['unknown', 'running, health not known yet']] as const) {
      await panel({ actions: { restart: done }, after: view('running', health) })
      const result = await runCli(['restart', 'web'])
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toContain(`restarted web — ${text}`)
    }
  })

  it('does not promise a health reading for a server with no port', async () => {
    await panel({ actions: { restart: done }, after: view('running', 'unknown', { config: { port: null } }) })
    expect((await runCli(['restart', 'web'])).stdout).toContain('restarted web — running, no health check')
  })
})

it('refuses --json on a bare restart, before anything stops', async () => {
  const { asked } = await panel({})
  // `--print-config` keeps a restart that did go on from starting a panel.
  const result = await runCli(['restart', '--json', '--print-config'])
  expect(result.status).toBe(1)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain('restart --json needs a server id')
  expect(asked).toEqual([])
})
