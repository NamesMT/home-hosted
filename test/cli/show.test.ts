import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, runCli, routes, writeRuntime } = await cliPanelFixture()
const logs = path.join(home, '.hh', 'media', '.logs')
const HOUR = 3_600_000

afterEach(() => fs.rmSync(logs, { recursive: true, force: true }))

function writeHistory(document: unknown): void {
  fs.mkdirSync(logs, { recursive: true })
  fs.writeFileSync(path.join(logs, 'history.json'), typeof document === 'string' ? document : JSON.stringify(document))
}

const event = (ts: number, type: string, detail: string, extra: object = {}, serverId = 'web') => ({ serverId, ts, type, detail, ...extra })

function panelWith(server: Record<string, unknown>) {
  return routes({ '/_hh/api/servers/web': { body: { server: { id: 'web', workspaceId: 'media', config: { command: 'node', port: 6901 }, ...server } } } })
}

const now = Date.now()
const live = [event(now - 60_000, 'start', 'node a.js --token sk-live', { actor: 'user' }), event(now - 1000, 'unhealthy', 'answered 503')]
const view = {
  status: 'running',
  health: 'unhealthy',
  pid: 7,
  url: 'http://localhost:6901',
  startedAt: now - 2 * HOUR,
  unhealthySince: now - 1000,
  lastError: null,
  restartRequired: true,
  history: { windowMs: 24 * HOUR, uptimeRatio: 0.5, lastCrashAt: now - 3 * HOUR, events: live },
}

it('masks a pasted command in spawn failures before truncation', async () => {
  const command = 'node app.js --key private-value'
  writeRuntime((await panelWith({ status: 'crashed', config: { command }, lastError: `spawn ${command} ENOENT` })).url)
  const result = await runCli(['diagnose', 'web', '--json'])
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout).lastError).toBe('spawn node … ENOENT')
})

it('diagnoses dependency issues separately from target health and keeps terminal output on one line per dependency', async () => {
  const dependencies = [
    { id: 'db', status: 'running', health: 'unhealthy' },
    { id: 'queue', status: 'stopped', disabled: true },
    { id: 'bad\n\u001B[31mname', status: 'missing' },
  ]
  const server = { id: 'web', workspaceId: 'media', config: {}, status: 'running', health: 'healthy' }
  writeRuntime((await routes({ '/_hh/api/servers/web': { body: { server, dependencies } } })).url)
  const result = await runCli(['diagnose', 'media/web', '--json'])
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(result.stdout)).toMatchObject({
    dependencies,
    attention: false,
    checks: [expect.stringContaining('disabled'), expect.stringContaining('missing'), expect.stringContaining('startup order')],
  })
  const text = await runCli(['diagnose', 'media/web'])
  expect(text.stdout).toContain('Dependency · bad name · missing')
  expect(text.stdout).not.toContain('\u001B[31m')
})

describe('show with the panel up', () => {
  it('starts with how the server is doing, and ends with its recent events', async () => {
    writeRuntime((await panelWith(view)).url)
    const { status, stdout, stderr } = await runCli(['show', 'media/web'])
    expect(status, stderr).toBe(0)
    expect(stdout).toContain('last error: answered 503')
    expect(stdout).toMatch(/^health unhealthy since \d{4}-.* · up 2h · 50\.0% up in 1d · last crash 3h ago$/m)
    expect(stdout).toMatch(/^restart required: .*restart web -w media`$/m)
    expect(stdout).toMatch(/start +by user$/m)
    expect(stdout).toMatch(/unhealthy +answered 503$/m)
    expect(stdout).not.toContain('sk-live')
  })

  it('names the account and the claimed client, and has no health to report without a port', async () => {
    const origin = { actor: 'agent', via: 'api', account: 'agents', client: 'dsh' }
    writeRuntime((await panelWith({ ...view, health: 'unknown', config: { command: 'node' }, history: { ...view.history, events: [event(now, 'stop', '', origin)] } })).url)
    const { stdout } = await runCli(['show', 'media/web'])
    expect(stdout).toMatch(/stop +by agents · “dsh” · API$/m)
    expect(stdout).not.toContain('health unknown')
  })

  it('claims no health or uptime for a stopped one', async () => {
    writeRuntime((await panelWith({ ...view, status: 'stopped', restartRequired: false, history: undefined })).url)
    const { stdout } = await runCli(['show', 'web', '-w', 'media'])
    expect(stdout).not.toMatch(/health unhealthy|· up|restart required|^events/m)
  })

  it('joins the file with what the panel has not saved yet, once each, and never prints a start\'s detail', async () => {
    writeRuntime((await panelWith(view)).url)
    writeHistory({ version: 2, events: [event(1, 'crash', 'old'), event(2, 'crash', 'not mine', {}, 'api'), { ...live[0], detail: 'as declared' }] })
    const [all, two, plain] = await Promise.all([
      runCli(['show', 'media/web', '--events', '50', '--json']),
      runCli(['show', 'media/web', '--events', '2', '--json']),
      runCli(['show', 'media/web', '--json']),
    ])
    const parsed = JSON.parse(all.stdout)
    expect(parsed.events.map((entry: { type: string, detail: string }) => [entry.type, entry.detail])).toEqual([['crash', 'old'], ['start', ''], ['unhealthy', 'answered 503']])
    expect(JSON.parse(two.stdout).events).toHaveLength(2)
    expect(JSON.parse(plain.stdout)).not.toHaveProperty('events')
    for (const { stdout } of [all, two, plain])
      expect(stdout).not.toMatch(/sk-live|as declared/)
  })
})

describe('show --events with the panel down', () => {
  fs.mkdirSync(path.join(home, '.hh', 'media'), { recursive: true })
  fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'media', label: 'Media' }] }))
  fs.writeFileSync(path.join(home, '.hh', 'media', 'servers.config.json'), JSON.stringify({ meta: { schema: 2 }, servers: [{ id: 'web', command: 'node' }] }))

  it('reads an old file without its start details, and leaves the file alone', async () => {
    writeHistory({ version: 1, events: [event(1, 'start', '--token sk-old'), event(2, 'exit', 'code 0', { runtimeMs: 5000 })] })
    const before = fs.readFileSync(path.join(logs, 'history.json'), 'utf8')
    // `media` is this home's default, so no -w is needed.
    const [text, json] = await Promise.all([runCli(['show', 'web', '--events', '9']), runCli(['show', 'web', '--events', '9', '--json'])])
    expect(text.status, text.stderr).toBe(0)
    expect(text.stdout).toMatch(/exit +code 0 · after 5s$/m)
    expect(text.stdout + json.stdout).not.toContain('sk-old')
    expect(JSON.parse(json.stdout)).toMatchObject({ running: false, events: [{ type: 'start', detail: '' }, { type: 'exit' }] })
    expect(fs.readFileSync(path.join(logs, 'history.json'), 'utf8')).toBe(before)
  })

  it('says there are none, refuses a file it cannot read, and a count that is not one', async () => {
    const none = await runCli(['show', 'web', '--events', '3'])
    expect(none.stdout).toContain('no events recorded')
    writeHistory('{ broken')
    const results = await Promise.all(['3', '0', '-1', 'x'].map(count => runCli(['show', 'web', `--events=${count}`])))
    for (const result of results)
      expect(result).toMatchObject({ status: 1, stdout: '' })
    expect(results[0]!.stderr).toContain('history.json')
    expect(results[1]!.stderr).toContain('--events takes a whole number')
  })
})

it('reports the onset of an active failure even when the transition has left the event window', async () => {
  writeRuntime((await panelWith({ ...view, history: { events: [] } })).url)
  const report = await runCli(['diagnose', 'web', '--json'])
  expect(JSON.parse(report.stdout).unhealthySince).toBe(view.unhealthySince)
  expect((await runCli(['diagnose', 'web'])).stdout).toContain('Unhealthy since:')
})

it.each([true, false])('distinguishes a panel health stop (%s) from an ordinary stop', async (stoppedByPanel) => {
  writeRuntime((await panelWith({ ...view, status: 'stopped', restartRequired: false, stoppedByPanel })).url)
  const report = JSON.parse((await runCli(['diagnose', 'web', '--json'])).stdout)
  expect(report).not.toHaveProperty('unhealthySince')
  expect(report.stoppedByPanel).toBe(stoppedByPanel || undefined)
  expect(report.checks).toEqual(stoppedByPanel ? [expect.stringContaining('failed health checks')] : [])
})

it.each([true, false])('reports crash evidence without attributing an unverified client or promising paused retries (%s)', async (recoveryPaused) => {
  const start = event(now, 'start', 'hidden command', { actor: 'agent', via: 'cli', client: 'hidden client', account: 'hidden account' })
  writeRuntime((await panelWith({ status: 'backoff', exitCode: 0, nextRetryAt: now + 5000, recoveryPaused, history: { events: [start] } })).url)
  const report = await runCli(['diagnose', 'web', '--json'])
  expect(report.stdout).not.toContain('hidden')
  const parsed = JSON.parse(report.stdout)
  expect(parsed).toMatchObject({ exitCode: 0, events: [{ actor: 'agent', via: 'cli' }] })
  expect(parsed.nextRetryAt).toBe(recoveryPaused ? undefined : now + 5000)
  const text = await runCli(['diagnose', 'web'])
  expect(text.stdout).toContain('start agent cli')
  expect(text.stdout.includes('Next retry:')).toBe(!recoveryPaused)
})

it('reports a terminating signal without guessing an exit code', async () => {
  writeRuntime((await panelWith({ status: 'crashed', exitCode: null, exitSignal: 'SIGTERM' })).url)
  const report = JSON.parse((await runCli(['diagnose', 'web', '--json'])).stdout)
  expect(report.exitSignal).toBe('SIGTERM')
  expect(report).not.toHaveProperty('exitCode')
})

it('correlates only the matching workspace and time bucket, with separate daily peaks', async () => {
  const panel = await routes({
    '/_hh/api/servers/web': { body: { server: { ...view, workspaceId: 'media', unhealthySince: 200, config: {} } } },
    '/_hh/api/servers/web/usage': { body: {
      from: 100,
      to: 400,
      bucketMs: 100,
      points: [{ at: 100, cpuAvg: 60, cpuMax: 90, rssMax: 500 }, { at: 200, cpuAvg: 0, cpuMax: 0 }],
    } },
  })
  writeRuntime(panel.url)
  const plain = await runCli(['diagnose', 'web', '--json'])
  expect(JSON.parse(plain.stdout)).not.toHaveProperty('resources')
  expect(panel.asked).toHaveLength(1)
  const report = await runCli(['diagnose', 'web', '--resources', '--json'])
  expect(JSON.parse(report.stdout).resources).toEqual({
    from: 100,
    to: 400,
    bucketMs: 100,
    buckets: 2,
    cpuMax: 90,
    rssMax: 500,
    incident: { ts: 200, type: 'unhealthy', bucket: { at: 200, cpuMax: 0 } },
  })
  expect(panel.asked.at(-1)).toBe('GET /_hh/api/servers/web/usage?workspace=media&hours=24')
})

it('reports gaps without substituting a nearby reading', async () => {
  const panel = await routes({
    '/_hh/api/servers/web': { body: { server: { workspaceId: 'media', config: {}, status: 'crashed', history: { events: [event(200, 'crash', 'private')] } } } },
    '/_hh/api/servers/web/usage': { body: { from: 0, to: 400, bucketMs: 100, points: [{ at: 100, rssMax: 300 }] } },
  })
  writeRuntime(panel.url)
  const result = await runCli(['diagnose', 'media/web', '--resources', '--json'])
  expect(JSON.parse(result.stdout).resources.incident).toEqual({ ts: 200, type: 'crash', bucket: null })
  expect(result.stdout).not.toContain('private')
})

it('preserves the diagnosis when resource history is unavailable', async () => {
  writeRuntime((await panelWith(view)).url)
  const result = await runCli(['diagnose', 'web', '--resources', '--json'])
  expect(JSON.parse(result.stdout)).toMatchObject({ status: 'running', resources: null })
})
