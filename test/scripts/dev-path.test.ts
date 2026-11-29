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
    fs.rmSync(dir, { recursive: true, force: true })
})

/**
 * Removes only node's own directory: a standalone pnpm elsewhere on `PATH` must stay, or the test checks
 * the install layout rather than the code. Null when no pnpm sits beside node.
 */
function pathWithoutPnpm(): string | null {
  const nodeDir = path.dirname(node)
  if (!fs.existsSync(path.join(nodeDir, process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm')))
    return null
  const rest = (process.env.PATH ?? '')
    .split(path.delimiter)
    .filter(dir => dir.length > 0 && dir !== nodeDir)
  return rest.join(path.delimiter) || '/usr/bin:/bin'
}

/**
 * `dev.mjs` never exits, so this returns once the panel prints `Listening on` and vite `ready in`;
 * `deadlineMs` bounds a run that never gets there.
 */
interface DevRun { stdout: string, stderr: string, status: number | null }

function runDev(args: string[], searchPath: string, deadlineMs = 120_000): Promise<DevRun> {
  return new Promise((resolve) => {
    const child = spawn(node, [path.join(repo, 'scripts/dev.mjs'), ...args], {
      cwd: repo,
      // Skip the pre-builds: they write `i18n/generated/*.json`, which other workers read concurrently.
      env: { PATH: searchPath, HOME: os.homedir(), HHOSTED_DEV_SKIP_BUILD: '1' },
    })
    const out = { stdout: '', stderr: '' }
    // Declared before `settle` reads it: the deadline can fire while the handler is being defined.
    let timer: NodeJS.Timeout | undefined
    const settle = (status: number | null) => {
      clearTimeout(timer)
      child.kill('SIGKILL')
      // The grandchildren outlive a kill on the direct child; the caller clears them by port.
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

/** The supervisor's grandchildren survive its kill; matched by port and scratch home since their pids are unknown. */
function killLeftovers(port: string, home: string): void {
  if (process.platform === 'win32')
    return
  // `pgrep -f` takes a regex, so one pattern per term; a pattern starting with `--` needs `--` before it.
  for (const pattern of [`--port ${port}`, `--home ${home}`]) {
    const found = spawnSync('pgrep', ['-f', '--', pattern], { encoding: 'utf8' })
    for (const pid of (found.stdout ?? '').split('\n').map(line => line.trim()).filter(Boolean)) {
      try {
        process.kill(Number(pid), 'SIGKILL')
      }
      catch {
        // Already gone.
      }
    }
  }
}

describe('scripts/dev.mjs finds pnpm without it being on PATH', () => {
  /** Skipped where no pnpm sits beside node: there is nothing for the resolution to find. */
  const strippedPath = pathWithoutPnpm()

  it.skipIf(strippedPath === null)('starts both processes instead of crashing on a spawn it cannot resolve', async () => {
    // `it.skipIf` narrows nothing for the compiler, so say it once here rather than casting below.
    if (strippedPath === null)
      throw new Error('unreachable: the case is skipped without a pnpm beside node')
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
    ], strippedPath)

    killLeftovers(panelPort, scratchHome)
    killLeftovers(uiPort, scratchHome)

    expect(stderr, 'a spawn failure must be reported, not thrown').not.toContain('Unhandled \'error\' event')
    expect(stderr, 'no raw ENOENT stack').not.toContain('spawn pnpm ENOENT')
    expect(stderr, 'no child left without a node on PATH').not.toContain('env: \'node\': No such file or directory')

    expect(stdout).toContain(panelPort)
    expect(stdout).toContain(uiPort)
    // Positive signals, not an exit code: the banner names both ports even when a child failed to bind.
    expect(stdout, 'the panel never started listening').toContain('Listening on')
    expect(stdout, 'vite never became ready').toContain('ready in')
  }, 150_000)

  /** The absence of the build banner proves nothing was spawned: it prints before any child starts. */
  it('prints its usage for --help and starts nothing', () => {
    // Help must work on a `PATH` with no pnpm too — it is the answer to "why did this not run".
    const bare = pathWithoutPnpm() ?? (process.env.PATH ?? '/usr/bin:/bin')
    for (const flag of ['--help', '-h']) {
      const result = spawnSync(node, [path.join(repo, 'scripts', 'dev.mjs'), flag], {
        cwd: repo,
        encoding: 'utf8',
        timeout: 30_000,
        env: { PATH: bare, HOME: os.tmpdir() },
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
