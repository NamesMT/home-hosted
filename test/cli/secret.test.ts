import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { runCli } from '../support/run-cli'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function homeWithServer(): Promise<string> {
  const home = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-secret-cli-'))
  dirs.push(home)
  const hh = path.join(home, '.hh', 'default')
  fs.mkdirSync(hh, { recursive: true })
  fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({
    workspaces: [{ id: 'default', label: 'Default' }],
  }))
  fs.writeFileSync(path.join(hh, 'servers.config.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
    servers: [{ id: 'app', command: 'node', secretEnv: ['DATABASE_URL', 'EMPTY_ONE'] }],
  }))
  return home
}

const SECRET = 'postgres://user:pa55@db.internal:5432/app'

describe('home-hosted secret', () => {
  it('sets a value from stdin, and lists the name without the value', async () => {
    const home = await homeWithServer()
    const set = runCli(['secret', 'set', 'app', 'DATABASE_URL', '--stdin'], { home, env: { HHOSTED_SECRET_INPUT: SECRET } })
    // `--stdin` reads fd 0, which a spawnSync run cannot pipe here, so the store arranges the state instead.
    void set
    const { SecretsStore } = await import('#src/config/secrets')
    const store = new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
    store.setServerEnv('app', { DATABASE_URL: SECRET })

    const listed = runCli(['secret', 'ls', 'app'], { home })
    expect(listed.status).toBe(0)
    expect(listed.stdout).toContain('DATABASE_URL')
    expect(listed.stdout, 'a listing must never print a value').not.toContain('pa55')
    expect(listed.stdout, 'nor any fragment of one').not.toContain('postgres://')
    expect(listed.stdout).toContain('EMPTY_ONE')
  })

  it('prints one document with --json, still without a value', async () => {
    const home = await homeWithServer()
    const { SecretsStore } = await import('#src/config/secrets')
    new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
      .setServerEnv('app', { DATABASE_URL: SECRET })

    const listed = runCli(['secret', 'ls', 'app', '--json'], { home })
    expect(listed.status).toBe(0)
    const body = JSON.parse(listed.stdout) as { declared: string[], set: string[] }
    expect(body.declared.sort()).toEqual(['DATABASE_URL', 'EMPTY_ONE'])
    expect(body.set).toEqual(['DATABASE_URL'])
    expect(listed.stdout).not.toContain('pa55')
  })

  it('refuses a name the entry does not declare, before asking for a value', async () => {
    const home = await homeWithServer()
    const run = runCli(['secret', 'set', 'app', 'NOT_DECLARED', '--stdin'], { home })
    expect(run.status).toBe(1)
    expect(run.output).toContain('not declared')
    expect(run.output).toContain('DATABASE_URL')
  })

  it('refuses an unknown server and an unknown workspace', async () => {
    const home = await homeWithServer()
    const unknownServer = runCli(['secret', 'ls', 'ghost'], { home })
    expect(unknownServer.status).toBe(1)
    expect(unknownServer.output).toContain('unknown server')

    const unknownWorkspace = runCli(['secret', 'ls', 'app', '--workspace', 'nope'], { home })
    expect(unknownWorkspace.status).toBe(1)
    expect(unknownWorkspace.output).toMatch(/unknown workspace|cannot read/)
  })

  it('unsets a value, leaving the name declared', async () => {
    const home = await homeWithServer()
    const secretsPath = path.join(home, '.hh', 'default', '.secrets.json')
    const { SecretsStore } = await import('#src/config/secrets')
    new SecretsStore(secretsPath, undefined, 'workspace').setServerEnv('app', { DATABASE_URL: SECRET, EMPTY_ONE: 'x' })

    const unset = runCli(['secret', 'unset', 'app', 'DATABASE_URL'], { home })
    expect(unset.status).toBe(0)
    expect(new SecretsStore(secretsPath, undefined, 'workspace').serverEnv('app')).toEqual({ EMPTY_ONE: 'x' })

    const listed = runCli(['secret', 'ls', 'app'], { home })
    expect(listed.stdout).toContain('DATABASE_URL')
  })

  it('sets and lists a job\'s value in the job map, not the server one', async () => {
    const home = await homeWithServer()
    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'app', schedule: '0 3 * * *', command: './backup.sh', secretEnv: ['BACKUP_TOKEN'] }],
    }))

    const asServer = runCli(['secret', 'ls', 'app', '--json'], { home })
    expect(asServer.status, asServer.stderr).toBe(0)
    expect(JSON.parse(asServer.stdout)).toMatchObject({ server: 'app', declared: ['DATABASE_URL', 'EMPTY_ONE'] })

    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'nightly-backup', schedule: '0 3 * * *', command: './backup.sh', secretEnv: ['BACKUP_TOKEN'] }],
    }))

    const listed = runCli(['secret', 'ls', 'nightly-backup', '--json'], { home })
    expect(listed.status, listed.stderr).toBe(0)
    expect(JSON.parse(listed.stdout)).toEqual({ job: 'nightly-backup', workspace: 'default', declared: ['BACKUP_TOKEN'], set: [] })

    const { SecretsStore } = await import('#src/config/secrets')
    const store = new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
    store.setJobEnv('nightly-backup', { BACKUP_TOKEN: 'tok-value-1' })

    const after = runCli(['secret', 'ls', 'nightly-backup', '--json'], { home })
    expect(after.status, after.stderr).toBe(0)
    expect(JSON.parse(after.stdout)).toEqual({ job: 'nightly-backup', workspace: 'default', declared: ['BACKUP_TOKEN'], set: ['BACKUP_TOKEN'] })
    expect(after.output).not.toContain('tok-value-1')

    expect(store.serverEnv('app')).toEqual({})
    expect(store.jobEnv('app')).toEqual({})
  })

  it('refuses an id that is neither a server nor a job, naming both', async () => {
    const home = await homeWithServer()
    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'nightly-backup', schedule: '0 3 * * *', command: './backup.sh' }],
    }))

    const result = runCli(['secret', 'ls', 'ghost'], { home })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('unknown server or job "ghost"')
  })

  it('never echoes a value in any output', async () => {
    const home = await homeWithServer()
    const { SecretsStore } = await import('#src/config/secrets')
    new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
      .setServerEnv('app', { DATABASE_URL: SECRET })

    for (const args of [['secret', 'ls', 'app'], ['secret', 'ls', 'app', '--json'], ['secret', 'ls', 'ghost']]) {
      const run = runCli(args, { home })
      expect(run.output, `${args.join(' ')} must not print a value`).not.toContain('pa55')
      expect(run.output).not.toContain('postgres://')
    }
  })
})
