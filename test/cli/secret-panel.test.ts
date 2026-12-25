import type { ServerStatus } from '#src/shared/contracts'
import fs from 'node:fs'
import path from 'node:path'
import { expect, it, onTestFinished } from 'vitest'
import { makeFixture, makeView } from '../api/fixture'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { runCliAsync } from '../support/run-cli'
import { serveApp } from '../support/serve-app'

const { home, runCli, routes, servers, writeRuntime } = await cliPanelFixture()
const runFile = path.join(home, '.hh', 'run.json')

it('names the workspace on every request: without one, a panel uses its first', async () => {
  const { url, asked } = await routes({
    '/_hh/servers': { body: { servers: [{ id: 'app', config: { secretEnv: ['KEY'] } }] } },
    '/_hh/servers/secrets/app': { body: { ok: true } },
  })
  writeRuntime(url)
  for (const args of [['secret', 'unset', 'app', 'KEY', '-w', 'default'], ['secret', 'ls', 'app', '-w', 'default']])
    await runCli(args)
  const about = asked.filter(request => /servers|jobs/.test(request))
  expect(about.length).toBeGreaterThanOrEqual(3)
  expect(about.filter(request => !request.includes('workspace=default'))).toEqual([])
})

/** The real routes over one server. */
async function panelWith(status: ServerStatus, before?: Parameters<typeof serveApp>[2], secretEnv: string[] = []) {
  const config = { id: 'app', command: 'node', secretEnv }
  const fixture = await makeFixture({ servers: [config], views: [makeView('app', { status, config: config as never })] })
  onTestFinished(() => fixture.cleanup())
  writeRuntime(await serveApp(fixture.app, servers, before))
  return fixture
}

const set = (...args: string[]) => runCliAsync(['secret', 'set', 'app', 'KEY', '--stdin', ...args], { home, input: 'the-value\n' })

it('declares the name and stores the value through a running panel', async () => {
  const fixture = await panelWith('stopped')
  const refused = await set()
  expect(refused.status).toBe(1)
  expect(refused.stderr).toContain('secret set app KEY --declare --stdin')
  expect(fixture.store.getServer('app')!.secretEnv).toEqual([])

  const done = await set('--declare')
  expect(done.status, done.stderr).toBe(0)
  expect(done.output).not.toContain('the-value')
  expect(fixture.store.getServer('app')!.secretEnv).toEqual(['KEY'])
  expect(fixture.secrets.serverEnv('app')).toEqual({ KEY: 'the-value' })
  expect(fixture.store.changeLog.all()).toMatchObject([{ via: 'cli', diffs: [{ path: ['servers', 'app', 'secretEnv'] }] }])
})

it('takes the name back when the panel cannot store the value', async () => {
  const fixture = await panelWith('stopped', undefined, ['OLD'])
  fixture.secrets.setServerEnv = () => {
    throw new Error('the disk is full')
  }
  const failed = await set('--declare')
  expect(failed.status).toBe(1)
  expect(fixture.store.getServer('app')!.secretEnv).toEqual(['OLD'])
})

it('keeps every name and value of several run at once', async () => {
  const fixture = await panelWith('stopped')
  const names = ['A', 'B', 'C', 'D']
  const runs = await Promise.all(names.map(name => runCliAsync(['secret', 'set', 'app', name, '--declare', '--stdin'], { home, input: `value-${name}\n` })))
  expect(runs.map(run => run.status), runs.map(run => run.stderr).join()).toEqual([0, 0, 0, 0])
  expect([...fixture.store.getServer('app')!.secretEnv].sort()).toEqual(names)
  expect(Object.keys(fixture.secrets.serverEnv('app')).sort()).toEqual(names)
})

it('says to restart a panel too old to declare a name with its value', async () => {
  await panelWith('stopped', (_method, path) => path.includes('/secrets/') ? { status: 400, code: 'INVALID_INPUT', message: 'validation failed', detail: [{ message: 'declare must be removed' }] } : undefined)
  expect((await set('--declare')).stderr).toMatch(/cannot declare a name this way — restart it/)
})

it('names the restart a running server needs, and says nothing for a stopped one', async () => {
  await panelWith('running', undefined, ['KEY'])
  expect((await set()).stdout).toMatch(/keeps what it was started with until `.* restart app`/)
  const json = JSON.parse((await set('--json', '-w', 'default')).stdout) as Record<string, unknown>
  expect(json).toMatchObject({ stored: true, restartRequired: true, restartCommand: expect.stringMatching(/ restart app -w default$/) })
  const unset = await runCli(['secret', 'unset', 'app', 'KEY'])
  expect(unset.stdout, unset.stderr).toContain('restart app')

  await panelWith('stopped', undefined, ['KEY'])
  const quiet = await set('--json')
  expect(JSON.parse(quiet.stdout)).toEqual({ server: 'app', workspace: 'default', name: 'KEY', stored: true })
})

it('asks again which panel runs once it has the value, and whether the name is still declared', async () => {
  const later = await panelWith('running', undefined, ['KEY'])
  const laterRecord = fs.readFileSync(runFile)
  // The panel it met first is replaced while it waits for the value.
  const first = await panelWith('stopped', () => void fs.writeFileSync(runFile, laterRecord), ['KEY'])
  const done = await set()
  expect(done.status, done.stderr).toBe(0)
  expect(done.stdout).toContain('restart app')
  expect(later.secrets.serverEnv('app')).toEqual({ KEY: 'the-value' })
  expect(first.secrets.serverEnv('app')).toEqual({})

  const without = await panelWith('stopped')
  const withoutRecord = fs.readFileSync(runFile)
  await panelWith('stopped', () => void fs.writeFileSync(runFile, withoutRecord), ['KEY'])
  const refused = await set()
  expect(refused.status).toBe(1)
  expect(refused.stderr).toContain('--declare')
  expect(without.store.getServer('app')!.secretEnv).toEqual([])
})
