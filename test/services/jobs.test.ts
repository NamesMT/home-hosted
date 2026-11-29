import type { JobsService } from '#src/services/jobs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'

const dirs: string[] = []
const originalHome = process.env.HHOSTED_HOME

afterEach(() => {
  if (originalHome === undefined)
    delete process.env.HHOSTED_HOME
  else
    process.env.HHOSTED_HOME = originalHome
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

/** vi.resetModules() is load-bearing: paths.ts resolves dataRoot at import, so each case re-imports its own home. */
async function workspace(jobs: Array<Record<string, unknown>>): Promise<{ service: JobsService, dir: string }> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-jobsrun-'))
  dirs.push(dir)
  // Before `new JobsService`: the store resolves its file path in the constructor.
  process.env.HHOSTED_HOME = dir
  const hh = path.join(dir, '.hh', 'default')
  fs.mkdirSync(hh, { recursive: true })
  fs.writeFileSync(path.join(hh, 'jobs.config.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: 1 },
    jobs: jobs.map(job => ({ enabled: true, command: 'true', args: [], cwd: '.', env: {}, secretEnv: [], timeoutMs: 30_000, schedule: '0 3 * * *', ...job })),
  }))
  vi.resetModules()
  const { JobsService: Fresh } = await import('#src/services/jobs')
  return { service: new Fresh({ workspaceId: 'default' }), dir }
}

describe('running a job', () => {
  it('answers the exit code of a successful run', async () => {
    const { service } = await workspace([{ id: 'ok', command: process.execPath, args: ['-e', 'process.exitCode = 0'] }])
    const record = await service.run('ok')
    expect(record?.exitCode).toBe(0)
    expect(record?.cancelled).toBe(false)
    expect(record?.endedAt).toBeTypeOf('number')
    service.dispose()
  })

  it('answers a non-zero code as a fact, not an exception', async () => {
    const { service } = await workspace([{ id: 'bad', command: process.execPath, args: ['-e', 'process.exitCode = 7'] }])
    const record = await service.run('bad')
    expect(record?.exitCode).toBe(7)
    service.dispose()
  })

  it('records the run, so the next listing shows when it last ran', async () => {
    const { service } = await workspace([{ id: 'ok', command: process.execPath, args: ['-e', ''] }])
    await service.run('ok')
    const [listed] = service.list()
    expect(listed?.lastRunAt).toBeTypeOf('number')
    expect(listed?.lastExitCode).toBe(0)
    expect(listed?.running).toBe(false)
    service.dispose()
  })

  it('expands {dataRoot} and {home} as a server does, even when the env says otherwise', async () => {
    const { service, dir } = await workspace([{
      id: 'vars',
      command: process.execPath,
      args: ['-e', 'console.log("V=" + process.argv.slice(1).join("|"))', '{dataRoot}', '{home}'],
    }])
    // The state root is fixed at import; a later env change must not reach the expansion.
    process.env.HHOSTED_HOME = `${dir}${path.sep}elsewhere`
    await service.run('vars')
    const lines = await service.readLog('vars', 100)
    expect(lines.map(line => line.text)).toContain(`V=${path.resolve(dir)}|${os.homedir()}`)
    service.dispose()
  })

  it('answers null for an unknown job, and for one already running', async () => {
    const { service } = await workspace([{ id: 'slow', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 5000)'] }])
    expect(await service.run('ghost')).toBeNull()

    const first = service.run('slow')
    // The second call lands inside the first.
    await new Promise(resolve => setTimeout(resolve, 100))
    expect(await service.run('slow'), 'one run per job at a time').toBeNull()
    await service.stop('slow')
    await first
    service.dispose()
  })

  it('marks a stopped run cancelled rather than failed', async () => {
    const { service } = await workspace([{ id: 'slow', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'] }])
    const running = service.run('slow')
    await new Promise(resolve => setTimeout(resolve, 150))

    expect(await service.stop('slow')).toBe(true)
    const record = await running
    expect(record?.cancelled).toBe(true)
    service.dispose()
  })

  it('reports a command that cannot start as a failed run', async () => {
    const { service } = await workspace([{ id: 'nope', command: 'hh-no-such-program-anywhere' }])
    const record = await service.run('nope')
    expect(record?.exitCode).toBeNull()
    expect(await service.stop('nope'), 'nothing to stop afterwards').toBe(false)
    service.dispose()
  })

  it('answers the next run from the schedule, so a page can say when', async () => {
    const { service } = await workspace([{ id: 'nightly', schedule: '0 3 * * *' }])
    const [listed] = service.list()
    expect(listed?.nextRunAt).toBeTypeOf('number')
    expect((listed?.nextRunAt ?? 0) > Date.now()).toBe(true)
    service.dispose()
  })

  it('writes a run\'s output to the job\'s own log, and reads it back', async () => {
    const { service } = await workspace([{ id: 'noisy', command: process.execPath, args: ['-e', 'console.log("hello from the run")'] }])
    await service.run('noisy')

    const lines = await service.readLog('noisy', 100)
    expect(lines.map(line => line.text)).toContain('hello from the run')
    expect(lines.some(line => /finished in \d+s/.test(line.text))).toBe(true)
    service.dispose()
  })

  it('keeps job logs apart by id, and away from each other', async () => {
    const { service } = await workspace([
      { id: 'first', command: process.execPath, args: ['-e', 'console.log("from first")'] },
      { id: 'second', command: process.execPath, args: ['-e', 'console.log("from second")'] },
    ])
    await service.run('first')
    await service.run('second')

    expect((await service.readLog('first', 100)).map(line => line.text)).not.toContain('from second')
    expect((await service.readLog('second', 100)).map(line => line.text)).toContain('from second')
    service.dispose()
  })

  it('has the run\'s lines on disk when `run` resolves, with no wait', async () => {
    const { service } = await workspace([{ id: 'prompt', command: process.execPath, args: ['-e', 'console.log("immediate")'] }])
    await service.run('prompt')
    expect((await service.readLog('prompt', 100)).map(line => line.text)).toContain('immediate')
    service.dispose()
  })

  it('drops the log when the job does, so a re-declared id starts clean', async () => {
    const { service } = await workspace([{ id: 'gone', command: process.execPath, args: ['-e', 'console.log("old run")'] }])
    await service.run('gone')
    expect((await service.readLog('gone', 100)).map(line => line.text)).toContain('old run')

    service.clearLog('gone')
    expect(await service.readLog('gone', 100)).toEqual([])
    service.dispose()
  })

  it('tells a page where the log is, on the view it lists', async () => {
    const { service } = await workspace([{ id: 'located' }])
    const [listed] = service.list()
    expect(listed?.logPath).toBeTypeOf('string')
    expect(listed?.logPath?.endsWith('located.log')).toBe(true)
    service.dispose()
  })
})
