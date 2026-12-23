import { describe, expect, it } from 'vitest'
import { lsLines } from '#src/cli/ls'
import { cliPanelFixture } from '../support/cli-panel-fixture'

/** `spawn`, never `spawnSync`: the panel is a listener in this process, and a sync wait freezes its event loop. */
const { runCli, panel, writeRuntime } = await cliPanelFixture()

function ran(outcome: string, extra: Record<string, unknown> = {}) {
  return { runId: 'r1', run: { runId: 'r1', trigger: 'manual', startedAt: 1_000, endedAt: 3_500, outcome, exitCode: outcome === 'ok' ? 0 : null, signal: null, ...extra } }
}

describe('run, a job now', () => {
  it('posts to the job route and reports how the run ended', async () => {
    const created = await panel(200, JSON.stringify(ran('ok')))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'nightly'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs/nightly/run')
    expect(result.stdout).toContain('ran nightly')
    expect(result.stdout).toContain('finished in 2s')
    expect(result.stdout).toContain('--run r1')
  })

  it('carries the workspace through, and --detach asks for no wait', async () => {
    const created = await panel(202, JSON.stringify({ runId: 'r1' }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'nightly', '--workspace', 'staging', '--detach'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs/nightly/run?detach=true&workspace=staging')
    expect(result.stdout).toContain('started')
    expect(result.stdout, 'the hint reaches the same job').toContain('job log nightly --run r1 -w staging --follow')
  })

  it('names the workspace in the hint after a run', async () => {
    const created = await panel(200, JSON.stringify(ran('ok')))
    writeRuntime(created.url)
    const result = await runCli(['job', 'run', 'nightly', '-w', 'staging'])
    expect(result.stdout).toContain('job log nightly --run r1 -w staging')
  })

  it('names the workspace in the hint after an add', async () => {
    const created = await panel(201, JSON.stringify({ job: { id: 'nightly' } }))
    writeRuntime(created.url)
    const result = await runCli(['job', 'add', 'nightly', '-w', 'staging', '--', 'node', 'x.js'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('job run nightly -w staging')
  })

  it('prints the panel\'s own sentence when a run is refused', async () => {
    const created = await panel(409, JSON.stringify({ code: 'JOB_RUNNING', message: 'job "web" is already running — stop it first' }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'web'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('already running')
  })

  it('exits 1 when the run failed, though the request succeeded', async () => {
    const created = await panel(200, JSON.stringify(ran('failed', { exitCode: 3 })))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'nightly'])
    expect(result.status, result.stdout).toBe(1)
    expect(result.stdout).toContain('exit code 3')
  })

  it('says a timeout is a timeout, not a failure with a signal', async () => {
    const created = await panel(200, JSON.stringify(ran('timeout', { signal: 'SIGTERM' })))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'nightly'])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('timed out')
  })

  it('says the run failed in its --json document, and still exits 1', async () => {
    const created = await panel(200, JSON.stringify(ran('failed', { exitCode: 3 })))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'nightly', '--json'])
    expect(result.status).toBe(1)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ job: 'nightly', ok: false, outcome: 'failed', exitCode: 3 })
  })

  it('exits 1 for a run that was stopped', async () => {
    const created = await panel(200, JSON.stringify(ran('cancelled')))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'nightly'])
    expect(result.status).toBe(1)
    expect(result.stdout).toContain('stopped')
  })

  it('prints one document with --json, so a script reads the outcome', async () => {
    const created = await panel(200, JSON.stringify(ran('ok')))
    writeRuntime(created.url)

    const result = await runCli(['job', 'run', 'nightly', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toMatchObject({ job: 'nightly', ok: true, outcome: 'ok', exitCode: 0, runId: 'r1' })
  })

  it('needs an id, and says where to find one', async () => {
    const result = await runCli(['job', 'run'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('needs a job id')
    expect(result.stderr).toContain('ls')
  })

  it('refuses without a panel rather than running the job unsupervised', async () => {
    const result = await runCli(['job', 'run', 'nightly'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('is not running')
    expect(result.stderr).toContain('up')
  })
})

describe('ls lists the workspace\'s jobs', () => {
  it('reads the jobs over the local channel, not the browser client', async () => {
    const created = await panel(200, JSON.stringify({
      jobs: [
        { id: 'nightly', schedule: '0 3 * * *', enabled: true, running: false, command: '/bin/echo', args: [] },
        { id: 'hourly', schedule: '0 * * * *', enabled: false, running: false, command: '/bin/echo', args: [] },
      ],
    }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'ls'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs')
    expect(result.stdout).toContain('nightly')
    expect(result.stdout).toContain('scheduled')
    expect(result.stdout).toContain('disabled')
  })

  it('says when each job is next due, and labels the columns', async () => {
    const created = await panel(200, JSON.stringify({
      jobs: [
        { id: 'soon', schedule: '0 3 * * *', enabled: true, running: false, nextRunAt: Date.now() + 90 * 60_000, command: '/bin/echo', args: [] },
        { id: 'never', schedule: '0 0 31 4 *', enabled: true, running: false, nextRunAt: null, command: '/bin/echo', args: [] },
        { id: 'off', schedule: '0 3 * * *', enabled: false, running: false, nextRunAt: Date.now() + 90 * 60_000, command: '/bin/echo', args: [] },
      ],
    }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'ls'])
    expect(result.status, result.stderr).toBe(0)
    const [header, soon, never, off] = result.stdout.trim().split('\n')
    expect(header).toMatch(/ID\s+SCHEDULE\s+NEXT\s+LAST\s+STATE/)

    expect(soon).toContain('in 2 hours')
    expect(never).toContain('never')
    expect(off).toContain('—')
    expect(off).toContain('disabled')
  })

  it('carries the workspace through', async () => {
    const created = await panel(200, JSON.stringify({ jobs: [] }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'ls', '--workspace', 'staging'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs?workspace=staging')
  })

  it('prints one document with --json', async () => {
    const jobs = [{ id: 'nightly', schedule: '0 3 * * *', enabled: true, running: false, command: '/bin/echo', args: [] }]
    const created = await panel(200, JSON.stringify({ jobs }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'ls', '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(JSON.parse(result.stdout.trim())).toEqual({ jobs })
  })

  it('says there are none, rather than printing an empty table', async () => {
    const created = await panel(200, JSON.stringify({ jobs: [] }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'ls'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('no jobs declared')
  })

  it('refuses without a panel, since jobs live in the scheduler', async () => {
    const result = await runCli(['job', 'ls'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('is not running')
  })
})

describe('ls lists services, and only services', () => {
  it('has the same four columns whether or not the workspace also has jobs', () => {
    const lines = lsLines([
      { id: 'web', status: null, port: 4000, command: 'node', args: [], autostart: false, persistent: false, enabled: true },
    ])
    expect(lines[0]).toMatch(/^ID +STATUS +PORT +COMMAND$/)
    expect(lines[0]).not.toContain('NEXT RUN')
    expect(lines[1]).toContain('web')
  })
})

describe('log reads a job\'s own output', () => {
  it('reads the job\'s own log over the local channel', async () => {
    const created = await panel(200, JSON.stringify({
      jobId: 'nightly',
      enabled: true,
      sizeBytes: 120,
      files: ['nightly.log'],
      lines: [
        { ts: 1_700_000_000_000, stream: 'stdout', text: 'backup starting' },
        { ts: 1_700_000_000_500, stream: 'stderr', text: 'disk full' },
      ],
    }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'log', 'nightly'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs/nightly/log')
    expect(result.stdout).toContain('backup starting')
    expect(result.stdout).toContain('disk full')
    expect(result.stdout).toContain('stderr')
  })

  it('prints one document with --json, and an empty log is an empty list rather than silence', async () => {
    const created = await panel(200, JSON.stringify({ jobId: 'idle', enabled: true, sizeBytes: 0, files: [], lines: [] }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'log', 'idle', '--json'])
    expect(result.status, result.stderr).toBe(0)
    const body = JSON.parse(result.stdout.trim()) as { job: string, lines: unknown[] }
    expect(body.job).toBe('idle')
    expect(body.lines).toEqual([])
  })

  it('narrows to one run, and asks for it by id', async () => {
    const created = await panel(200, JSON.stringify({ jobId: 'nightly', enabled: true, sizeBytes: 0, files: [], lines: [{ ts: 1, stream: 'stdout', text: 'only this run' }] }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'log', 'nightly', '--run', 'r1'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs/nightly/log?run=r1')
    expect(result.stdout).toContain('only this run')
  })

  it('needs an id, and refuses without a panel', async () => {
    const noId = await runCli(['job', 'log'])
    expect(noId.status).toBe(1)
    expect(noId.stderr).toContain('needs a job id')

    const noPanel = await runCli(['job', 'log', 'nightly'])
    expect(noPanel.status).toBe(1)
    expect(noPanel.stderr).toContain('is not running')
  })

  it('refuses a flag its subcommand does not take', async () => {
    const created = await panel(200, JSON.stringify({ jobs: [] }))
    writeRuntime(created.url)

    for (const argv of [['job', 'ls', '--jsn'], ['job', 'run', 'nightly', '--jsn'], ['job', 'log', 'nightly', '--jsn']]) {
      const result = await runCli(argv)
      expect(result.status, `${argv.join(' ')} — ${result.stdout}${result.stderr}`).toBe(1)
      expect(result.stderr).toContain('Unknown option')
      expect(result.stderr, argv.join(' ')).toContain('did you mean `--json`?')
    }
    expect(created.seen.path).toBeUndefined()
  })

  it('refuses a stray word its subcommand cannot take', async () => {
    const created = await panel(200, JSON.stringify({ jobs: [] }))
    writeRuntime(created.url)

    const result = await runCli(['job', 'ls', 'extra'])
    expect(result.status, `${result.stdout}${result.stderr}`).toBe(1)
    expect(result.stderr).toContain('Unexpected argument')
    expect(created.seen.path).toBeUndefined()
  })
})

describe('stop, enable, disable and runs', () => {
  it('stops the run in flight, and says when nothing was running', async () => {
    const created = await panel(200, JSON.stringify({ ok: true, stopped: false }))
    writeRuntime(created.url)
    const result = await runCli(['job', 'stop', 'nightly'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs/nightly/stop')
    expect(result.stdout).toContain('was not running')
  })

  it('switches a job off through the local channel', async () => {
    const created = await panel(200, JSON.stringify({ job: { id: 'nightly', enabled: false, schedule: '0 3 * * *', command: 'x', args: [], running: false } }))
    writeRuntime(created.url)
    const result = await runCli(['job', 'disable', 'nightly'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/jobs/nightly/enabled')
    expect(result.stdout).toContain('disabled nightly')
  })

  it('lists the runs newest first, each with how it ended', async () => {
    const created = await panel(200, JSON.stringify({ runs: [ran('timeout').run, ran('ok').run] }))
    writeRuntime(created.url)
    const result = await runCli(['job', 'runs', 'nightly'])
    expect(result.status, result.stderr).toBe(0)
    const [, first, second] = result.stdout.trim().split('\n')
    expect(first).toContain('timed out')
    expect(second).toContain('finished')
  })
})
