import type { AddressInfo } from 'node:net'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { homeFingerprint } from '#src/helpers/paths'

const dirs: string[] = []
const listeners: http.Server[] = []

function stateRoot(options: {
  workspace?: string
  serverId?: string
  logLines?: string[]
  declares?: string[] | null
} = {}): { home: string, logPath: string } {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-cli-surface-'))
  dirs.push(home)
  const workspace = options.workspace ?? 'default'
  const id = options.serverId ?? 'web'
  const logsDir = path.join(home, '.hh', workspace, '.logs')
  fs.mkdirSync(logsDir, { recursive: true })
  const logPath = path.join(logsDir, `${id}.log`)
  fs.writeFileSync(logPath, `${(options.logLines ?? []).join('\n')}\n`)
  const declares = options.declares === undefined ? [id] : options.declares
  if (declares !== null) {
    fs.writeFileSync(
      path.join(home, '.hh', workspace, 'servers.config.json'),
      `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, servers: declares.map(entry => ({ id: entry, command: 'node' })) }, null, 2)}\n`,
    )
  }
  return { home, logPath }
}

afterEach(async () => {
  await Promise.all(listeners.splice(0).map(server => new Promise<void>((resolve) => {
    server.closeAllConnections()
    server.close(() => resolve())
  })))
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

async function captureLogs(home: string, input: Parameters<typeof import('#src/cli/logs').runLogs>[0]): Promise<{ stdout: string, stderr: string }> {
  process.env.HHOSTED_HOME = home
  vi.resetModules()
  const { runLogs } = await import('#src/cli/logs')
  const out: string[] = []
  const err: string[] = []
  const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
    out.push(String(chunk))
    return true
  })
  const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
    err.push(String(chunk))
    return true
  })
  try {
    await runLogs(input)
  }
  finally {
    outSpy.mockRestore()
    errSpy.mockRestore()
  }
  return { stdout: out.join(''), stderr: err.join('') }
}

describe('logs <id>', () => {
  it('renders a stored server log as text, not as JSON', async () => {
    const { home } = stateRoot({
      logLines: [
        '{"ts":1,"stream":"system","text":"start: node server.js"}',
        '{"ts":2,"stream":"stdout","text":"listening on 3000"}',
      ],
    })

    const { stdout } = await captureLogs(home, { id: 'web' })

    expect(stdout).toContain('start: node server.js')
    expect(stdout).toContain('listening on 3000')
    expect(stdout).not.toContain('"ts":1')
  })

  it('keeps the stored records intact under --json', async () => {
    const { home, logPath } = stateRoot({ logLines: ['{"ts":1,"stream":"system","text":"hello"}'] })

    const { stdout } = await captureLogs(home, { id: 'web', json: true })
    const parsed = JSON.parse(stdout) as { path: string, lines: string[] }

    expect(parsed.path).toBe(logPath)
    expect(parsed.lines[0]).toBe('{"ts":1,"stream":"system","text":"hello"}')
  })

  it('reads the workspace it was told, not the default one', async () => {
    const { home } = stateRoot({ workspace: 'staging', serverId: 'api', logLines: ['{"ts":1,"stream":"stdout","text":"from staging"}'] })
    // A same-named entry in the default workspace, so a wrong lookup would still find a file.
    const defaultDir = path.join(home, '.hh', 'default', '.logs')
    fs.mkdirSync(defaultDir, { recursive: true })
    fs.writeFileSync(path.join(defaultDir, 'api.log'), '{"ts":9,"stream":"stdout","text":"from default"}\n')

    const { stdout } = await captureLogs(home, { id: 'api', workspace: 'staging' })

    expect(stdout).toContain('from staging')
    expect(stdout).not.toContain('from default')
  })

  it('defaults to the workspace the panel defaults to, not the literal `default`', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-cli-surface-'))
    dirs.push(home)
    fs.mkdirSync(path.join(home, '.hh', 'media', '.logs'), { recursive: true })
    fs.writeFileSync(
      path.join(home, '.hh', 'media', '.logs', 'sonarr.log'),
      '{"ts":1,"stream":"stdout","text":"the real log"}\n',
    )
    fs.writeFileSync(
      path.join(home, '.hh', 'workspaces.json'),
      `${JSON.stringify({ meta: { writtenBy: '0.11.0', schema: 1 }, workspaces: [{ id: 'media', label: 'Media' }] }, null, 2)}\n`,
    )

    const { stdout, stderr } = await captureLogs(home, { id: 'sonarr' })

    expect(stderr).toBe('')
    expect(stdout).toContain('the real log')
    expect(stdout).not.toContain(path.join('.hh', 'default', '.logs', 'sonarr.log'))
  })

  it('refuses an id the workspace does not declare, instead of reporting an empty log', async () => {
    const { home } = stateRoot({ serverId: 'web', logLines: ['{"ts":1,"stream":"stdout","text":"hi"}'] })

    const { stdout, stderr } = await captureLogs(home, { id: 'webx' })

    expect(process.exitCode, 'a refusal that keeps its answer would still be a success').toBe(1)
    expect(stdout, 'stdout carries only an answer, and there is none').toBe('')
    expect(stderr).toContain('unknown server "webx"')
    expect(stderr).toContain('web')

    const json = await captureLogs(home, { id: 'webx', json: true })
    expect(json.stdout, '`{ lines: [] }` is the empty success this refusal exists to stop').toBe('')

    process.exitCode = 0
  })

  it('still reads the log of a removed entry, saying the entry is gone', async () => {
    const { home, logPath } = stateRoot({ serverId: 'web', logLines: ['{"ts":1,"stream":"stdout","text":"left behind"}'], declares: [] })

    const { stdout, stderr } = await captureLogs(home, { id: 'web' })

    expect(process.exitCode).toBe(0)
    expect(stdout).toContain('left behind')
    expect(stdout).toContain(logPath)
    expect(stderr).toContain('not in servers.config.json')
  })

  it('answers as before when the workspace config cannot say', async () => {
    const noConfig = stateRoot({ serverId: 'web', declares: null })
    expect((await captureLogs(noConfig.home, { id: 'anything' })).stdout).toContain('no output yet')
    expect(fs.existsSync(path.join(noConfig.home, '.hh', 'default', 'servers.config.json')), 'reading a log must not seed a config').toBe(false)

    const broken = stateRoot({ serverId: 'web' })
    fs.writeFileSync(path.join(broken.home, '.hh', 'default', 'servers.config.json'), '{ broken')
    const answer = await captureLogs(broken.home, { id: 'anything' })
    expect(answer.stdout).toContain('no output yet')
    expect(answer.stderr).toBe('')
  })

  it('refuses a --workspace that names no workspace', async () => {
    const { home } = stateRoot({ serverId: 'web', logLines: ['{"ts":1,"stream":"stdout","text":"hi"}'] })
    fs.writeFileSync(
      path.join(home, '.hh', 'workspaces.json'),
      `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, workspaces: [{ id: 'default', label: 'Default' }] }, null, 2)}\n`,
    )

    const { stdout, stderr } = await captureLogs(home, { id: 'web', workspace: 'typo' })

    expect(process.exitCode, 'a refusal that keeps its answer would still be a success').toBe(1)
    expect(stdout, 'stdout carries only an answer, and there is none').toBe('')
    expect(stderr).toContain('unknown workspace "typo"')

    process.exitCode = 0
    const ok = await captureLogs(home, { id: 'web', workspace: 'default' })
    expect(process.exitCode).toBe(0)
    expect(ok.stdout).toContain('hi')
    expect(ok.stderr).toBe('')
  })

  it('does not refuse the default workspace when the registry lists none', async () => {
    const { home } = stateRoot({ serverId: 'web', logLines: ['{"ts":1,"stream":"stdout","text":"hi"}'] })
    fs.writeFileSync(
      path.join(home, '.hh', 'workspaces.json'),
      `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, workspaces: [] }, null, 2)}\n`,
    )

    const { stdout, stderr } = await captureLogs(home, { id: 'web' })

    expect(process.exitCode, 'an empty registry must not turn a readable log into a refusal').toBe(0)
    expect(stdout).toContain('hi')
    expect(stderr).toBe('')
  })
})

describe('status --json liveness', () => {
  it('carries liveness even when there is no run.json to describe', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-status-liveness-'))
    dirs.push(home)
    // `workspaces.json` is what makes this "initialised but stopped" rather than "never set up".
    fs.mkdirSync(path.join(home, '.hh'), { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), '{"meta":{},"workspaces":[]}\n')

    process.env.HHOSTED_HOME = home
    vi.resetModules()
    const { runStatus } = await import('#src/cli/status')
    const out: string[] = []
    const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
      out.push(String(chunk))
      return true
    })
    try {
      await runStatus(true)
    }
    finally {
      spy.mockRestore()
    }

    const parsed = JSON.parse(out.join('')) as { running: boolean, initialised: boolean, liveness?: string }
    expect(parsed.running).toBe(false)
    expect(parsed.initialised).toBe(true)
    expect(parsed.liveness, 'liveness is part of the documented contract').toBe('gone')
  })
})

describe('status --json exitedCleanly', () => {
  it('reports a deliberate stop as clean, and a tidied crash as not', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-exited-cleanly-'))
    dirs.push(home)
    fs.mkdirSync(path.join(home, '.hh'), { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), '{"meta":{},"workspaces":[]}\n')

    const read = async (): Promise<{ exitedCleanly?: boolean, lastStopAt?: number }> => {
      process.env.HHOSTED_HOME = home
      vi.resetModules()
      const { runStatus } = await import('#src/cli/status')
      const out: string[] = []
      const spy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
        out.push(String(chunk))
        return true
      })
      try {
        await runStatus(true)
      }
      finally {
        spy.mockRestore()
      }
      return JSON.parse(out.join('')) as { exitedCleanly?: boolean, lastStopAt?: number }
    }

    expect((await read()).exitedCleanly).toBe(false)
    expect((await read()).lastStopAt).toBeUndefined()

    const { recordCleanStop } = await import('#src/helpers/last-stop')
    recordCleanStop(1_700_000_000_000)
    const clean = await read()
    expect(clean.exitedCleanly).toBe(true)
    expect(clean.lastStopAt).toBe(1_700_000_000_000)

    fs.rmSync(path.join(home, '.hh', '.last-stop.json'), { force: true })
  })
})

describe('status with no run.json but a panel still answering', () => {
  it('says something is answering, and refuses to pretend it knows what', async () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-status-answering-'))
    dirs.push(home)
    // A real listener, because the claim is about the machine: a stub would only prove `probePort` was called.
    let claims: string | null = homeFingerprint(home)
    const server = http.createServer((_req, res) => {
      res.end(JSON.stringify({ status: 'ok', uptimeMs: 1, ...(claims === null ? {} : { home: claims }) }))
    })
    listeners.push(server)
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const { port } = server.address() as AddressInfo

    fs.mkdirSync(path.join(home, '.hh'), { recursive: true })
    fs.writeFileSync(path.join(home, '.hh', 'workspaces.json'), '{"meta":{},"workspaces":[]}\n')
    fs.writeFileSync(
      path.join(home, '.hh', 'settings.json'),
      `${JSON.stringify({ meta: { writtenBy: 'test', schema: 2 }, control: { port, host: 'local' } }, null, 2)}\n`,
    )

    const read = async (json: boolean): Promise<{ stdout: string, stderr: string }> => {
      process.env.HHOSTED_HOME = home
      vi.resetModules()
      const { runStatus } = await import('#src/cli/status')
      const out: string[] = []
      const err: string[] = []
      const outSpy = vi.spyOn(process.stdout, 'write').mockImplementation((chunk: unknown) => {
        out.push(String(chunk))
        return true
      })
      const errSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk: unknown) => {
        err.push(String(chunk))
        return true
      })
      try {
        await runStatus(json)
      }
      finally {
        outSpy.mockRestore()
        errSpy.mockRestore()
      }
      return { stdout: out.join(''), stderr: err.join('') }
    }

    const text = await read(false)
    expect(process.exitCode, 'no record, so `running: false` and exit 1').toBe(1)
    expect(text.stdout, 'the sentence must not deny a panel that is serving').not.toMatch(/is not running —/)
    expect(text.stdout).toContain(`127.0.0.1:${port}`)
    expect(text.stdout).not.toMatch(/pid \d/)

    const json = JSON.parse((await read(true)).stdout) as { running: boolean, answeringWithoutRecord?: string }
    expect(json.running).toBe(false)
    expect(json.answeringWithoutRecord).toBe(`http://127.0.0.1:${port}`)
    expect(server.listening, 'status probes; it never signals').toBe(true)

    claims = 'another-home'
    const other = JSON.parse((await read(true)).stdout) as { answeringWithoutRecord?: string, portTakenByOther?: number }
    expect(other.answeringWithoutRecord).toBeUndefined()
    expect(other.portTakenByOther).toBe(port)
    expect((await read(false)).stdout).toContain(`port ${port} is taken by another process`)

    await new Promise<void>(resolve => server.close(() => resolve()))
    process.exitCode = 0
    const quiet = await read(true)
    expect(JSON.parse(quiet.stdout).answeringWithoutRecord).toBeUndefined()
  })
})
