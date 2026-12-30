import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { buildServerEntry, commandAfterDashes, declarationAfterDashes, secretEnvFlags } from '#src/cli/add'
import { lsLines } from '#src/cli/ls'
import { runCli } from '../support/run-cli'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-add-'))
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

describe('add turns flags into an entry', () => {
  it('takes the command after `--`, flags and all', () => {
    expect(commandAfterDashes(['web', '--port', '4000', '--', 'node', 'server.js', '--port', '4000'])).toEqual(['node', 'server.js', '--port', '4000'])
    expect(commandAfterDashes(['web'])).toEqual([])
  })

  it('builds the create body', () => {
    expect(buildServerEntry({ id: 'web', port: '4000', cwd: './app', persistent: true, autostart: true, command: ['node', 'server.js'] }))
      .toEqual({ entry: { id: 'web', command: 'node', args: ['server.js'], port: 4000, cwd: './app', persistent: true, autostart: true }, warnings: [] })
  })

  it('takes the declaration before `--`, so a flag value is never the id', () => {
    expect(declarationAfterDashes(['web', '--port', '4000', '--', 'node', 'server.js'])).toEqual(['web', '--port', '4000'])
    expect(declarationAfterDashes(['--port', '4000'])).toEqual(['--port', '4000'])
    expect(declarationAfterDashes(['web'])).toEqual(['web'])
  })

  it('declares secretEnv from repeated or comma-separated --secret-env, in either spelling', () => {
    expect(secretEnvFlags(['web', '--secret-env', 'A', '--secret-env=B,C', '--port', '1'])).toEqual(['A', 'B,C'])
    expect(buildServerEntry({ id: 'web', secretEnv: ['A', 'B, C', 'A'], command: ['node'] }))
      .toMatchObject({ entry: { secretEnv: ['A', 'B', 'C'] } })
    expect(buildServerEntry({ id: 'web', secretEnv: ['1BAD'], command: ['node'] }))
      .toMatchObject({ error: expect.stringContaining('invalid --secret-env name "1BAD"') })
  })

  it('states the id rule in words, not as a regex', () => {
    const refused = buildServerEntry({ id: 'Bad Id', command: ['node'] })
    expect(refused).toEqual({ error: 'invalid server id "Bad Id": use lowercase letters, digits, - and _, starting with a letter or digit' })
  })

  it('warns when the command word holds a space, and shows the unquoted form', () => {
    const built = buildServerEntry({ id: 'web', command: ['node server.js', '--port', '1'] })
    expect(built).toMatchObject({ warnings: [expect.stringContaining('`add web -- node server.js --port 1`')] })
    expect(buildServerEntry({ id: 'web', command: ['node', 'server.js'] })).toMatchObject({ warnings: [] })
  })

  it('refuses a missing id, a missing command and a port that is not a whole number', () => {
    expect(buildServerEntry({ command: ['node'] })).toMatchObject({ error: expect.stringContaining('needs a server id') })
    expect(buildServerEntry({ id: 'web', command: [] })).toMatchObject({ error: expect.stringContaining('after `--`') })
    expect(buildServerEntry({ id: 'web', port: '80x', command: ['node'] })).toEqual({ error: 'invalid port: 80x' })
  })
})

describe('ls', () => {
  it('lays out one row per entry, with a dash for what is unknown', () => {
    const lines = lsLines([{ id: 'web', status: null, port: 4000, command: 'node', args: ['server.js'], autostart: true, persistent: false, enabled: true }])
    expect(lines[0]).toMatch(/^ID +STATUS +PORT +COMMAND$/)
    expect(lines[1]).toMatch(/^web +— +4000 +node server\.js {2}\(autostart\)$/)
  })
})

describe('add and ls without a panel', () => {
  it('writes a validated entry, refuses a duplicate, and lists it', () => {
    const added = runCli(['add', 'web', '--port', '6830', '--', 'node', '-e', 'setInterval(()=>{},1000)'], { home })
    expect(added.status, added.stderr).toBe(0)
    expect(added.stdout).toContain('added web')
    expect(added.stdout).toContain('the panel is not running')

    const file = path.join(home, '.hh', 'default', 'servers.config.json')
    const stored = JSON.parse(fs.readFileSync(file, 'utf8')) as { servers: Array<{ id: string, command: string, args: string[], port: number }> }
    expect(stored.servers).toEqual([expect.objectContaining({ id: 'web', command: 'node', args: ['-e', 'setInterval(()=>{},1000)'], port: 6830 })])

    const duplicate = runCli(['add', 'web', '--', 'node'], { home })
    expect(duplicate.status).toBe(1)
    expect(duplicate.stderr).toContain('already exists')

    const invalid = runCli(['add', 'Bad Id', '--', 'node'], { home })
    expect(invalid.status).toBe(1)
    expect(invalid.stderr).toContain('invalid id "Bad Id" — lowercase letters')
    expect(invalid.stderr).not.toContain('^[a-z0-9]')

    const listed = JSON.parse(runCli(['ls', '--json'], { home }).stdout) as { panelRunning: boolean, servers: Array<{ id: string, status: string | null, port: number }> }
    expect(listed.panelRunning).toBe(false)
    expect(listed.servers).toEqual([expect.objectContaining({ id: 'web', status: null, port: 6830 })])
  })

  /** Spawns the real command on purpose: a pure `buildServerEntry` test passes with the id-binding bug present. */
  it('takes the id from before `--`, never from the command it runs', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-add-id-'))
    try {
      for (const argv of [['add', '--', 'node', 'server.js'], ['add', '--port', '4000', '--', 'node', 'server.js']]) {
        const refused = runCli(argv, { home: scratch })
        expect(refused.status, `${argv.join(' ')}\n${refused.stdout}${refused.stderr}`).toBe(1)
        expect(refused.stderr).toContain('needs a server id')
      }
      expect(fs.existsSync(path.join(scratch, '.hh', 'default', 'servers.config.json'))).toBe(false)

      expect(runCli(['add', 'web', '--port', '4000', '--', 'node', 'server.js'], { home: scratch }).status).toBe(0)
      const stored = JSON.parse(fs.readFileSync(path.join(scratch, '.hh', 'default', 'servers.config.json'), 'utf8')) as { servers: Array<Record<string, unknown>> }
      expect(stored.servers).toEqual([expect.objectContaining({ id: 'web', port: 4000, command: 'node', args: ['server.js'] })])
    }
    finally {
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  })

  it('declares secret names so `secret set` works straight after, as the quick start does', () => {
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-add-secret-'))
    try {
      const added = runCli(['add', 'web', '--port', '4000', '--secret-env', 'DATABASE_URL', '--', 'node', 'server.js'], { home: scratch })
      expect(added.status, added.stderr).toBe(0)
      expect(added.stdout).toContain('secret set web DATABASE_URL')

      const set = runCli(['secret', 'set', 'web', 'DATABASE_URL', '--stdin'], { home: scratch, input: 'postgres://x\n' })
      expect(set.status, set.stderr).toBe(0)
      const listed = JSON.parse(runCli(['secret', 'ls', 'web', '--json'], { home: scratch }).stdout) as { declared: string[], set: string[] }
      expect(listed).toMatchObject({ declared: ['DATABASE_URL'], set: ['DATABASE_URL'] })
    }
    finally {
      fs.rmSync(scratch, { recursive: true, force: true })
    }
  })

  it('refuses a workspace the home does not have', () => {
    const result = runCli(['add', 'api', '-w', 'nope', '--', 'node'], { home })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('unknown workspace "nope"')
  })
})

it('validates template ports and sets health defaults', () => {
  const base = { id: 'app', command: ['node', 'app.js'] }
  expect(buildServerEntry({ ...base, template: 'worker' })).toMatchObject({ entry: { health: { enabled: false } } })
  for (const template of ['http', 'tcp']) {
    expect(buildServerEntry({ ...base, template, port: '4000' })).toMatchObject({ entry: { health: { enabled: true, mode: template === 'http' ? 'http' : 'port' } } })
  }
  expect(buildServerEntry({ ...base, template: 'unknown' })).toHaveProperty('error')
  expect(runCli(['add', 'bad', '--template', 'worker', '--set', 'port=4000', '--', 'node'], { home }).status).toBe(1)
  expect(runCli(['add', 'bad', '--template', 'tcp', '--', 'node'], { home }).status).toBe(1)
  const patch = path.join(home, 'template.json')
  fs.writeFileSync(patch, JSON.stringify({ health: { intervalMs: 10000 } }))
  const result = runCli(['add', 'api', '--template', 'http', '--set', 'port=4170', '--patch', patch, '--', 'node'], { home })
  expect(result.status, result.stderr).toBe(0)
  const stored = JSON.parse(fs.readFileSync(path.join(home, '.hh', 'default', 'servers.config.json'), 'utf8'))
  expect(stored.servers).toContainEqual(expect.objectContaining({ id: 'api', port: 4170, health: expect.objectContaining({ mode: 'http', intervalMs: 10000 }) }))
})
