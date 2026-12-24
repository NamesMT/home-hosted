import type { ChildProcess } from 'node:child_process'
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { testPort } from '../support/ports'

/** Driven for real under a bare env, because an inherited `PATH` would hide the bug. */
const repo = process.cwd()
const node = process.execPath
const scratch: string[] = []

afterEach(() => {
  for (const dir of scratch.splice(0))
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})

/** `PATH` without the directories that hold node or pnpm: an editor task or a unit may have neither. */
function barePath(): string {
  const names = ['node', 'node.exe', 'pnpm', 'pnpm.cmd', 'pnpm.exe']
  return (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(dir => dir.length > 0 && !names.some(name => fs.existsSync(path.join(dir, name))))
    .join(path.delimiter) || '/nonexistent'
}

/**
 * `dev.mjs` never exits, so this returns once the panel prints `Listening on` and vite `ready in`;
 * `deadlineMs` bounds a run that never gets there.
 */
interface DevRun { stdout: string, stderr: string, status: number | null }

/** The panel and vite outlive a kill on the supervisor alone, and a leftover vite refuses the next one. */
function endGroup(child: ChildProcess): void {
  try {
    if (process.platform === 'win32' || child.pid === undefined)
      child.kill('SIGKILL')
    else
      process.kill(-child.pid, 'SIGKILL')
  }
  catch {
    // Already gone.
  }
}

function runDev(args: string[], searchPath: string, deadlineMs = 120_000): Promise<DevRun> {
  return new Promise((resolve) => {
    const child = spawn(node, [path.join(repo, 'scripts/dev.mjs'), ...args], {
      cwd: repo,
      // Skip the pre-builds: they write `i18n/generated/*.json`, which other workers read concurrently.
      env: { PATH: searchPath, HOME: os.homedir(), HHOSTED_DEV_SKIP_BUILD: '1' },
      // Its own process group, so the panel and vite can be ended with it.
      detached: process.platform !== 'win32',
    })
    const out = { stdout: '', stderr: '' }
    // Declared before `settle` reads it: the deadline can fire while the handler is being defined.
    let timer: NodeJS.Timeout | undefined
    const settle = (status: number | null) => {
      clearTimeout(timer)
      endGroup(child)
      resolve({ ...out, status })
    }
    timer = setTimeout(settle, deadlineMs, null)
    const watch = () => {
      if (out.stdout.includes('Listening on') && out.stdout.includes('ready in'))
        settle(0)
    }
    child.stdout.on('data', (chunk) => {
      out.stdout += String(chunk)
      watch()
    })
    child.stderr.on('data', (chunk) => {
      out.stderr += String(chunk)
    })
    child.on('exit', code => settle(code))
  })
}

describe('scripts/dev.mjs needs neither node nor pnpm on PATH', () => {
  it('starts both processes instead of crashing on a spawn it cannot resolve', async () => {
    const scratchHome = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-devpath-'))
    scratch.push(scratchHome)

    /** Ports from this worker's block: fixed ports collide with a panel another run left behind. */
    const panelPort = String(await testPort())
    const uiPort = String(await testPort())
    const { stdout, stderr } = await runDev([
      '--port',
      panelPort,
      '--ui-port',
      uiPort,
      '--home',
      scratchHome,
    ], barePath())

    expect(stderr, 'a spawn failure must be reported, not thrown').not.toContain('Unhandled \'error\' event')
    expect(stderr, 'no raw ENOENT stack').not.toContain('ENOENT')
    expect(stderr, 'no child left without a node on PATH').not.toContain('env: \'node\': No such file or directory')

    expect(stdout).toContain(panelPort)
    expect(stdout).toContain(uiPort)
    // Positive signals, not an exit code: the banner names both ports even when a child failed to bind.
    expect(stdout, 'the panel never started listening').toContain('Listening on')
    expect(stdout, 'vite never became ready').toContain('ready in')
  }, 150_000)

  /** The absence of the build banner proves nothing was spawned: it prints before any child starts. */
  it('prints its usage for --help and starts nothing', () => {
    for (const flag of ['--help', '-h']) {
      const result = spawnSync(node, [path.join(repo, 'scripts', 'dev.mjs'), flag], {
        cwd: repo,
        encoding: 'utf8',
        timeout: 30_000,
        env: { PATH: barePath(), HOME: os.tmpdir() },
      })

      expect(result.status, `${flag} must exit cleanly — stderr: ${result.stderr}`).toBe(0)
      expect(result.stdout, `${flag} must say what the command does`).toContain('pnpm dev')
      expect(result.stdout, `${flag} must name the flags`).toContain('--ui-port')
      expect(
        result.stdout,
        `${flag} started building the UI instead of answering — the flag reached the panel`,
      ).not.toContain('building the stock UI')
    }
  }, 90_000)
})
