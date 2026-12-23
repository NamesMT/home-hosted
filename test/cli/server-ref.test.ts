import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { plainId, readRef } from '#src/cli/server-ref'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, runCli, routes, writeRuntime } = await cliPanelFixture()

const servers = (...ids: string[]) => ids.map(id => ({ id, command: 'node', args: ['a.js'] }))
fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({ workspaces: ['default', 'media'].map(id => ({ id, label: id })) }))
for (const [id, ids] of [['default', ['web']], ['media', ['db']]] as const) {
  fs.mkdirSync(path.join(home, '.hh', id), { recursive: true })
  fs.writeFileSync(path.join(home, '.hh', id, 'servers.config.json'), JSON.stringify({ meta: { schema: 2 }, servers: servers(...ids) }))
}
const configOf = (id: string): string => fs.readFileSync(path.join(home, '.hh', id, 'servers.config.json'), 'utf8')

describe('<workspace>/<id>', () => {
  it('is split for a reader, and left alone without a slash', () => {
    expect(readRef('media/db')).toEqual({ workspace: 'media', id: 'db' })
    expect(readRef('media/db', 'media')).toEqual({ workspace: 'media', id: 'db' })
    expect(readRef('db', 'media')).toEqual({ workspace: 'media', id: 'db' })
    expect(plainId('db', 'stop')).toBe('db')
  })

  it('is read by show, which refuses a -w that disagrees and a path that is no reference', async () => {
    const [shown, disagrees, traversal, triple] = await Promise.all([
      runCli(['show', 'media/db', '--json']),
      runCli(['show', 'media/db', '-w', 'default']),
      runCli(['show', '../db']),
      runCli(['show', 'a/b/c']),
    ])
    expect(shown.status, shown.stderr).toBe(0)
    expect(JSON.parse(shown.stdout).server.id).toBe('db')
    expect(disagrees).toMatchObject({ status: 1, stdout: '' })
    expect(disagrees.stderr).toContain('--workspace says "default"')
    for (const result of [traversal, triple]) {
      expect(result).toMatchObject({ status: 1, stdout: '' })
      expect(result.stderr).toContain('invalid ')
    }
  })

  it('is refused with --json as one document, and so are a blank id and a path', async () => {
    for (const command of [['start', 'media/db'], ['stop', ''], ['restart', ''], ['restart', 'media/db'], ['free-port', '..']]) {
      const result = await runCli([...command, '--json'])
      expect(result.status, command.join(' ')).toBe(1)
      expect(JSON.parse(result.stdout), command.join(' ')).toMatchObject({ ok: false, id: command[1], error: expect.any(String) })
    }
    expect((await runCli(['rm', '..', '--yes'])).stderr).toContain('invalid id')
  })

  // A plugin in front of the CLI may guard an entry by its exact id, so `stop media/db` must not work.
  it.each([
    [[['start'], ['stop'], ['restart'], ['free-port'], ['deploy'], ['rm', '--yes'], ['add', '--', 'node']]],
    [[['job', 'run'], ['job', 'stop'], ['job', 'enable'], ['job', 'disable'], ['job', 'rm', '--yes'], ['job', 'edit', '--set', 'schedule='], ['secret', 'ls'], ['edit', '--set', 'port=1']]],
  ])('is refused by every command that changes something, with the form to paste: %j', async (commands) => {
    const before = configOf('media')
    const results = await Promise.all(commands.map(async (command) => {
      const words = command[0] === 'job' || command[0] === 'secret' ? 2 : 1
      return { command, name: command.slice(0, words).join(' '), result: await runCli([...command.slice(0, words), 'media/db', ...command.slice(words)]) }
    }))
    for (const { name, result } of results) {
      expect(result, name).toMatchObject({ status: 1, stdout: '' })
      expect(result.stderr, name).toMatch(new RegExp(`${name} takes a plain id.* ${name} db.* -w media\``))
    }
    expect(configOf('media')).toBe(before)
  })
})

describe('an unknown id', () => {
  it('names the workspace that declares it, with the panel down', async () => {
    const results = await Promise.all([['show', 'db'], ['edit', 'db', '--set', 'port=1'], ['rm', 'db', '--yes'], ['deploy', 'db'], ['secret', 'ls', 'db']].map(runCli))
    for (const [index, command] of ['show', 'edit', 'rm', 'deploy', 'secret ls'].entries()) {
      expect(results[index]!.status).toBe(1)
      expect(results[index]!.stderr).toMatch(new RegExp(`unknown server.*workspace "media" declares one: .* ${command} db -w media\``))
    }
    expect((await runCli(['show', 'ghost'])).stderr).not.toContain('declares one')
  })

  it('does so with the panel up, for a server and for a job', async () => {
    const unknown = { status: 404, body: { code: 'UNKNOWN_SERVER', message: 'unknown server "db" in this workspace — it is declared in workspace "media": pass that workspace' } }
    const unknownJob = { status: 404, body: { code: 'UNKNOWN_JOB', message: 'no job with the id "nightly"' } }
    writeRuntime((await routes({
      '/_hh/api/state': { body: { workspaces: [{ id: 'default', servers: [] }, { id: 'media', servers: [{ id: 'db' }], jobs: [{ id: 'nightly' }] }] } },
      '/_hh/api/servers/db': unknown,
      '/_hh/servers/db': unknown,
      '/_hh/servers/db/restart': unknown,
      '/_hh/servers/db/deploy': unknown,
      '/_hh/jobs/nightly/runs': unknownJob,
      '/_hh/jobs/nightly/run': unknownJob,
      '/_hh/api/jobs/nightly': unknownJob,
    })).url)
    const commands = [['show', 'db'], ['start', 'db'], ['restart', 'db'], ['deploy', 'db'], ['job', 'runs', 'nightly'], ['job', 'rm', 'nightly', '--yes']]
    const results = await Promise.all(commands.map(runCli))
    for (const [index, command] of commands.entries()) {
      const pasted = command.filter(word => word !== '--yes').join(' ')
      expect(results[index]).toMatchObject({ status: 1, stdout: '' })
      expect(results[index]!.stderr).toMatch(new RegExp(`workspace "media" declares one: .* ${pasted} -w media\``))
      expect(results[index]!.stderr).not.toContain('it is declared in')
    }
    const json = await runCli(['job', 'run', 'nightly', '--json'])
    expect(json.status).toBe(1)
    expect(JSON.parse(json.stdout)).toMatchObject({ ok: false, code: 'UNKNOWN_JOB', error: expect.stringContaining('-w media') })
  })
})
