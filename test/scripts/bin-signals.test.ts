import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { testPort } from '../support/ports'

/**
 * Node does not forward a signal to a child, and `kill <shim>` from a supervisor hits only the shim.
 * Real processes, because the defect lives in `spawn`'s signal plumbing.
 */
const root = new URL('../..', import.meta.url).pathname
const bin = path.join(root, 'bin', 'home-hosted.mjs')

let home: string | null = null

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

/** Wait until `alive(pid)` matches, so the test never races the spawn or the shutdown. */
async function until(predicate: () => boolean, what: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate())
      return
    await new Promise(resolve => setTimeout(resolve, 50))
  }
  throw new Error(`waitFor timed out after ${timeoutMs}ms: ${what}`)
}

let childPid: number | undefined

afterEach(async () => {
  /** Kill the child before removing its home, even on failure, or a red run leaks an orphan holding a port. */
  if (childPid !== undefined && alive(childPid)) {
    try {
      process.kill(childPid, 'SIGKILL')
    }
    catch { /* already gone */ }
    await new Promise(resolve => setTimeout(resolve, 200))
  }
  childPid = undefined
  if (home !== null)
    fs.rmSync(home, { recursive: true, force: true })
  home = null
})

it('runs the installed CLI in the original process with the caller’s project and arguments', () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh bin #-'))
  const entry = path.join(home, 'bin', 'home-hosted.mjs')
  const built = path.join(home, 'dist', 'cli.js')
  fs.mkdirSync(path.dirname(entry))
  fs.mkdirSync(path.dirname(built))
  fs.copyFileSync(new URL('../../bin/home-hosted.mjs', import.meta.url), entry)
  fs.writeFileSync(built, 'console.log(JSON.stringify([process.pid, process.cwd(), process.env.HHOSTED_PROJECT, ...process.argv.slice(1)]))')
  const run = spawnSync(process.execPath, [entry, 'show', 'a b'], {
    encoding: 'utf8',
    env: { ...process.env, HHOSTED_PROJECT: undefined },
  })
  expect(run.status, run.stderr).toBe(0)
  expect(JSON.parse(run.stdout)).toEqual([run.pid, process.cwd(), process.cwd(), fs.realpathSync(built), 'show', 'a b'])
})

it('keeps launcher-only flags out of the arguments used to relaunch the CLI', () => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-flags-'))
  const entry = path.join(home, 'bin', 'home-hosted.mjs')
  fs.mkdirSync(path.dirname(entry))
  fs.mkdirSync(path.join(home, 'dist'))
  fs.copyFileSync(new URL('../../bin/home-hosted.mjs', import.meta.url), entry)
  fs.writeFileSync(path.join(home, 'once.cjs'), '')
  fs.writeFileSync(path.join(home, 'dist', 'cli.js'), 'console.log(JSON.stringify([process.execArgv, process.cwd(), ...process.argv.slice(2)]))')
  const run = spawnSync(process.execPath, ['--require', './once.cjs', entry, 'up', '--project', 'elsewhere'], {
    encoding: 'utf8',
    cwd: home,
  })
  expect(run.status, run.stderr).toBe(0)
  expect(JSON.parse(run.stdout)).toEqual([[], fs.realpathSync(home), 'up', '--project', 'elsewhere'])
})

describe('the bin shim forwards a stop signal', () => {
  // POSIX signals only: `SIGTERM` on Windows is `TerminateProcess`, which the shim's handler never sees.
  it.runIf(process.platform !== 'win32')('stops the CLI it spawned when it is told to stop', async () => {
    home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-bin-signal-'))
    // A real port: `--port 0` is refused, and a child that exits at once makes the test vacuous.
    const port = await testPort()
    const shim = spawn(process.execPath, [bin, 'up', '--foreground', '--port', String(port)], {
      cwd: root,
      env: { ...process.env, HHOSTED_HOME: home },
      stdio: 'ignore',
    })

    /** The child is found through `run.json`: `/proc/.../children` is Linux-only and `up` rewrites its argv. */
    await until(() => {
      try {
        const run = JSON.parse(fs.readFileSync(path.join(home!, '.hh', 'run.json'), 'utf8')) as { pid?: number }
        childPid = typeof run.pid === 'number' ? run.pid : undefined
        return childPid !== undefined && alive(childPid)
      }
      catch {
        return false
      }
    }, 'the panel to write run.json with its pid')
    expect(childPid, 'the shim must have a child before a signal means anything').toBeDefined()

    shim.kill('SIGTERM')
    await until(() => !alive(childPid!), 'the child to stop once the shim was told to', 25_000)
  }, 60_000)
})
