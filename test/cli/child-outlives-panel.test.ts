import type { ChildProcess } from 'node:child_process'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { testPort } from '../support/ports'

/** The panel runs as `up --foreground` so the test owns its pid and can SIGKILL it. */

const root = fileURLToPath(new URL('../..', import.meta.url))
const homes: string[] = []
const strays: number[] = []

afterEach(async () => {
  for (const pid of strays.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL')
    }
    catch {
    }
  }
  /** Windows releases a survivor's open handles after the pid stops answering; retry rather than fail on `EBUSY`. */
  await new Promise(resolve => setTimeout(resolve, 100))
  await Promise.all(homes.splice(0).map(home =>
    fs.promises.rm(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })))
})

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-outlives-'))
  homes.push(home)
  return home
}

/** The child must write: a silent child survives a closed pipe by never writing to it. */
function seedHome(home: string, controlPort: number, options: { chatty?: boolean } = {}): { pidFile: string } {
  const hh = path.join(home, '.hh')
  const workspace = path.join(hh, 'default')
  fs.mkdirSync(workspace, { recursive: true })
  const pidFile = path.join(home, 'child.pid')
  const chatty = options.chatty ?? true

  fs.writeFileSync(path.join(hh, 'workspaces.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
    workspaces: [{ id: 'default', label: 'default' }],
  }, null, 2))
  fs.writeFileSync(path.join(hh, 'settings.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
    control: { port: controlPort, host: 'local' },
  }, null, 2))

  const childScript = [
    'const fs = require("node:fs")',
    'fs.writeFileSync(process.env.PID_FILE, String(process.pid))',
    chatty
      ? 'setInterval(() => process.stdout.write("tick " + Date.now() + "\\n"), 200)'
      : 'setInterval(() => {}, 1000)',
  ].join('\n')

  fs.writeFileSync(path.join(workspace, 'servers.config.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
    servers: [{
      id: 'chatty',
      command: process.execPath,
      args: ['-e', childScript],
      env: { PID_FILE: pidFile },
      port: null,
      autostart: true,
      restart: { enabled: false },
      health: { enabled: false },
    }],
  }, null, 2))
  return { pidFile }
}

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

async function waitForAlive(pidFile: string, timeoutMs = 60_000): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    if (fs.existsSync(pidFile)) {
      const pid = Number.parseInt(fs.readFileSync(pidFile, 'utf8'), 10)
      if (Number.isInteger(pid) && pid > 0 && isAlive(pid))
        return pid
    }
    if (Date.now() > deadline)
      throw new Error(`the panel never spawned the entry (no live pid in ${pidFile})`)
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

async function waitForPanel(home: string, timeoutMs = 60_000): Promise<{ pid: number, port: number }> {
  const file = path.join(home, '.hh', 'run.json')
  const deadline = Date.now() + timeoutMs
  for (;;) {
    try {
      const runtime = JSON.parse(fs.readFileSync(file, 'utf8')) as { pid?: number, port?: number }
      if (typeof runtime.pid === 'number' && typeof runtime.port === 'number')
        return { pid: runtime.pid, port: runtime.port }
    }
    catch {
    }
    if (Date.now() > deadline)
      throw new Error('the panel never wrote run.json')
    await new Promise(resolve => setTimeout(resolve, 100))
  }
}

function startPanel(home: string, port: number): ChildProcess {
  const child = spawn(process.execPath, [
    '--import',
    'tsx',
    path.join(root, 'src', 'cli.ts'),
    'up',
    '--foreground',
    '--port',
    String(port),
  ], {
    cwd: root,
    env: { ...process.env, HHOSTED_HOME: home, HHOSTED_PROJECT: home },
    stdio: 'ignore',
  })
  return child
}

describe('a supervised child outlives a hard panel death', () => {
  /** Two seconds is four writes at the child's 200 ms cadence, so survival cannot pass by luck. */
  it('survives the panel being SIGKILLed, and is still alive 2 s later', async () => {
    const home = makeHome()
    // Two ports: the panel's control listener, and the entry's own (the panel refuses one it cannot bind).
    const port = await testPort()
    const controlPort = await testPort()
    const { pidFile } = seedHome(home, controlPort)

    const panel = startPanel(home, port)
    strays.push(panel.pid!)
    const childPid = await waitForAlive(pidFile)
    strays.push(childPid)

    const runtime = await waitForPanel(home)
    expect(runtime.pid, 'the panel records its own pid').toBe(panel.pid)

    // SIGKILL, not SIGTERM: a graceful stop closes the pipes by design and proves nothing.
    process.kill(runtime.pid, 'SIGKILL')
    await new Promise(resolve => setTimeout(resolve, 2000))

    expect(isAlive(childPid), 'the child died with the panel: its output was a pipe the panel held').toBe(true)
  }, 120_000)

  it('still delivers the child\'s output to the panel\'s own log', async () => {
    const home = makeHome()
    const port = await testPort()
    const controlPort = await testPort()
    const { pidFile } = seedHome(home, controlPort)

    const panel = startPanel(home, port)
    strays.push(panel.pid!)
    const childPid = await waitForAlive(pidFile)
    strays.push(childPid)

    const logFile = path.join(home, '.hh', 'default', '.logs', 'chatty.log')

    /** Complete lines only: the file is appended in batches, so a partial tail is the usual case. */
    const childLines = (): Array<{ stream?: string, text?: string }> => {
      let text = ''
      try {
        text = fs.readFileSync(logFile, 'utf8')
      }
      catch {
        return []
      }
      const complete = text.split('\n').slice(0, -1)
      const parsed: Array<{ stream?: string, text?: string }> = []
      for (const line of complete) {
        try {
          parsed.push(JSON.parse(line) as { stream?: string, text?: string })
        }
        catch {
        }
      }
      return parsed
    }

    const fromChild = (): Array<{ stream?: string, text?: string }> =>
      childLines().filter(line => line.stream === 'stdout' && line.text?.startsWith('tick'))
    const deadline = Date.now() + 30_000
    while (fromChild().length === 0) {
      if (Date.now() > deadline)
        throw new Error(`the child's stdout never reached ${logFile}; it holds: ${JSON.stringify(childLines().slice(-5))}`)
      await new Promise(resolve => setTimeout(resolve, 100))
    }
    expect(fromChild().length, 'the child\'s lines are in the served log').toBeGreaterThan(0)
  }, 120_000)
})
