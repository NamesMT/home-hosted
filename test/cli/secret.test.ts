import fs from 'node:fs'
import path from 'node:path'
import { describe, expect } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { SecretsStore } from '#src/config/secrets'
import { cliTest as it } from '../support/cli-case'

it.beforeEach(({ home }) => {
  const hh = path.join(home, '.hh', 'default')
  fs.mkdirSync(hh, { recursive: true })
  fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({
    workspaces: [{ id: 'default', label: 'Default' }],
  }))
  fs.writeFileSync(path.join(hh, 'servers.config.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
    servers: [{ id: 'app', command: 'node', secretEnv: ['DATABASE_URL', 'EMPTY_ONE'] }],
  }))
})

const SECRET = 'postgres://user:pa55@db.internal:5432/app'

describe.concurrent('home-hosted secret', () => {
  it('sets a value from stdin, and lists the name without the value', async ({ home, runCli }) => {
    const set = await runCli(['secret', 'set', 'app', 'DATABASE_URL', '--stdin'], `${SECRET}\n`)
    expect(set.status, set.stderr).toBe(0)
    expect(set.output).not.toContain(SECRET)
    const store = new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
    expect(store.serverEnv('app').DATABASE_URL).toBe(SECRET)

    const listed = await runCli(['secret', 'ls', 'app'])
    expect(listed.status).toBe(0)
    expect(listed.stdout).toContain('DATABASE_URL')
    expect(listed.stdout, 'a listing must never print a value').not.toContain('pa55')
    expect(listed.stdout, 'nor any fragment of one').not.toContain('postgres://')
    expect(listed.stdout).toContain('EMPTY_ONE')
  })

  it('prints one document with --json, still without a value', async ({ home, runCli }) => {
    new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
      .setServerEnv('app', { DATABASE_URL: SECRET })

    const listed = await runCli(['secret', 'ls', 'app', '--json'])
    expect(listed.status).toBe(0)
    const body = JSON.parse(listed.stdout) as { declared: string[], set: string[] }
    expect(body.declared.sort()).toEqual(['DATABASE_URL', 'EMPTY_ONE'])
    expect(body.set).toEqual(['DATABASE_URL'])
    expect(listed.stdout).not.toContain('pa55')
  })

  it('prints one document for set and unset --json, without the value', async ({ runCli }) => {
    const set = await runCli(['secret', 'set', 'app', 'DATABASE_URL', '--stdin', '--json'], `${SECRET}\n`)
    expect(set.status, set.stderr).toBe(0)
    expect(JSON.parse(set.stdout)).toEqual({ server: 'app', workspace: 'default', name: 'DATABASE_URL', stored: true })
    expect(set.output).not.toContain('pa55')

    const unset = await runCli(['secret', 'unset', 'app', 'DATABASE_URL', '--json'])
    expect(unset.status, unset.stderr).toBe(0)
    expect(JSON.parse(unset.stdout)).toEqual({ server: 'app', workspace: 'default', name: 'DATABASE_URL', stored: false })
  })

  it('refuses a name the entry does not declare, before asking for a value', async ({ runCli }) => {
    const run = await runCli(['secret', 'set', 'app', 'NOT_DECLARED', '--stdin'])
    expect(run.status).toBe(1)
    expect(run.output).toContain('not declared')
    expect(run.output).toContain('DATABASE_URL')
  })

  it('refuses an unknown server and an unknown workspace', async ({ runCli }) => {
    const unknownServer = await runCli(['secret', 'ls', 'ghost'])
    expect(unknownServer.status).toBe(1)
    expect(unknownServer.output).toContain('unknown server')

    const unknownWorkspace = await runCli(['secret', 'ls', 'app', '--workspace', 'nope'])
    expect(unknownWorkspace.status).toBe(1)
    expect(unknownWorkspace.output).toMatch(/unknown workspace|cannot read/)
  })

  it('unsets a value, leaving the name declared', async ({ home, runCli }) => {
    const secretsPath = path.join(home, '.hh', 'default', '.secrets.json')
    new SecretsStore(secretsPath, undefined, 'workspace').setServerEnv('app', { DATABASE_URL: SECRET, EMPTY_ONE: 'x' })

    const unset = await runCli(['secret', 'unset', 'app', 'DATABASE_URL'])
    expect(unset.status).toBe(0)
    expect(new SecretsStore(secretsPath, undefined, 'workspace').serverEnv('app')).toEqual({ EMPTY_ONE: 'x' })

    const listed = await runCli(['secret', 'ls', 'app'])
    expect(listed.stdout).toContain('DATABASE_URL')
  })

  it('sets and lists a job\'s value in the job map, not the server one', async ({ home, runCli }) => {
    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'app', schedule: '0 3 * * *', command: './backup.sh', secretEnv: ['BACKUP_TOKEN'] }],
    }))

    const asServer = await runCli(['secret', 'ls', 'app', '--json'])
    expect(asServer.status, asServer.stderr).toBe(0)
    expect(JSON.parse(asServer.stdout)).toMatchObject({ server: 'app', declared: ['DATABASE_URL', 'EMPTY_ONE'] })

    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'nightly-backup', schedule: '0 3 * * *', command: './backup.sh', secretEnv: ['BACKUP_TOKEN'] }],
    }))

    const listed = await runCli(['secret', 'ls', 'nightly-backup', '--json'])
    expect(listed.status, listed.stderr).toBe(0)
    expect(JSON.parse(listed.stdout)).toEqual({ job: 'nightly-backup', workspace: 'default', declared: ['BACKUP_TOKEN'], set: [] })

    const store = new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
    store.setJobEnv('nightly-backup', { BACKUP_TOKEN: 'tok-value-1' })

    const after = await runCli(['secret', 'ls', 'nightly-backup', '--json'])
    expect(after.status, after.stderr).toBe(0)
    expect(JSON.parse(after.stdout)).toEqual({ job: 'nightly-backup', workspace: 'default', declared: ['BACKUP_TOKEN'], set: ['BACKUP_TOKEN'] })
    expect(after.output).not.toContain('tok-value-1')

    expect(store.serverEnv('app')).toEqual({})
    expect(store.jobEnv('app')).toEqual({})
  })

  it('refuses an id that is neither a server nor a job, naming both', async ({ home, runCli }) => {
    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({
      meta: { writtenBy: 'test', schema: 1 },
      jobs: [{ id: 'nightly-backup', schedule: '0 3 * * *', command: './backup.sh' }],
    }))

    const result = await runCli(['secret', 'ls', 'ghost'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('unknown server or job "ghost"')
  })

  it('never echoes a value in any output', async ({ home, runCli }) => {
    new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')
      .setServerEnv('app', { DATABASE_URL: SECRET })

    for (const args of [['secret', 'ls', 'app'], ['secret', 'ls', 'app', '--json'], ['secret', 'ls', 'ghost']]) {
      const run = await runCli(args)
      expect(run.output, `${args.join(' ')} must not print a value`).not.toContain('pa55')
      expect(run.output).not.toContain('postgres://')
    }
  })
})

describe.concurrent('secret set --declare, with no panel', () => {
  const declared = (home: string, file = 'servers.config.json') => {
    const config = JSON.parse(fs.readFileSync(path.join(home, '.hh', 'default', file), 'utf8')) as Record<string, Array<{ secretEnv?: string[] }>>
    return (config.servers ?? config.jobs)![0]!.secretEnv
  }
  const store = (home: string) => new SecretsStore(path.join(home, '.hh', 'default', '.secrets.json'), undefined, 'workspace')

  it('adds the name and stores the value, for a server and a job', async ({ home, runCli }) => {
    const set = await runCli(['secret', 'set', 'app', 'NEW_KEY', '--declare', '--stdin', '--json'], `${SECRET}\n`)
    expect(set.status, set.stderr).toBe(0)
    expect(JSON.parse(set.stdout)).toMatchObject({ name: 'NEW_KEY', stored: true, nameAdded: true })
    expect(set.output).not.toContain('pa55')
    expect(declared(home)).toEqual(['DATABASE_URL', 'EMPTY_ONE', 'NEW_KEY'])
    expect(store(home).serverEnv('app')).toEqual({ NEW_KEY: SECRET })
    // A second time the name is there: only the value changes.
    expect(JSON.parse((await runCli(['secret', 'set', 'app', 'NEW_KEY', '--declare', '--stdin', '--json'], 'other\n')).stdout)).not.toHaveProperty('nameAdded')
    expect(declared(home)).toEqual(['DATABASE_URL', 'EMPTY_ONE', 'NEW_KEY'])

    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({ meta: { writtenBy: 'test', schema: 1 }, jobs: [{ id: 'nightly', command: './backup.sh' }] }))
    const job = await runCli(['secret', 'set', 'nightly', 'TOKEN', '--declare', '--stdin'], 'job-value\n')
    expect(job.status, job.stderr).toBe(0)
    expect(declared(home, 'jobs.config.json')).toEqual(['TOKEN'])
    expect(store(home).jobEnv('nightly')).toEqual({ TOKEN: 'job-value' })
  })

  it('keeps every name and value of several run at once, for a job too', async ({ home, runCli }) => {
    fs.writeFileSync(path.join(home, '.hh', 'default', 'jobs.config.json'), JSON.stringify({ meta: { writtenBy: 'test', schema: 1 }, jobs: [{ id: 'nightly', command: './backup.sh' }] }))
    const names = ['A', 'B', 'C', 'D', 'E', 'F']
    const runs = await Promise.all(names.map(name => runCli(['secret', 'set', 'nightly', name, '--declare', '--stdin'], `value-${name}\n`)))
    expect(runs.map(run => run.status), runs.map(run => run.stderr).join()).toEqual(names.map(() => 0))
    expect(declared(home, 'jobs.config.json')!.toSorted()).toEqual(names)
    expect(Object.keys(store(home).jobEnv('nightly')).sort()).toEqual(names)
  })

  it('names that command in the refusal, and changes nothing', async ({ home, runCli }) => {
    const refused = await runCli(['secret', 'set', 'app', 'TYPO', '--stdin', '-w', 'default'], 'x\n')
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('secret set app TYPO --declare --stdin -w default')
    const badName = await runCli(['secret', 'set', 'app', 'not-a-name', '--declare', '--stdin'], 'x\n')
    expect(badName.stderr).toContain('not an environment-variable name')
    const wrongCommand = await runCli(['secret', 'unset', 'app', 'NEW', '--declare'])
    expect(wrongCommand.stderr).toContain('--declare only goes with')
    expect(declared(home)).toEqual(['DATABASE_URL', 'EMPTY_ONE'])
  })

  it('takes the name back when the value cannot be stored', async ({ home, runCli }) => {
    const file = path.join(home, '.hh', 'default', '.secrets.json')
    fs.writeFileSync(file, '{ broken')
    const failed = await runCli(['secret', 'set', 'app', 'NEW_KEY', '--declare', '--stdin'], `${SECRET}\n`)
    expect(failed.status).toBe(1)
    expect(failed.output).not.toContain('pa55')
    expect(declared(home)).toEqual(['DATABASE_URL', 'EMPTY_ONE'])
    expect(fs.readFileSync(file, 'utf8')).toBe('{ broken')
  })
})
