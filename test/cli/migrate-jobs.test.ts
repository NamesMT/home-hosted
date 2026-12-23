import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { runCli } from '../support/run-cli'

const dirs: string[] = []

afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function homeWithJob(extra: Record<string, unknown> = {}): { home: string, servers: string, jobs: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-jobs-'))
  dirs.push(home)
  const workspace = path.join(home, '.hh', 'default')
  fs.mkdirSync(workspace, { recursive: true })
  fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: 1 },
    workspaces: [{ id: 'default', label: 'Default' }],
    defaultId: 'default',
  }))
  const servers = path.join(workspace, 'servers.config.json')
  fs.writeFileSync(servers, JSON.stringify({
    meta: { writtenBy: 'test', schema: 1 },
    servers: [
      { id: 'web', command: 'node', args: ['server.js'], port: 4000 },
      { id: 'nightly', kind: 'job', schedule: '0 3 * * *', command: './backup.sh', args: ['--full'], label: 'Nightly', ...extra },
    ],
  }))
  return { home, servers, jobs: path.join(workspace, 'jobs.config.json') }
}

describe('migrate, with a job still in the servers file', () => {
  it('moves it to jobs.config.json, keeping what it declared', () => {
    const { home, servers, jobs } = homeWithJob()
    // The setup sets `HHOSTED_HOME` process-wide and it wins over `--home` in the child, so it is pinned to this home.
    const result = runCli(['migrate', '--yes'], { home, env: { HHOSTED_HOME: home } })

    expect(result.output).toContain('moving 1 job(s)')
    const moved = JSON.parse(fs.readFileSync(jobs, 'utf8')) as { jobs: Array<Record<string, unknown>> }
    expect(moved.jobs).toHaveLength(1)
    expect(moved.jobs[0]).toMatchObject({ id: 'nightly', schedule: '0 3 * * *', command: './backup.sh', args: ['--full'], label: 'Nightly' })

    const after = JSON.parse(fs.readFileSync(servers, 'utf8')) as { servers: Array<Record<string, unknown>> }
    expect(after.servers.map(entry => entry.id)).toEqual(['web'])
    expect(after.servers[0]).not.toHaveProperty('kind')
  })

  it('keeps every field a job can have, and names what a job has no place for', async () => {
    const { home, servers, jobs } = homeWithJob({
      description: 'Dumps the database',
      timeoutMs: 90_500,
      catchUp: false,
      enabled: false,
      cwd: './app',
      env: { TARGET: 's3' },
      secretEnv: ['BACKUP_TOKEN'],
      port: 4100,
    })
    const result = runCli(['migrate', '--yes'], { home, env: { HHOSTED_HOME: home } })
    expect(result.status, result.output).toBe(0)

    const { JobStore } = await import('#src/config/jobs')
    // Read by the panel's own store: a field a job does not have would break the entry.
    expect(new JobStore(jobs).read()).toEqual({ fileError: null, entries: [{ ok: true, job: {
      id: 'nightly',
      label: 'Nightly',
      description: 'Dumps the database',
      enabled: false,
      command: './backup.sh',
      args: ['--full'],
      cwd: './app',
      env: { TARGET: 's3' },
      secretEnv: ['BACKUP_TOKEN'],
      schedule: '0 3 * * *',
      timeoutSeconds: 91,
      catchUp: false,
    } }] })
    expect(result.stdout).toMatch(/nightly.*port/)
    expect(fs.readFileSync(`${servers}.bak`, 'utf8')).toContain('4100')
  })

  it('keeps a .bak of the file it rewrites, as the command promises', () => {
    const { home, servers } = homeWithJob()
    runCli(['migrate', '--yes'], { home, env: { HHOSTED_HOME: home } })
    expect(fs.existsSync(`${servers}.bak`), 'the servers file it rewrote').toBe(true)
  })

  it('says what it would do, and writes nothing, with --dry-run', () => {
    const { home, servers, jobs } = homeWithJob()
    const before = fs.readFileSync(servers, 'utf8')
    const result = runCli(['migrate', '--dry-run'], { home, env: { HHOSTED_HOME: home } })

    expect(result.output).toContain('moving 1 job(s)')
    expect(result.output).toContain('nothing was written')
    expect(fs.readFileSync(servers, 'utf8')).toBe(before)
    expect(fs.existsSync(jobs)).toBe(false)
  })

  it('counts a moved job in its summary, rather than saying there was nothing to do', () => {
    const { home } = homeWithJob()

    const real = runCli(['migrate', '--yes'], { home, env: { HHOSTED_HOME: home } })
    expect(real.output).toContain('moved 1 job(s)')
    expect(real.output).not.toContain('nothing to migrate')
    expect(real.output).toContain('1 job(s) moved')
  })

  it('counts a job a dry run would move, rather than saying there was nothing to do', () => {
    const { home } = homeWithJob()

    const rehearsal = runCli(['migrate', '--dry-run'], { home, env: { HHOSTED_HOME: home } })
    expect(rehearsal.output).toContain('1 job(s) would be moved')
    expect(rehearsal.output).not.toContain('nothing to migrate')
  })

  it('leaves a home with no jobs alone', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-nojobs-'))
    dirs.push(home)
    const workspace = path.join(home, '.hh', 'default')
    fs.mkdirSync(workspace, { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      workspaces: [{ id: 'default', label: 'Default' }],
      defaultId: 'default',
    }))
    fs.writeFileSync(path.join(workspace, 'servers.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      servers: [{ id: 'web', command: 'node', port: 4000 }],
    }))

    const result = runCli(['migrate', '--yes'], { home, env: { HHOSTED_HOME: home } })
    expect(result.output).not.toContain('moving')
    expect(fs.existsSync(path.join(workspace, 'jobs.config.json'))).toBe(false)
  })

  it('refuses a job id the jobs file already has, rather than dropping it', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-collide-'))
    dirs.push(home)
    const workspace = path.join(home, '.hh', 'default')
    fs.mkdirSync(workspace, { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      workspaces: [{ id: 'default', label: 'Default' }],
      defaultId: 'default',
    }))
    const servers = path.join(workspace, 'servers.config.json')
    const jobs = path.join(workspace, 'jobs.config.json')
    fs.writeFileSync(servers, JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      servers: [{ id: 'nightly', kind: 'job', schedule: '0 3 * * *', command: './backup.sh', args: ['--full'], secretEnv: ['BACKUP_TOKEN'] }],
    }))
    fs.writeFileSync(jobs, JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'nightly', schedule: '*/5 * * * *', command: '/bin/echo' }],
    }))
    const before = { servers: fs.readFileSync(servers, 'utf8'), jobs: fs.readFileSync(jobs, 'utf8') }

    const result = runCli(['migrate', '--yes'], { home, env: { HHOSTED_HOME: home } })

    expect(result.status, result.output).toBe(1)
    expect(result.stderr).toContain('"nightly"')
    expect(fs.readFileSync(servers, 'utf8')).toBe(before.servers)
    expect(fs.readFileSync(jobs, 'utf8')).toBe(before.jobs)
  })

  it('refuses a colliding dry run too, rather than planning a move it will not make', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-migrate-collide-dry-'))
    dirs.push(home)
    const workspace = path.join(home, '.hh', 'default')
    fs.mkdirSync(workspace, { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      workspaces: [{ id: 'default', label: 'Default' }],
      defaultId: 'default',
    }))
    fs.writeFileSync(path.join(workspace, 'servers.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      servers: [{ id: 'nightly', kind: 'job', schedule: '0 3 * * *', command: './backup.sh' }],
    }))
    fs.writeFileSync(path.join(workspace, 'jobs.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'nightly', schedule: '*/5 * * * *', command: '/bin/echo' }],
    }))

    const result = runCli(['migrate', '--dry-run'], { home, env: { HHOSTED_HOME: home } })
    expect(result.status, result.output).toBe(1)
    expect(result.stderr).toContain('"nightly"')
  })
})

describe('migrate, with a jobs file from before 0.20', () => {
  it('renames timeoutMs to timeoutSeconds, rounding up, and keeps a .bak', () => {
    const { home, servers, jobs } = homeWithJob()
    // Only the jobs file is old: the servers file is already moved.
    fs.writeFileSync(servers, JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, servers: [] }))
    fs.writeFileSync(jobs, JSON.stringify({ meta: { schema: 2 }, jobs: [{ id: 'nightly', command: 'true', schedule: '0 3 * * *', timeoutMs: 90_500 }] }))

    const result = runCli(['migrate', '--yes'], { home, env: { HHOSTED_HOME: home } })
    expect(result.output).toContain('timeoutSeconds')
    const lifted = JSON.parse(fs.readFileSync(jobs, 'utf8')) as { jobs: Array<Record<string, unknown>> }
    expect(lifted.jobs[0]).toMatchObject({ id: 'nightly', timeoutSeconds: 91 })
    expect(lifted.jobs[0]).not.toHaveProperty('timeoutMs')
    expect(fs.existsSync(`${jobs}.bak`)).toBe(true)
  })
})
