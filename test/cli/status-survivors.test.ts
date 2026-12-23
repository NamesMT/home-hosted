import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { entryStatePath, writeEntryState } from '#src/providers/entry-state'
import { nannyStatePath, writeNannyState } from '#src/providers/nanny'
import { isProcessAlive } from '#src/providers/port'
import { cliPanelFixture } from '../support/cli-panel-fixture'

const { home, runCli, routes, writeRuntime } = await cliPanelFixture()
const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0))
    child.kill('SIGKILL')
  for (const id of ['default', 'media'])
    fs.rmSync(path.join(home, '.hh', id), { recursive: true, force: true })
})

/** A live process recorded as the child of `<workspace>/<id>`, carrying `marker` as its server id. */
async function recordedChild(workspace: string, id: string, marker: string, startedAt = Date.now() + 1000): Promise<number> {
  const child = spawn(process.execPath, ['-e', 'console.log(1);setInterval(() => {}, 1000)'], { env: { ...process.env, HHOSTED_SERVER_ID: marker }, stdio: ['ignore', 'pipe', 'ignore'] })
  children.push(child)
  await new Promise(resolve => child.stdout!.once('data', resolve))
  const dir = path.join(home, '.hh', workspace, '.state')
  fs.mkdirSync(dir, { recursive: true })
  writeEntryState(entryStatePath(dir, id), { restarts: 0, healthRestarts: 0, bootstrapDone: false, pendingLoad: null, lastPid: child.pid!, lastStartedAt: startedAt } as never)
  return child.pid!
}

/** Windows has no per-process environment to read, so nothing there is ever confirmed. */
const confirmable = process.platform !== 'win32'

describe('status with the panel gone', () => {
  it.each([
    ['its record is stale', true],
    ['it left no record', false],
  ])('lists what outlived it when %s, unconfirmed pids included, and signals nothing', async (_name, stale) => {
    const web = await recordedChild('default', 'web', 'web')
    const odd = await recordedChild('media', 'odd', 'somebody-else')
    // Born after its record: a recycled pid, so a stranger.
    await recordedChild('media', 'recycled', 'recycled', Date.now() - 3_600_000)
    if (stale)
      writeRuntime('http://127.0.0.1:1', '0.9.9', { pid: 999_999_999 })

    const [json, text] = await Promise.all([runCli(['status', '--json']), runCli(['status'])])
    expect(json.status, json.stderr).toBe(1)
    const parsed = JSON.parse(json.stdout)
    expect(parsed).toMatchObject({ running: false, liveness: 'gone' })
    expect(parsed.survivors).toEqual([
      { workspaceId: 'default', id: 'web', pid: web, persistent: false, verified: confirmable },
      { workspaceId: 'media', id: 'odd', pid: odd, persistent: false, verified: false },
    ])
    expect(parsed).not.toHaveProperty('persistentRunning')
    expect(text.stdout).toContain('2 other server(s) outlived the panel: default/web')
    expect(text.stdout).toContain(`media/odd (pid ${odd}, not confirmed)`)
    expect(isProcessAlive(web) && isProcessAlive(odd)).toBe(true)
  })

  it('lists a persistent entry in both keys when the record is stale', async () => {
    const pid = await recordedChild('media', 'other', 'other')
    const dir = path.join(home, '.hh', 'media', '.state')
    fs.rmSync(entryStatePath(dir, 'other'))
    writeNannyState(nannyStatePath(dir, 'keep'), { serverId: 'keep', nannyPid: pid, childPid: null, startedAt: Date.now() + 1000, logFile: '', heartbeatAt: Date.now() } as never)
    writeRuntime('http://127.0.0.1:1', '0.9.9', { pid: 999_999_999 })
    const [json, text] = await Promise.all([runCli(['status', '--json']), runCli(['status'])])
    expect(JSON.parse(json.stdout)).toMatchObject({
      persistentRunning: [{ workspaceId: 'media', serverId: 'keep', nannyPid: pid }],
      survivors: [{ workspaceId: 'media', id: 'keep', pid, persistent: true, verified: true }],
    })
    expect(text.stdout).toContain('1 persistent server(s) still running without the panel: media/keep')
    expect(text.stdout).not.toContain('outlived')
  })

  it('claims no survivor while the panel is up', async () => {
    await recordedChild('default', 'web', 'web')
    writeRuntime((await routes({ '/healthz': { body: { status: 'ok' } } })).url)
    const parsed = JSON.parse((await runCli(['status', '--json'])).stdout)
    expect(parsed.running).toBe(true)
    expect(parsed).not.toHaveProperty('survivors')
  })
})
