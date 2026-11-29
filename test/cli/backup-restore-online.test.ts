import type { ChildProcess } from 'node:child_process'
import type net from 'node:net'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'
import { afterAll, afterEach, describe, expect, it } from 'vitest'

/** `spawn`, never `spawnSync`: the stub panel listens in this process, and a sync wait freezes its event loop. */

const root = fileURLToPath(new URL('../..', import.meta.url))
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-restore-online-'))

afterAll(() => {
  fs.rmSync(home, { recursive: true, force: true })
})

function runCli(args: string[], env: Record<string, string> = {}): Promise<{ status: number | null, output: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', 'tsx', path.join(root, 'src', 'cli.ts'), ...args], {
      cwd: root,
      env: { ...process.env, HHOSTED_HOME: home, HHOSTED_PROJECT: home, NO_COLOR: '1', ...env },
    })
    let output = ''
    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', (chunk: string) => {
      output += chunk
    })
    child.stderr.on('data', (chunk: string) => {
      output += chunk
    })
    child.once('close', status => resolve({ status, output }))
  })
}

const servers: http.Server[] = []
const children: ChildProcess[] = []

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
  for (const child of children.splice(0))
    child.kill('SIGKILL')
  await fs.promises.rm(path.join(home, '.hh', 'run.json'), { force: true })
})

interface Stub {
  url: string
  seen: URLSearchParams | null
  password?: string
}

async function stubPanel(body: unknown): Promise<Stub> {
  const seen: Stub = { url: '', seen: null }
  const server = http.createServer((req, res) => {
    if (req.url?.startsWith('/_hh/backups/restore') === true) {
      seen.seen = new URL(req.url, 'http://127.0.0.1').searchParams
      seen.password = req.headers['x-home-hosted-backup-password'] as string | undefined
      res.statusCode = 200
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify(body))
      return
    }
    res.statusCode = 200
    res.setHeader('content-type', 'application/json')
    res.end('{"status":"ok"}')
  })
  servers.push(server)
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address() as net.AddressInfo
  seen.url = `http://127.0.0.1:${address.port}`
  return seen
}

function writeRuntime(url: string): void {
  const address = new URL(url)
  const file = path.join(home, '.hh', 'run.json')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, `${JSON.stringify({
    version: '0.9.11',
    pid: process.pid,
    url,
    probeUrl: url,
    protocol: 'http',
    port: Number(address.port),
    bindHost: '127.0.0.1',
    startedAt: Date.now(),
    projectDir: home,
    dataRoot: home,
    configPath: path.join(home, '.hh', 'default', 'servers.config.json'),
    logFile: path.join(home, '.hh', '.logs', 'home-hosted.log'),
    token: 'local-token',
  }, null, 2)}\n`)
}

function planBody(): unknown {
  return {
    dryRun: true,
    encrypted: false,
    needsPassword: false,
    items: [{ id: 'global:settings', label: 'Global settings', kind: 'settings', restorable: true, selected: true, note: null }],
    applied: [],
    skipped: [],
    restartRequired: false,
    reloaded: false,
  }
}

describe('restore --from against a running panel', () => {
  it('sends the path as `from`, and never as a name', async () => {
    const created = await stubPanel(planBody())
    writeRuntime(created.url)
    const archive = path.join(home, 'carried', 'backup.zip')
    // The CLI checks the file exists before handing the path over, so the archive must really be there.
    fs.mkdirSync(path.dirname(archive), { recursive: true })
    fs.writeFileSync(archive, 'stub: this panel never reads it')

    const result = await runCli(['backup', 'restore', '--from', archive, '--all', '--json'])
    expect(result.status, result.output).toBe(0)
    expect(created.seen, 'the restore request must have reached the panel').not.toBeNull()
    expect(created.seen?.get('from')).toBe(archive)
    expect(created.seen?.get('name')).toBeNull()
    expect(result.output).toContain('backup.zip')
  })

  it('sends HHOSTED_BACKUP_PASSWORD in a header, never the query string', async () => {
    const created = await stubPanel(planBody())
    writeRuntime(created.url)
    const result = await runCli(['backup', 'restore', 'nightly.zip', '--all', '--json'], { HHOSTED_BACKUP_PASSWORD: 'hunter2-long' })
    expect(result.status, result.output).toBe(0)
    expect(created.seen?.get('password')).toBeNull()
    expect(created.password).toBe('hunter2-long')
  })

  it('still takes --password, with a warning, and keeps it out of the query too', async () => {
    const created = await stubPanel(planBody())
    writeRuntime(created.url)
    const result = await runCli(['backup', 'restore', 'nightly.zip', '--all', '--json', '--password', 'hunter2-long'])
    expect(result.status, result.output).toBe(0)
    expect(result.output).toContain('visible in shell history')
    expect(created.seen?.get('password')).toBeNull()
    expect(created.password).toBe('hunter2-long')
  })

  it('sends a name as `name` on the old path, unchanged', async () => {
    const created = await stubPanel(planBody())
    writeRuntime(created.url)

    const result = await runCli(['backup', 'restore', 'nightly.zip', '--all', '--json'])
    expect(result.status, result.output).toBe(0)
    expect(created.seen?.get('name')).toBe('nightly.zip')
    expect(created.seen?.get('from')).toBeNull()
  })

  it('names a running entry whose data the restore replaced, in the text output', async () => {
    const body = { ...(planBody() as Record<string, unknown>), replacedUnderRunning: [{ workspaceId: 'default', serverId: 'worker', path: '/srv/worker' }] }
    const created = await stubPanel(body)
    writeRuntime(created.url)

    const plan = await runCli(['backup', 'restore', 'nightly.zip', '--all'])
    expect(plan.output).toContain('! worker is running — restoring replaces its data under it; restart it afterwards')

    const applied = await runCli(['backup', 'restore', 'nightly.zip', '--all', '--confirm'])
    expect(applied.status, applied.output).toBe(0)
    expect(applied.output).toContain('! worker is running — its data was replaced under it; restart it')
  })
})
