import type { StateServer, StateWorkspace } from '#src/cli/panel-state'
import type { JobEntryView } from '#src/shared/contracts'
import { describe, expect, it } from 'vitest'
import { oneLine, panelProblems } from '#src/cli/panel-state'
import { problemLines, serverLines, statusServer } from '#src/cli/status'

const line = (workspaceId: string, server: StateServer): string => serverLines([statusServer(workspaceId, server)])[0]!

describe('the servers status lists', () => {
  it('names the one needing attention first, and marks it with the reason', () => {
    const lines = serverLines([
      statusServer('default', { id: 'web', status: 'running' }),
      statusServer('default', { id: 'worker', status: 'crashed', lastError: 'gave up after 3 retries' }),
      statusServer('media', { id: 'jellyfin', status: 'stopped' }),
    ])
    expect(lines).toHaveLength(3)
    expect(lines[0]).toMatch(/^worker +crashed +← needs attention: gave up after 3 retries$/)
    expect(lines.slice(1).join('\n')).toContain('web')
    expect(lines.slice(1).join('\n')).toContain('media/jellyfin')
    expect(lines.slice(1).join('\n')).not.toContain('needs attention')
  })

  it('marks a port conflict too, with no reason to give', () => {
    expect(line('default', { id: 'api', status: 'conflict' })).toMatch(/← needs attention$/)
  })

  it('marks a running server whose health check fails, and one the panel gave up on', () => {
    const events = [
      { serverId: 'web', ts: 1, type: 'unhealthy' as const, detail: 'older' },
      { serverId: 'web', ts: 2, type: 'unhealthy' as const, detail: 'answered 503' },
      { serverId: 'web', ts: 3, type: 'start' as const, detail: 'node --token sk-1' },
    ]
    const web: StateServer = { id: 'web', status: 'running', health: 'unhealthy', lastError: null, unhealthySince: 5, history: { events } }
    expect(line('default', web)).toMatch(/^web +unhealthy +← needs attention: answered 503$/)
    expect(statusServer('default', web)).toEqual({ workspaceId: 'default', id: 'web', status: 'running', health: 'unhealthy', attention: true, lastError: 'answered 503', unhealthySince: 5 })
    expect(line('default', { id: 'db', status: 'stopped', health: 'unknown', stoppedByPanel: true })).toContain('needs attention')
    expect(statusServer('default', { id: 'ok', status: 'stopped', health: 'unknown', lastError: null, unhealthySince: null })).toEqual({ workspaceId: 'default', id: 'ok', status: 'stopped', health: 'unknown' })
  })

  it('distinguishes pending edits from failures in a single panel read', () => {
    const server = { id: 'web', status: 'running', panelStopAction: 'stop' as const, restartRequired: true, restartFields: ['persistent', 'args'] }
    const summary = statusServer('dev', server)
    expect(summary).toMatchObject(server)
    expect(line('dev', server)).toContain('stops with panel')
    expect(summary).not.toHaveProperty('attention')
    expect(line('dev', server)).toContain('restart pending: persistent, args')
    expect(line('dev', { ...server, health: 'unhealthy' })).toMatch(/restart pending.*needs attention/)
    expect(line('dev', { ...server, restartRequired: false })).not.toContain('restart pending')
  })

  it('prints nothing for a panel with no servers', () => {
    expect(serverLines([])).toEqual([])
  })

  it('keeps a reason on one line, without colour codes, within 200 characters', () => {
    expect(oneLine('\u001B[31mone\u001B[0m\r\n\ttwo\u0007 ')).toBe('one two')
    expect(oneLine('x'.repeat(200))).toHaveLength(200)
    expect(oneLine('x'.repeat(201))).toBe(`${'x'.repeat(199)}…`)
  })
})

describe('the other problems status lists', () => {
  const job = (id: string, extra: Partial<JobEntryView>): JobEntryView => ({ id, enabled: true, command: 'x', args: [], schedule: '', running: false, ...extra })
  const last = (outcome: NonNullable<JobEntryView['last']>['outcome'], exitCode: number | null = null, signal: string | null = null) => ({ runId: 'r', outcome, exitCode, signal, startedAt: 1 })

  it('names a config or jobs file, an orphan, a broken job and a failed run, and nothing for a cancelled one', () => {
    const workspaces: StateWorkspace[] = [
      { id: 'default', servers: [], configError: 'bad\njson', jobsError: 'no', orphans: [{ serverId: 'old', pid: 42, startedAt: null }] },
      {
        id: 'media',
        servers: [],
        configError: null,
        jobs: [
          job('broken', { problem: 'command is missing' }),
          job('code', { last: last('failed', 2) }),
          job('killed', { last: last('failed', null, 'SIGKILL') }),
          job('slow', { last: last('timeout') }),
          job('absent', { last: last('spawn-error') }),
          job('stopped', { last: last('cancelled') }),
          job('fine', { last: last('ok', 0) }),
          job('new', {}),
        ],
      },
    ]
    const problems = panelProblems(workspaces)
    expect(problems.filter(problem => problem.runId === 'r').map(problem => problem.id)).toEqual(['code', 'killed', 'slow', 'absent'])
    expect(problems.map(problem => [problem.kind, problem.workspaceId, problem.id, problem.message])).toEqual([
      ['config', 'default', undefined, 'bad json'],
      ['jobs-file', 'default', undefined, 'no'],
      ['orphan', 'default', 'old', 'pid 42 still runs, but no entry declares it any more'],
      ['job-broken', 'media', 'broken', 'command is missing'],
      ['job-failed', 'media', 'code', 'the last run failed with exit code 2'],
      ['job-failed', 'media', 'killed', 'the last run failed with signal SIGKILL'],
      ['job-failed', 'media', 'slow', 'the last run timed out'],
      ['job-failed', 'media', 'absent', 'the last run could not start'],
    ])
    expect(problemLines(problems).slice(0, 4)).toEqual([
      'config of workspace default  ← bad json',
      'jobs file of workspace default  ← no',
      'orphan old  ← pid 42 still runs, but no entry declares it any more',
      'job media/broken  ← command is missing',
    ])
  })
})
