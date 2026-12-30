import type { JobsService, JobsServiceOptions } from '#src/services/jobs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'

const dirs: string[] = []
const services: JobsService[] = []
const originalHome = process.env.HHOSTED_HOME

afterEach(async () => {
  await Promise.all(services.splice(0).map(service => service.shutdown()))
  vi.useRealTimers()
  if (originalHome === undefined)
    delete process.env.HHOSTED_HOME
  else
    process.env.HHOSTED_HOME = originalHome
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

const node = process.execPath

interface Workspace {
  service: JobsService
  dir: string
  file: string
  /** A second service over the same files: the panel after a restart. */
  restart: (options?: Partial<JobsServiceOptions>) => Promise<JobsService>
}

/** vi.resetModules() is load-bearing: paths.ts resolves dataRoot at import, so each case re-imports its own home. */
async function workspace(jobs: Array<Record<string, unknown>>, options: Partial<JobsServiceOptions> = {}): Promise<Workspace> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-jobsrun-'))
  dirs.push(dir)
  process.env.HHOSTED_HOME = dir
  const hh = path.join(dir, '.hh', 'default')
  fs.mkdirSync(hh, { recursive: true })
  const file = path.join(hh, 'jobs.config.json')
  fs.writeFileSync(file, JSON.stringify({
    meta: { writtenBy: 'test', schema: 2 },
    jobs: jobs.map(job => ({ command: node, args: ['-e', ''], schedule: '0 3 * * *', ...job })),
  }))
  vi.resetModules()
  const { JobsService: Fresh } = await import('#src/services/jobs')
  const make = (extra: Partial<JobsServiceOptions> = {}): JobsService => {
    const service = new Fresh({ workspaceId: 'default', watch: false, ...options, ...extra })
    services.push(service)
    return service
  }
  const service = make()
  return {
    service,
    dir,
    file,
    restart: async (extra) => {
      await service.shutdown()
      return make(extra)
    },
  }
}

const wait = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

describe('running a job', () => {
  it('answers the outcome of a successful run, and lists it as the last run', async () => {
    const { service } = await workspace([{ id: 'ok', args: ['-e', 'process.exitCode = 0'] }])
    const run = await service.run('ok')
    expect(run).toMatchObject({ outcome: 'ok', exitCode: 0, trigger: 'manual' })
    expect(run?.endedAt).toBeTypeOf('number')

    const [listed] = service.list()
    expect(listed?.last).toMatchObject({ runId: run!.runId, outcome: 'ok', exitCode: 0 })
    expect(listed?.lastExitCode, 'kept for older clients').toBe(0)
    expect(listed?.running).toBe(false)
  })

  it('answers a non-zero code as a failed outcome, not an exception', async () => {
    const { service } = await workspace([{ id: 'bad', args: ['-e', 'process.exitCode = 7'] }])
    expect(await service.run('bad')).toMatchObject({ outcome: 'failed', exitCode: 7 })
  })

  it('says a run ended at its timeout, distinct from a failure, and in seconds', async () => {
    const { service } = await workspace([{ id: 'hung', args: ['-e', 'setTimeout(() => {}, 30000)'], timeoutSeconds: 1 }])
    const run = await service.run('hung')
    expect(run?.outcome).toBe('timeout')
    const text = (await service.readLog('hung', 100)).map(line => line.text).join('\n')
    expect(text).toMatch(/exceeded its 1s timeout/)
    expect(text).toMatch(/timed out: it was still going after 1s/)
    expect(text).not.toMatch(/exit code SIGTERM|0 min/)
  })

  it('expands {dataRoot} and {home} as a server does, even when the env says otherwise', async () => {
    const { service, dir } = await workspace([{
      id: 'vars',
      args: ['-e', 'console.log("V=" + process.argv.slice(1).join("|"))', '{dataRoot}', '{home}'],
    }])
    // The state root is fixed at import; a later env change must not reach the expansion.
    process.env.HHOSTED_HOME = `${dir}${path.sep}elsewhere`
    await service.run('vars')
    const lines = await service.readLog('vars', 100)
    expect(lines.map(line => line.text)).toContain(`V=${path.resolve(dir)}|${os.homedir()}`)
  })

  it('refuses a second run while one is in flight, and an unknown job', async () => {
    const { service } = await workspace([{ id: 'slow', args: ['-e', 'setTimeout(() => {}, 5000)'] }])
    expect(service.start('ghost')).toEqual({ ok: false, reason: 'unknown' })

    const first = service.start('slow')
    expect(first.ok).toBe(true)
    expect(service.start('slow'), 'one run per job at a time').toEqual({ ok: false, reason: 'running' })
    expect(service.list()[0]?.current).toMatchObject({ trigger: 'manual' })
    await service.stop('slow')
  })

  it('marks a stopped run cancelled rather than failed', async () => {
    const { service } = await workspace([{ id: 'slow', args: ['-e', 'setTimeout(() => {}, 30000)'] }])
    const started = service.start('slow')
    await wait(150)
    expect(await service.stop('slow')).toBe(true)
    expect(started.ok && (await started.finished).outcome).toBe('cancelled')
    expect(await service.stop('slow'), 'nothing to stop afterwards').toBe(false)
  })

  it('reports a command that cannot start as its own outcome', async () => {
    const { service } = await workspace([{ id: 'nope', command: 'hh-no-such-program-anywhere', args: [] }])
    const run = await service.run('nope')
    expect(run?.outcome).toBe('spawn-error')
    expect(run?.error).toBeTypeOf('string')
  })
})

describe('the run history', () => {
  it('survives a restart, so a restarted panel knows when each job last ran', async () => {
    const { service, restart } = await workspace([{ id: 'nightly' }])
    const run = await service.run('nightly')
    const again = await restart()
    expect(again.runs('nightly').map(entry => entry.runId)).toEqual([run!.runId])
    expect(again.list()[0]?.last?.runId).toBe(run!.runId)
  })

  it('feeds the scheduler after a restart: no catch-up when the last run covers the occurrence', async () => {
    const { service, restart } = await workspace([{ id: 'often', schedule: '* * * * *' }])
    await service.run('often')
    const again = await restart()
    const started = vi.spyOn(again, 'start')
    // The tick right after a restart: this minute's occurrence began before the run, and is covered by it.
    again.tick()
    expect(started).not.toHaveBeenCalled()
  })

  it('marks a run the panel never saw end as interrupted', async () => {
    const { service, restart } = await workspace([{ id: 'slow', args: ['-e', 'setTimeout(() => {}, 30000)'] }])
    const started = service.start('slow')
    expect(started.ok).toBe(true)
    // A crash: nothing finishes the record, and the next panel reads it.
    const ledger = fs.readdirSync(path.join(path.dirname(path.dirname(service.path)), 'default', '.state', 'jobs'))
    expect(ledger).toEqual(['slow.runs.jsonl'])
    const again = await (async () => {
      vi.resetModules()
      const { JobsService: Fresh } = await import('#src/services/jobs')
      const next = new Fresh({ workspaceId: 'default', watch: false })
      services.push(next)
      return next
    })()
    expect(again.runs('slow')[0]?.outcome).toBe('interrupted')
    // The run never ended in this process, so it has no end time — but it is still the job's last run,
    // and a Jobs page that hides it shows an older run as if nothing had happened since.
    const entry = again.viewOf('slow')
    expect(entry?.last?.outcome).toBe('interrupted')
    await restart()
  })

  it('keeps only the last runs', async () => {
    const { service } = await workspace([{ id: 'quick' }])
    for (let index = 0; index < 52; index += 1)
      await service.run('quick')
    expect(service.runs('quick')).toHaveLength(50)
  }, 60_000)

  it('serves one run with exactly the lines it wrote', async () => {
    const { service } = await workspace([{ id: 'twice', args: ['-e', 'console.log("run says " + process.pid)'] }])
    const first = await service.run('twice')
    const second = await service.run('twice')
    const detail = await service.runDetail('twice', first!.runId)
    const texts = detail!.lines.map(line => line.text)
    expect(texts[0]).toMatch(new RegExp(`run ${first!.runId} started`))
    expect(texts.at(-1)).toMatch(new RegExp(`run ${first!.runId} finished`))
    expect(texts.filter(text => text.startsWith('run says'))).toHaveLength(1)
    expect(texts.join('\n')).not.toContain(second!.runId)
    expect(await service.runDetail('twice', 'nope')).toBeNull()
  })

  it('never attributes a full tail of retry output to an older failure', async () => {
    const { service } = await workspace([{ id: 'sync', args: ['-e', 'process.exitCode = 3'] }])
    const first = await service.run('sync')
    service.update('sync', { args: ['-e', 'console.log("retry\\n".repeat(5100))'] })
    const retry = await service.run('sync')
    const recent = await service.runDetail('sync', retry!.runId)
    expect(recent?.truncated).toBe(true)
    expect(recent?.lines[0]?.text).toBe('retry')
    const older = await service.runDetail('sync', first!.runId)
    expect(older?.run.outcome).toBe('failed')
    expect(older?.lines).toHaveLength(0)
  })

  it('stops at the next start when the first end marker is missing', async () => {
    const { service } = await workspace([{ id: 'sync', args: ['-e', 'console.log("first")'] }])
    const first = await service.run('sync')
    const file = service.logPath('sync')
    const lines = fs.readFileSync(file, 'utf8').trimEnd().split('\n')
    expect(lines.pop()).toContain(`run ${first!.runId} finished`)
    fs.writeFileSync(file, `${lines.join('\n')}\n`)
    service.update('sync', { args: ['-e', 'console.log("second")'] })
    await service.run('sync')
    const result = await service.runDetail('sync', first!.runId)
    expect(result?.lines.map(line => line.text)).toEqual([expect.stringContaining(first!.runId), 'first'])
  })

  it('keeps two runs apart even when one ends in the millisecond the next starts', async () => {
    const { service } = await workspace([{ id: 'fast', args: ['-e', 'console.log("hi")'] }])
    const clock = vi.spyOn(Date, 'now').mockReturnValue(1_800_000_000_000)
    try {
      const first = await service.run('fast')
      const second = await service.run('fast')
      const texts = (await service.runDetail('fast', first!.runId))!.lines.map(line => line.text)
      expect(texts.at(-1)).toMatch(new RegExp(`run ${first!.runId} finished`))
      expect(texts.join('\n')).not.toContain(second!.runId)
    }
    finally {
      clock.mockRestore()
    }
  })
})

describe('the view', () => {
  it('answers the next run from the schedule, and none for a disabled job', async () => {
    const { service } = await workspace([{ id: 'on' }, { id: 'off', enabled: false }])
    const [on, off] = service.list()
    expect((on?.nextRunAt ?? 0) > Date.now()).toBe(true)
    expect(off?.nextRunAt, 'a disabled job is not going to run').toBeNull()
  })

  it('lists a broken entry with its problem, and still runs the others', async () => {
    const { service } = await workspace([{ id: 'typo', schedule: '0 99 * * *' }, { id: 'fine' }])
    const [typo, fine] = service.list()
    expect(typo?.problem).toMatch(/hour/)
    expect(typo?.nextRunAt).toBeNull()
    expect(fine?.problem).toBeUndefined()
    expect(service.start('typo')).toEqual({ ok: false, reason: 'unknown' })
    expect((await service.run('fine'))?.outcome).toBe('ok')
  })

  it('reads the jobs file once, not on every listing', async () => {
    const { service } = await workspace([{ id: 'a' }, { id: 'b' }])
    service.list()
    const reads = vi.spyOn(fs, 'readFileSync')
    const stats = vi.spyOn(fs, 'statSync')
    for (let index = 0; index < 5; index += 1) {
      service.list()
      service.tick()
    }
    expect(reads).not.toHaveBeenCalled()
    expect(stats).not.toHaveBeenCalled()
  })

  it('tells a page where the log is', async () => {
    const { service } = await workspace([{ id: 'located' }])
    expect(service.list()[0]?.logPath?.endsWith('located.log')).toBe(true)
  })
})

describe('changing a job', () => {
  it('goes through the service, so the state frame hears of it', async () => {
    const onStateChange = vi.fn()
    const { service } = await workspace([], { onStateChange })
    service.create({ id: 'fresh', command: node, schedule: '0 4 * * *' })
    service.update('fresh', { enabled: false })
    expect(onStateChange).toHaveBeenCalledTimes(2)
    expect(service.list()[0]).toMatchObject({ id: 'fresh', enabled: false, timeoutSeconds: 3600, catchUp: true })
  })

  it('removes a running job only after its run has ended, then its history, log and secrets', async () => {
    const forget = vi.fn()
    const { service, dir } = await workspace([{ id: 'busy', args: ['-e', 'console.log("working"); setTimeout(() => {}, 30000)'] }], { secrets: { read: () => ({}), forget } })
    const started = service.start('busy')
    await wait(200)
    expect(await service.remove('busy')).toBe(true)
    // By the time remove answers, the run is over and nothing it owned is left.
    expect(service.isRunning('busy')).toBe(false)
    expect(started.ok && (await started.finished).outcome).toBe('cancelled')
    expect(service.list()).toEqual([])
    expect(fs.existsSync(path.join(dir, '.hh', 'default', '.state', 'jobs', 'busy.runs.jsonl'))).toBe(false)
    expect(await service.readLog('busy', 100)).toEqual([])
    expect(forget).toHaveBeenCalledWith('busy')
    // Nothing the finished run did afterwards brought them back.
    await wait(400)
    expect(await service.readLog('busy', 100)).toEqual([])
    expect(fs.existsSync(path.join(dir, '.hh', 'default', '.state', 'jobs', 'busy.runs.jsonl'))).toBe(false)
  })
})

describe('logs', () => {
  it('keeps a job\'s output even when the workspace keeps no server logs', async () => {
    const { service } = await workspace([{ id: 'quiet', args: ['-e', 'console.log("kept")'] }], { logs: () => ({ persist: false, maxBytes: 100_000, keep: 1 }) })
    await service.run('quiet')
    const texts = (await service.readLog('quiet', 100)).map(line => line.text)
    expect(texts).toContain('kept')
    expect(texts.some(text => /started \(by hand\)/.test(text)), 'a run says it started').toBe(true)
  })

  it('keeps job logs apart by id', async () => {
    const { service } = await workspace([
      { id: 'first', args: ['-e', 'console.log("from first")'] },
      { id: 'second', args: ['-e', 'console.log("from second")'] },
    ])
    await service.run('first')
    await service.run('second')
    expect((await service.readLog('first', 100)).map(line => line.text)).not.toContain('from second')
    expect((await service.readLog('second', 100)).map(line => line.text)).toContain('from second')
  })
})

describe('shutdown', () => {
  it('stops a run first and writes its end before the logs close', async () => {
    const { service } = await workspace([{ id: 'slow', args: ['-e', 'setTimeout(() => {}, 30000)'] }])
    const started = service.start('slow')
    await wait(150)
    await service.shutdown()
    expect(started.ok && (await started.finished).outcome).toBe('interrupted')
    const texts = (await service.readLog('slow', 100)).map(line => line.text)
    expect(texts.at(-1)).toMatch(/ended after .*: the panel stopped/)
  })
})
