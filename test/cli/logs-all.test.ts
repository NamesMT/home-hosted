import fs from 'node:fs'
import path from 'node:path'
import { describe, expect } from 'vitest'
import { cliTest } from '../support/cli-case'

type Line = [ts: number, stream: string, text: string]

const it = cliTest.extend('written', ({ home }) => (file: string, lines: Line[]) => {
  const target = path.join(home, '.hh', file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, lines.map(([ts, stream, text]) => `${JSON.stringify({ ts, stream, text })}\n`).join(''))
})

describe.concurrent('logs --all, with no panel', () => {
  it('searches every workspace, servers, jobs and rotations, in the order written', async ({ home, runCli, written }) => {
    const now = Date.now()
    written('default/.logs/web.log', [[now - 1000, 'stderr', 'Error: late'], [now, 'stdout', 'fine']])
    written('default/.logs/web.log.1', [[now - 9000, 'stdout', 'error: rotated']])
    written('default/.logs/jobs/nightly.log', [[now - 5000, 'stdout', 'an ERROR in a job']])
    written('staging/.logs/api.log', [[now - 3000, 'stdout', 'error elsewhere'], [now - 7_200_000, 'stdout', 'error long ago']])
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }] }))

    const all = JSON.parse((await runCli(['logs', '--all', '--search', 'error', '--since', '1h', '--json'])).stdout)
    expect(all.matched).toBe(4)
    expect(all.lines.map((line: { workspaceId: string, kind: string, id: string }) => `${line.kind} ${line.workspaceId}/${line.id}`)).toEqual(['server default/web', 'job default/nightly', 'server staging/api', 'server default/web'])

    const last = await runCli(['logs', '--all', '--search', 'error', '--lines', '1'])
    expect(last.stdout).toContain('the last 1 of 5 lines')
    expect(last.stdout).toMatch(/default\/web \[stderr\] Error: late/)
    const one = await runCli(['logs', '--all', '-w', 'staging'])
    expect(one.stdout).toContain('error elsewhere')
    expect(one.stdout).not.toContain('default/')
  })

  it('refuses what it cannot do with every log', async ({ runCli }) => {
    for (const [args, why] of [[['web'], 'takes no id'], [['--follow'], 'watches one log'], [['-w', 'nope'], 'unknown workspace "nope"'], [['--search', ' '], 'needs some text']] as const) {
      const run = await runCli(['logs', '--all', ...args])
      expect(run.status, args.join(' ')).toBe(1)
      expect(run.stderr).toContain(why)
    }
  })
})
