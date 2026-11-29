import type { ChildProcess } from 'node:child_process'
import type net from 'node:net'
import type { NannyState } from '#src/shared/contracts'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { nannyStatePath, writeNannyState } from '#src/providers/nanny'
import { isProcessAlive } from '#src/providers/port'
import { cliArgv } from './run-cli'

/** The `down-persistent*` CLI suites; call `downPersistentFixture()` once per file, at top level. */

const root = fileURLToPath(new URL('../..', import.meta.url))

export function downPersistentFixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-down-persistent-'))

  /** A leaked temp dir fails no assertion, so it is swept here. */
  afterAll(() => {
    fs.rmSync(home, { recursive: true, force: true })
  })

  const spawned: ChildProcess[] = []

  function runCli(args: string[]): Promise<{ status: number | null, stdout: string, stderr: string }> {
    return new Promise((resolve) => {
      const [executable, ...argv] = cliArgv(args)
      const child = spawn(executable, argv, {
        cwd: root,
        env: { ...process.env, HHOSTED_HOME: home, HHOSTED_PROJECT: home },
      })
      let stdout = ''
      let stderr = ''
      child.stdout.setEncoding('utf8')
      child.stderr.setEncoding('utf8')
      child.stdout.on('data', (chunk: string) => {
        stdout += chunk
      })
      child.stderr.on('data', (chunk: string) => {
        stderr += chunk
      })
      child.once('close', status => resolve({ status, stdout, stderr }))
    })
  }

  /** A long-lived process standing in for a nanny, killed whatever the test does. */
  function spawnStub(): number {
    const child = spawn(process.execPath, ['-e', 'process.on(\'SIGTERM\', () => process.exit(0)); setInterval(() => {}, 1000)'], { detached: true, stdio: 'ignore' })
    child.unref()
    spawned.push(child)
    return child.pid!
  }

  const listening: net.Server[] = []

  /** Removes the record a previous test may have left, so it cannot answer for this one. */
  function zshHome(): void {
    fs.rmSync(path.join(home, '.hh', 'run.json'), { force: true })
  }

  /** A settings.json naming `port` — the only record left once run.json is gone. */
  function writeSettings(port: number): void {
    const settings = { meta: { writtenBy: '0.11.0', schema: CONFIG_SCHEMA }, control: { port, host: 'local' } }
    fs.mkdirSync(path.join(home, '.hh'), { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`)
  }

  /**
   * A workspace whose `.state` describes one running persistent entry, declared in the servers config
   * so the stop reads its own policy rather than the defaults.
   */
  function writePersistent(
    workspaceId: string,
    serverId: string,
    nannyPid: number,
    overrides: Partial<NannyState> = {},
    config: Record<string, unknown> = {},
  ): string {
    const stateDir = path.join(home, '.hh', workspaceId, '.state')
    fs.mkdirSync(stateDir, { recursive: true })
    fs.mkdirSync(path.join(home, '.hh', workspaceId), { recursive: true })
    // Stamped: an unstamped settings file is unreadable, which widens `down`'s stop budget to the 10 min ceiling.
    fs.writeFileSync(path.join(home, '.hh', workspaceId, 'settings.json'), `${JSON.stringify({ meta: { writtenBy: 'test', schema: CONFIG_SCHEMA } })}\n`)
    // Stamped, or the stop falls back to the default policy.
    fs.writeFileSync(path.join(home, '.hh', workspaceId, 'servers.config.json'), `${JSON.stringify({
      $schema: './servers.config.schema.json',
      meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
      servers: [{ id: serverId, command: process.execPath, args: ['-e', 'setInterval(()=>{},1000)'], persistent: true, autostart: false, ...config }],
    }, null, 2)}\n`)
    const file = nannyStatePath(stateDir, serverId)
    writeNannyState(file, {
      serverId,
      nannyPid,
      childPid: null,
      startedAt: Date.now(),
      logFile: path.join(home, '.hh', workspaceId, '.logs', `${serverId}.log`),
      heartbeatAt: Date.now(),
      ...overrides,
    } as NannyState)
    return file
  }

  afterEach(async () => {
    for (const child of spawned.splice(0)) {
      if (child.pid !== undefined && isProcessAlive(child.pid)) {
        try {
          child.kill('SIGKILL')
        }
        catch {
          // Already gone.
        }
      }
    }
    for (const server of listening.splice(0))
      await new Promise<void>(resolve => server.close(() => resolve()))
  })

  return { home, runCli, spawned, spawnStub, listening, zshHome, writeSettings, writePersistent }
}
