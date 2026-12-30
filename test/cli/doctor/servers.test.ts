import type { WorkspaceServers } from '#src/cli/doctor/servers'
import type { ServerConfig } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterAll, describe, expect, it } from 'vitest'
import { attentionFindings, commandFindings, dependencyFindings, portFindings, probeCommand, probeEntry, secretFindings } from '#src/cli/doctor/servers'
import { shellQuote } from '#src/helpers/shell'
import { serverSchema } from '#src/shared/contracts'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-doctor-servers-'))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

function server(id: string, over: Record<string, unknown> = {}): ServerConfig {
  const parsed = serverSchema.assert({ id, command: 'node', ...over })
  return { ...parsed, port: parsed.port ?? null }
}
const workspace = (id: string, servers: ServerConfig[], stored: Map<string, string[]> | null = new Map()): WorkspaceServers => ({ id, servers, stored })

describe('resolving a command', () => {
  it('finds a program by its path, and reports one that is not there', () => {
    expect(probeCommand(process.execPath, scratch, scratch, false)).toEqual({ state: 'found' })
    expect(probeCommand('hh-no-such-program', scratch, scratch, false)).toMatchObject({ state: 'missing', why: expect.stringContaining('was not found') })
  })

  it('never repeats the arguments of a pasted command line', () => {
    const probe = probeCommand('node --token s3cr3t', scratch, scratch, false)
    expect(probe.state).toBe('missing')
    expect(JSON.stringify(probe)).not.toContain('s3cr3t')
  })

  it('cannot judge a bare name for an entry with its own PATH', () => {
    expect(probeCommand('hh-no-such-program', scratch, scratch, true)).toMatchObject({ state: 'unknown' })
  })
})

describe('probing an entry', () => {
  const options = { projectDir: scratch, projectKnown: true, running: false }

  it('reports a missing directory, and does not guess one when the project is unknown', () => {
    expect(probeEntry('default', server('web', { cwd: 'gone' }), options).cwd).toEqual({ path: path.join(scratch, 'gone'), state: 'missing' })
    expect(probeEntry('default', server('web', { cwd: 'gone' }), { ...options, projectKnown: false }).cwd.state).toBe('unknown')
    expect(probeEntry('default', server('web', { cwd: path.join(scratch, 'gone') }), { ...options, projectKnown: false }).cwd.state).toBe('missing')
  })

  it('takes a running entry\'s command as resolved', () => {
    expect(probeEntry('default', server('web', { command: 'hh-no-such-program' }), { ...options, running: true }).command).toBeUndefined()
    expect(probeEntry('default', server('web', { command: 'hh-no-such-program' }), options).command).toMatchObject({ state: 'missing' })
    expect(probeEntry('default', server('web', { command: 'hh-no-such-program', env: { PATH: '/x' } }), options).command).toMatchObject({ state: 'unknown' })
  })

  it('does not call a command missing when it may only look in the wrong place, or too early', () => {
    const lost = { command: './no-such.sh', cwd: '.' }
    expect(probeEntry('default', server('web', lost), { ...options, projectKnown: false }).command).toMatchObject({ state: 'unknown' })
    expect(probeEntry('default', server('web', { ...lost, cwd: scratch }), { ...options, projectKnown: false }).command).toMatchObject({ state: 'missing' })
    expect(probeEntry('default', server('web', { command: 'no-such-tool', cwd: scratch }), { ...options, projectKnown: false }).command).toMatchObject({ state: 'unknown' })
  })

  it('never prints a value set in front of the command', () => {
    const command = 'API_KEY=sk-1 node x.js'
    expect(JSON.stringify(commandFindings([probeEntry('default', server('web', { command }), options)]))).not.toContain('sk-1')
  })

  it('turns probes into findings that name the workspace', () => {
    const found = commandFindings([
      probeEntry('media', server('web', { cwd: 'gone' }), options),
      probeEntry('default', server('api', { command: 'hh-no-such-program' }), options),
    ])
    expect(found.map(entry => [entry.id, entry.status, entry.workspace, entry.server])).toEqual([['servers.cwd', 'problem', 'media', 'web'], ['servers.command', 'problem', 'default', 'api']])
    expect(found[0]!.fix).toContain('edit web --workspace media --set cwd=')
    expect(commandFindings([])).toMatchObject([{ status: 'ok' }])
  })
})

describe('the cross-entry checks', () => {
  it('finds one port declared twice across workspaces, a problem when both start with the panel', () => {
    const both = portFindings([workspace('default', [server('a', { port: 6901, autostart: true })]), workspace('media', [server('b', { port: 6901, autostart: true })])])
    expect(both).toMatchObject([{ status: 'problem', title: 'port 6901 is declared by a and media/b', workspace: 'media', server: 'b' }])
    expect(portFindings([workspace('default', [server('a', { port: 6901 }), server('b', { port: 6901 })])])).toMatchObject([{ status: 'warning' }])
    expect(portFindings([workspace('default', [server('a', { port: 6901 }), server('b', { port: 6901, enabled: false })])])).toMatchObject([{ status: 'ok' }])
  })

  it('finds a dependency that is not declared or is disabled', () => {
    const found = dependencyFindings([workspace('default', [server('web', { dependsOn: ['ghost', 'db'] }), server('db', { enabled: false })])])
    expect(found.map(entry => entry.status)).toEqual(['warning', 'problem'])
    expect(dependencyFindings([workspace('default', [server('web', { dependsOn: ['db'] }), server('db')])])).toMatchObject([{ status: 'ok' }])
  })

  it('names a declared secret with no value, unless env supplies it', () => {
    const entry = server('web', { secretEnv: ['STORED', 'FROM_ENV', 'MISSING'] })
    const found = secretFindings([workspace('default', [entry], new Map([['web', ['STORED']]]))], () => ['FROM_ENV'])
    expect(found).toMatchObject([{ status: 'warning', title: 'web: no stored value for MISSING' }])
    expect(found[0]!.fix).toContain('secret set web MISSING')
    expect(secretFindings([workspace('default', [entry], null)], () => [])).toMatchObject([{ status: 'unchecked' }])
  })

  it('masks the arguments the panel\'s own error repeats', () => {
    const command = 'mytool --token s3cr3t'
    const found = attentionFindings([{ id: 'default', servers: [{ id: 'web', status: 'crashed', lastError: `\`${command}\` is a whole command line`, config: { command } }] }])
    expect(found[0]!.detail).toBe('`mytool …` is a whole command line')
  })

  it('reports what the panel flags, with why, and its job and orphan problems', () => {
    const found = attentionFindings([{
      id: 'media',
      servers: [
        { id: 'web', status: 'crashed', lastError: 'gave up (code 3)' },
        { id: 'db', status: 'conflict', config: { port: 6902 } },
        { id: 'idle', status: 'stopped' },
      ],
      orphans: [{ serverId: 'old', pid: 5 } as never],
      jobs: [{
        id: 'nightly',
        command: 'node',
        args: [],
        schedule: '',
        enabled: true,
        running: false,
        last: { runId: 'r123', outcome: 'timeout', exitCode: null, signal: null, startedAt: 1 },
      }],
    }])
    expect(found.map(entry => [entry.id, entry.status])).toEqual([['servers.attention', 'problem'], ['servers.attention', 'problem'], ['servers.orphans', 'warning'], ['servers.jobs', 'warning']])
    expect(found[0]).toMatchObject({ title: 'media/web is crashed', detail: 'gave up (code 3)' })
    expect(found[0]!.fix).toContain('logs web --search error --since 2h --workspace media')
    expect(found[1]!.fix).toContain('ls --port 6902')
    expect(found[3]!.fix).toContain(`job log nightly --run ${shellQuote('r123')} --workspace media`)
    expect(attentionFindings([])).toMatchObject([{ status: 'ok' }])
  })
})
