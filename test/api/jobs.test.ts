import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import { makeFixture } from './fixture'

describe('the jobs API', () => {
  it('creates a job, lists it, and answers the exit code of a run', async () => {
    const created = await makeFixture()

    const made = await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'hello', command: process.execPath, args: ['-e', 'process.exitCode = 0'], schedule: '0 3 * * *' }),
    })
    expect(made.status).toBe(201)
    const { job } = await made.json() as { job: { id: string, schedule: string, enabled: boolean, nextRunAt: number | null } }
    expect(job.id).toBe('hello')
    expect(job.schedule).toBe('0 3 * * *')
    expect(job.enabled).toBe(true)
    expect(job.nextRunAt).toBeTypeOf('number')

    const listed = await (await created.app.request('/api/jobs')).json() as { jobs: Array<{ id: string }> }
    expect(listed.jobs.map(entry => entry.id)).toEqual(['hello'])
    const one = await created.app.request('/api/jobs/hello')
    expect(await one.json()).toMatchObject({ job: { id: 'hello', schedule: '0 3 * * *' } })
    const missing = await created.app.request('/api/jobs/nope')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toMatchObject({ code: 'UNKNOWN_JOB' })

    const ran = await created.app.request('/api/jobs/hello/run?wait=true', { method: 'POST' })
    expect(ran.status).toBe(200)
    expect(await ran.json()).toMatchObject({ run: { outcome: 'ok', exitCode: 0 } })
    await created.cleanup()
  })

  it('runs on demand before and after adding and clearing a schedule', async () => {
    const created = await makeFixture()
    const headers = { 'content-type': 'application/json' }
    const made = await created.app.request('/api/jobs', {
      method: 'POST',
      headers,
      body: JSON.stringify({ id: 'manual', command: process.execPath, args: ['-e', 'process.exitCode = 0'] }),
    })
    expect(made.status).toBe(201)
    expect(await made.json()).toMatchObject({ job: { schedule: '', nextRunAt: null } })
    const run = () => created.app.request('/api/jobs/manual/run?wait=true', { method: 'POST' })
    expect(await (await run()).json()).toMatchObject({ run: { outcome: 'ok', trigger: 'manual' } })
    const edit = (schedule: string) => created.app.request('/api/jobs/manual', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ schedule }),
    })
    expect(await (await edit('0 3 * * *')).json()).toMatchObject({ job: { nextRunAt: expect.any(Number) } })
    expect(await (await edit('')).json()).toMatchObject({ job: { schedule: '', nextRunAt: null } })
    expect(await (await run()).json()).toMatchObject({ run: { outcome: 'ok', trigger: 'manual' } })
    await created.cleanup()
  })

  it('answers a failing run as 200 with the exit code, because the code is the outcome', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'bad', command: process.execPath, args: ['-e', 'process.exitCode = 3'], schedule: '0 3 * * *' }),
    })

    const ran = await created.app.request('/api/jobs/bad/run?wait=true', { method: 'POST' })
    expect(ran.status).toBe(200)
    const body = await ran.json() as Record<string, unknown>
    expect(body).toMatchObject({ run: { outcome: 'failed', exitCode: 3, signal: null } })

    await created.cleanup()
  })

  it('edits one, and clears a label with null', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'job', command: 'true', schedule: '0 3 * * *', label: 'Nightly' }),
    })

    const patched = await created.app.request('/api/jobs/job', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ label: null, schedule: '30 4 * * *' }),
    })
    expect(patched.status).toBe(200)
    const { job } = await patched.json() as { job: { label?: string, schedule: string } }
    expect(job.schedule).toBe('30 4 * * *')
    expect(job).not.toHaveProperty('label')
    await created.cleanup()
  })

  it('removes one, and answers 404 afterwards', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'gone', command: 'true', schedule: '0 3 * * *' }),
    })

    expect((await created.app.request('/api/jobs/gone', { method: 'DELETE' })).status).toBe(200)
    expect((await created.app.request('/api/jobs/gone/run?wait=true', { method: 'POST' })).status).toBe(404)
    expect((await created.app.request('/api/jobs/gone', { method: 'DELETE' })).status).toBe(404)
    await created.cleanup()
  })

  it('stops a run that is not running, and answers 404 for a job that does not exist', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'stoppable', command: 'true', schedule: '0 3 * * *' }),
    })

    const stopped = await created.app.request('/api/jobs/stoppable/stop', { method: 'POST' })
    expect(stopped.status).toBe(200)
    expect(await stopped.json()).toEqual({ ok: true, stopped: false })

    expect((await created.app.request('/api/jobs')).status).toBe(200)

    const unknown = await created.app.request('/api/jobs/nosuchjob/stop', { method: 'POST' })
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ code: 'UNKNOWN_JOB' })

    await created.cleanup()
  })

  it('refuses a duplicate id with 409, naming why', async () => {
    const created = await makeFixture()
    const body = JSON.stringify({ id: 'twice', command: 'true', schedule: '0 3 * * *' })
    expect((await created.app.request('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body })).status).toBe(201)

    const second = await created.app.request('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body })
    expect(second.status).toBe(409)
    expect(await second.json()).toMatchObject({ code: 'JOB_EXISTS' })
    await created.cleanup()
  })

  it('refuses a schedule that does not parse, and stores nothing', async () => {
    const created = await makeFixture()
    const response = await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'broken', command: 'true', schedule: '0 99 * * *' }),
    })
    expect([400, 409]).toContain(response.status)
    const listed = await (await created.app.request('/api/jobs')).json() as { jobs: unknown[] }
    expect(listed.jobs).toEqual([])
    await created.cleanup()
  })

  it('refuses job fields on a server entry', async () => {
    const created = await makeFixture()
    const response = await created.app.request('/api/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'not-a-job', command: 'true', kind: 'job', schedule: '0 3 * * *' }),
    })
    expect(response.status).toBe(400)
    await created.cleanup()
  })

  it('injects a declared secret into the run, and only a declared one', async () => {
    const created = await makeFixture()
    // The child writes what it saw, so the assertion is about the spawned environment, not the config.
    const out = path.join(created.dir, '.hh', created.defaultId, 'seen.txt')
    const script = `require('node:fs').writeFileSync(${JSON.stringify(out)}, [process.env.BACKUP_TOKEN, process.env.UNDECLARED].map(v => String(v)).join('|'))`
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'secretive', command: process.execPath, args: ['-e', script], secretEnv: ['BACKUP_TOKEN'], schedule: '0 3 * * *' }),
    })

    created.secrets.setJobEnv('secretive', { BACKUP_TOKEN: 'tok-123', UNDECLARED: 'should-not-travel' })

    const listed = await (await created.app.request('/api/jobs')).json() as { jobs: Array<Record<string, unknown>> }
    expect(listed.jobs[0]).toMatchObject({ secretEnv: ['BACKUP_TOKEN'], secretEnvSet: ['BACKUP_TOKEN'] })
    expect(JSON.stringify(listed)).not.toContain('tok-123')

    const ran = await created.app.request('/api/jobs/secretive/run?wait=true', { method: 'POST' })
    expect(ran.status).toBe(200)
    expect(await ran.json()).toMatchObject({ run: { outcome: 'ok', exitCode: 0 } })

    expect(fs.readFileSync(out, 'utf8')).toBe('tok-123|undefined')
    await created.cleanup()
  })

  it('runs a job with no secret once it has been cleared', async () => {
    const created = await makeFixture()
    const out = path.join(created.dir, '.hh', created.defaultId, 'after-clear.txt')
    const script = `require('node:fs').writeFileSync(${JSON.stringify(out)}, String(process.env.GONE))`
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'clearable', command: process.execPath, args: ['-e', script], secretEnv: ['GONE'], schedule: '0 3 * * *' }),
    })
    created.secrets.setJobEnv('clearable', { GONE: 'bye' })

    const cleared = await created.app.request('/api/jobs/clearable/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ unset: ['GONE'] }),
    })
    expect(cleared.status).toBe(200)

    await created.app.request('/api/jobs/clearable/run?wait=true', { method: 'POST' })
    expect(fs.readFileSync(out, 'utf8')).toBe('undefined')
    await created.cleanup()
  })

  it('refuses a value for a name the job does not declare, and names the fix', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'plain', command: process.execPath, args: ['-e', ''], schedule: '0 3 * * *' }),
    })

    const refused = await created.app.request('/api/jobs/plain/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { NOT_DECLARED: 'x' } }),
    })
    expect(refused.status).toBe(400)
    const body = await refused.json() as { message: string }
    expect(body.message).toContain('NOT_DECLARED')
    expect(body.message).toContain('secretEnv')
    await created.cleanup()
  })

  it('404s a job\'s secrets for a job that does not exist', async () => {
    const created = await makeFixture()
    const response = await created.app.request('/api/jobs/nope/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { A: 'b' } }),
    })
    expect(response.status).toBe(404)
    await created.cleanup()
  })

  /** Both resolve `secretEnv` by id through one workspace secrets store, and a job log is a `read` route. */
  it('does not hand a server\'s secret to the job that shares its id', async () => {
    const created = await makeFixture()
    const out = path.join(created.dir, '.hh', created.defaultId, 'collision.txt')
    const script = `require('node:fs').writeFileSync(${JSON.stringify(out)}, String(process.env.DB_PASS))`

    await created.app.request('/api/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'nightly', command: process.execPath, args: ['-e', ''], secretEnv: ['DB_PASS'] }),
    })
    const written = await created.app.request('/api/servers/nightly/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { DB_PASS: 'server-only-value' } }),
    })
    expect(written.status).toBe(200)

    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'nightly', command: process.execPath, args: ['-e', script], secretEnv: ['DB_PASS'], schedule: '0 3 * * *' }),
    })

    const listed = await (await created.app.request('/api/jobs')).json() as { jobs: Array<{ secretEnvSet?: string[] }> }
    expect(listed.jobs[0]?.secretEnvSet ?? [], 'a job nobody gave a value must not report one').toEqual([])
    expect(created.secrets.jobEnv('nightly')).toEqual({})
    expect(created.secrets.serverEnv('nightly'), 'the server keeps its own').toEqual({ DB_PASS: 'server-only-value' })

    const ran = await created.app.request('/api/jobs/nightly/run?wait=true', { method: 'POST' })
    expect(ran.status).toBe(200)
    expect(fs.readFileSync(out, 'utf8'), 'the server\'s value must not reach the job').toBe('undefined')
    await created.cleanup()
  })

  it('serves a run\'s own output under the job id', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'noisy',
        command: process.execPath,
        args: ['-e', 'console.log("backup starting"); console.error("disk full")'],
        schedule: '0 3 * * *',
      }),
    })

    const ran = await created.app.request('/api/jobs/noisy/run?wait=true', { method: 'POST' })
    expect(ran.status).toBe(200)

    const log = await created.app.request('/api/jobs/noisy/log')
    expect(log.status).toBe(200)
    const body = await log.json() as { jobId: string, enabled: boolean, lines: Array<{ stream: string, text: string }> }
    expect(body.jobId).toBe('noisy')
    expect(body.enabled).toBe(true)
    const texts = body.lines.map(line => line.text)
    expect(texts).toContain('backup starting')
    expect(texts).toContain('disk full')
    expect(body.lines.find(line => line.text === 'disk full')?.stream).toBe('stderr')
    expect(texts.some(text => /finished in \d+s/.test(text))).toBe(true)
    await created.cleanup()
  })

  it('filters a job log by stream and by search, and 404s an unknown job', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        id: 'mixed',
        command: process.execPath,
        args: ['-e', 'console.log("all good"); console.error("it broke")'],
        schedule: '0 3 * * *',
      }),
    })
    await created.app.request('/api/jobs/mixed/run?wait=true', { method: 'POST' })

    const stderrOnly = await (await created.app.request('/api/jobs/mixed/log?stream=stderr')).json() as { lines: Array<{ text: string }> }
    expect(stderrOnly.lines.map(line => line.text)).toContain('it broke')
    expect(stderrOnly.lines.map(line => line.text)).not.toContain('all good')

    const searched = await (await created.app.request('/api/jobs/mixed/log?search=BROKE')).json() as { lines: Array<{ text: string }> }
    expect(searched.lines.map(line => line.text)).toEqual(['it broke'])

    const refused = await created.app.request('/api/jobs/mixed/log?tail=3')
    expect(refused.status).toBe(400)

    const missing = await created.app.request('/api/jobs/nope/log')
    expect(missing.status).toBe(404)
    await created.cleanup()
  })

  it('answers a job that never ran with an empty log, not a 404', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'idle', command: process.execPath, args: ['-e', ''], schedule: '0 3 * * *' }),
    })

    const log = await created.app.request('/api/jobs/idle/log')
    expect(log.status).toBe(200)
    const body = await log.json() as { lines: unknown[] }
    expect(body.lines).toEqual([])
    await created.cleanup()
  })

  it('drops its stored secret values when the job is removed, so a re-declared id starts clean', async () => {
    const created = await makeFixture()
    const declare = async (): Promise<void> => {
      await created.app.request('/api/jobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'leaky', command: process.execPath, args: ['-e', ''], schedule: '0 3 * * *', secretEnv: ['STALE_KEY'] }),
      })
    }
    await declare()
    const written = await created.app.request('/api/jobs/leaky/secrets', {
      method: 'PUT',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ set: { STALE_KEY: 'THE OLD JOB VALUE' } }),
    })
    expect(written.status).toBe(200)
    const before = await (await created.app.request('/api/jobs')).json() as { jobs: Array<{ id: string, secretEnvSet?: string[] }> }
    expect(before.jobs.find(job => job.id === 'leaky')?.secretEnvSet).toEqual(['STALE_KEY'])

    expect((await created.app.request('/api/jobs/leaky', { method: 'DELETE' })).status).toBe(200)
    await declare()

    const after = await (await created.app.request('/api/jobs')).json() as { jobs: Array<{ id: string, secretEnvSet?: string[] }> }
    expect(after.jobs.find(job => job.id === 'leaky')?.secretEnvSet ?? [], 'the removed job\'s values must not survive under the same id').toEqual([])
    await created.cleanup()
  })

  it('drops the log when the job is removed, so a re-declared id starts clean', async () => {
    const created = await makeFixture()
    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'gone', command: process.execPath, args: ['-e', 'console.log("old run")'], schedule: '0 3 * * *' }),
    })
    await created.app.request('/api/jobs/gone/run?wait=true', { method: 'POST' })
    await created.app.request('/api/jobs/gone', { method: 'DELETE' })

    await created.app.request('/api/jobs', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'gone', command: process.execPath, args: ['-e', ''], schedule: '0 3 * * *' }),
    })
    const log = await (await created.app.request('/api/jobs/gone/log')).json() as { lines: Array<{ text: string }> }
    expect(log.lines.map(line => line.text)).not.toContain('old run')
    await created.cleanup()
  })

  describe('over the local channel', () => {
    const local = { 'x-home-hosted-token': 'runtime-token' }

    async function withJob(secretEnv: string[] = ['BACKUP_TOKEN']) {
      const created = await makeFixture()
      await created.app.request('/api/jobs', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ id: 'nb', command: process.execPath, args: ['-e', ''], schedule: '0 3 * * *', secretEnv }),
      })
      return created
    }

    it('writes the job map, and the view reports the name as set', async () => {
      const created = await withJob()
      const written = await created.app.request('/_hh/jobs/secrets/nb', {
        method: 'POST',
        headers: { ...local, 'content-type': 'application/json' },
        body: JSON.stringify({ set: { BACKUP_TOKEN: 'tok-1' } }),
      })
      expect(written.status).toBe(200)
      expect(await written.json()).toEqual({ ok: true })

      const listed = await (await created.app.request('/api/jobs')).json() as { jobs: Array<{ id: string, secretEnvSet: string[] }> }
      expect(listed.jobs[0]!.secretEnvSet).toEqual(['BACKUP_TOKEN'])
      expect(JSON.stringify(listed)).not.toContain('tok-1')
      await created.cleanup()
    })

    it('refuses a name the job does not declare', async () => {
      const created = await withJob()
      const refused = await created.app.request('/_hh/jobs/secrets/nb', {
        method: 'POST',
        headers: { ...local, 'content-type': 'application/json' },
        body: JSON.stringify({ set: { NOPE: 'x' } }),
      })
      expect(refused.status).toBe(400)
      expect(await refused.text()).toContain('NOPE')
      await created.cleanup()
    })

    it('answers an unknown job with UNKNOWN_JOB, and refuses a missing token', async () => {
      const created = await withJob()
      const unknown = await created.app.request('/_hh/jobs/secrets/ghost', {
        method: 'POST',
        headers: { ...local, 'content-type': 'application/json' },
        body: JSON.stringify({ set: {} }),
      })
      expect(unknown.status).toBe(404)
      expect(await unknown.json()).toMatchObject({ code: 'UNKNOWN_JOB' })

      const noToken = await created.app.request('/_hh/jobs/secrets/nb', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ set: { BACKUP_TOKEN: 'x' } }),
      })
      expect(noToken.status).toBe(403)
      await created.cleanup()
    })
  })
})

describe('runs over the API', () => {
  const declare = async (app: { request: (path: string, init?: RequestInit) => Response | Promise<Response> }, body: Record<string, unknown>): Promise<void> => {
    const made = await app.request('/api/jobs', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ schedule: '0 3 * * *', ...body }) })
    expect(made.status).toBe(201)
  }

  it('answers 202 with a runId at once, and 409 while that run is in flight', async () => {
    const created = await makeFixture()
    await declare(created.app, { id: 'slow', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'] })

    const started = await created.app.request('/api/jobs/slow/run', { method: 'POST' })
    expect(started.status).toBe(202)
    const { runId } = await started.json() as { runId: string }
    expect(runId).toBeTypeOf('string')

    const again = await created.app.request('/api/jobs/slow/run', { method: 'POST' })
    expect(again.status).toBe(409)
    expect(await again.json()).toMatchObject({ code: 'JOB_RUNNING' })

    const listed = await (await created.app.request('/api/jobs')).json() as { jobs: Array<{ running: boolean, current?: { runId: string } }> }
    expect(listed.jobs[0]).toMatchObject({ running: true, current: { runId } })

    const stopped = await created.app.request('/api/jobs/slow/stop', { method: 'POST' })
    expect(await stopped.json()).toEqual({ ok: true, stopped: true })
    await created.cleanup()
  })

  it('lists the runs, and serves one run with its own lines', async () => {
    const created = await makeFixture()
    await declare(created.app, { id: 'talk', command: process.execPath, args: ['-e', 'console.log("said " + Date.now())'] })
    const first = await (await created.app.request('/api/jobs/talk/run?wait=true', { method: 'POST' })).json() as { runId: string }
    await created.app.request('/api/jobs/talk/run?wait=true', { method: 'POST' })

    const runs = await (await created.app.request('/api/jobs/talk/runs')).json() as { runs: Array<{ runId: string, outcome: string }> }
    expect(runs.runs).toHaveLength(2)
    expect(runs.runs[1]!.runId, 'newest first').toBe(first.runId)

    const detail = await (await created.app.request(`/api/jobs/talk/runs/${first.runId}`)).json() as { run: { runId: string }, lines: Array<{ text: string }> }
    expect(detail.run.runId).toBe(first.runId)
    expect(detail.lines.filter(line => line.text.startsWith('said '))).toHaveLength(1)

    const missing = await created.app.request('/api/jobs/talk/runs/nope')
    expect(missing.status).toBe(404)
    expect(await missing.json()).toMatchObject({ code: 'UNKNOWN_JOB_RUN' })
    await created.cleanup()
  })

  it('removes a running job only once the run has ended', async () => {
    const created = await makeFixture()
    await declare(created.app, { id: 'busy', command: process.execPath, args: ['-e', 'setTimeout(() => {}, 30000)'] })
    await created.app.request('/api/jobs/busy/run', { method: 'POST' })
    const removed = await created.app.request('/api/jobs/busy', { method: 'DELETE' })
    expect(removed.status).toBe(200)
    const listed = await (await created.app.request('/api/jobs')).json() as { jobs: unknown[] }
    expect(listed.jobs).toEqual([])
    await created.cleanup()
  })
})
