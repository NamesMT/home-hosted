import type { ChildProcess } from 'node:child_process'
import type net from 'node:net'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach } from 'vitest'
import { isProcessAlive } from '#src/providers/port'
import { testPort } from './ports'
import { cliArgv } from './run-cli'

/**
 * The `server-action*` CLI suites: a throwaway home, a fake in-process panel, and a run.json naming it.
 * Call `cliPanelFixture()` once per file, at top level.
 */

const root = fileURLToPath(new URL('../..', import.meta.url))

export interface Panel {
  url: string
  /** The last action request, never the read-back `start` makes. */
  seen: { path?: string, token?: string, readBack?: string }
}

export async function cliPanelFixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-server-cmd-'))

  /** From this worker's port block: the default 3999 may be a developer's real panel, which `down` would find. */
  const controlPort = await testPort()
  fs.mkdirSync(path.join(home, '.hh'), { recursive: true })
  fs.writeFileSync(path.join(home, '.hh', 'settings.json'), JSON.stringify({
    meta: { writtenBy: '0.11.0', schema: 2 },
    control: { port: controlPort, host: 'local' },
  }, null, 2))

  function runCliWithInput(args: string[], input?: string): Promise<{ status: number | null, stdout: string, stderr: string }> {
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
      child.stdin.end(input)
      child.once('close', status => resolve({ status, stdout, stderr }))
    })
  }

  const servers: http.Server[] = []
  /** Stranger processes spawned as stand-ins for a recycled pid; killed after each test. */
  const children: ChildProcess[] = []

  afterEach(async () => {
    await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
      server.closeAllConnections()
      server.close(() => resolve())
    })))
    for (const child of children.splice(0)) {
      if (child.pid !== undefined && isProcessAlive(child.pid))
        child.kill('SIGKILL')
    }
    // Dropped per test: a leftover run.json naming this process is what `down` would signal.
    await fs.promises.rm(path.join(home, '.hh', 'run.json'), { force: true })
  })

  afterAll(async () => {
    await fs.promises.rm(home, { recursive: true, force: true })
  })

  /** A throwaway panel that answers one status and body, and records what it was asked. */
  async function panel(status: number, body: string, contentType = 'application/json'): Promise<Panel> {
    const seen: Panel['seen'] = {}
    const server = http.createServer((req, res) => {
      seen.token = req.headers['x-home-hosted-token'] as string | undefined
      // `start`/`stop` ask about the entry before acting; an answer with no status lets them go ahead.
      if (req.method === 'GET' && req.url?.startsWith('/_hh/servers/') && seen.path === undefined) {
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ id: 'web' }))
        return
      }
      // `start` reads the entry back after the action, so answer that too; it is recorded apart from the action.
      if (req.method === 'GET' && req.url?.startsWith('/_hh/servers/')) {
        seen.readBack = req.url
        res.statusCode = 200
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({ id: 'web', status: 'running', lastError: null }))
        return
      }
      seen.path = req.url
      res.statusCode = status
      res.setHeader('content-type', contentType)
      res.end(body)
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address() as net.AddressInfo
    return { url: `http://127.0.0.1:${address.port}`, seen }
  }

  /** A panel answering each path (query ignored) with one status and body, and 404 elsewhere. */
  async function routes(answers: Record<string, { status?: number, body: unknown }>): Promise<{ url: string, asked: string[] }> {
    const asked: string[] = []
    const server = http.createServer((req, res) => {
      asked.push(`${req.method} ${req.url}`)
      const answer = answers[(req.url ?? '').split('?')[0]!]
      res.statusCode = answer === undefined ? 404 : answer.status ?? 200
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(answer === undefined ? { code: 'NOT_FOUND', message: `no route ${req.url}` } : answer.body))
    })
    servers.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    return { url: `http://127.0.0.1:${(server.address() as net.AddressInfo).port}`, asked }
  }

  /** A run.json the CLI accepts, pointing at `url` and claiming `version`. */
  function writeRuntime(url: string, version = '0.9.9', overrides: { pid?: number, startedAt?: number } = {}): void {
    const address = new URL(url)
    const file = path.join(home, '.hh', 'run.json')
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, `${JSON.stringify({
      version,
      pid: overrides.pid ?? process.pid,
      url,
      probeUrl: url,
      protocol: 'http',
      port: Number(address.port),
      bindHost: '127.0.0.1',
      startedAt: overrides.startedAt ?? Date.now(),
      projectDir: home,
      dataRoot: home,
      configPath: path.join(home, '.hh', 'default', 'servers.config.json'),
      logFile: path.join(home, '.hh', '.logs', 'home-hosted.log'),
      token: 'local-token',
    }, null, 2)}\n`)
  }

  /** A pid that is alive but whose process started long after the record was written. */
  async function recycledPid(): Promise<{ pid: number, startedAt: number }> {
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' })
    children.push(child)
    if (child.pid === undefined)
      throw new Error('could not spawn the stranger')
    // The record claims to have been written an hour ago, so a pid born just now cannot be it.
    return { pid: child.pid, startedAt: Date.now() - 3600_000 }
  }

  const runCli = (args: string[]) => runCliWithInput(args)
  return { home, controlPort, runCli, runCliWithInput, servers, panel, routes, writeRuntime, recycledPid }
}
