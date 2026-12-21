import type { ChildProcess } from 'node:child_process'
import { execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findDockerPortHolder, isProcessAlive, killPortHolders, listPortHolders, parseFiletime, parseProcBirth, parsePsBirth, processBirth, processLiveness, releaseDockerPort, terminatePids, waitForProcessExit } from '#src/providers/port'
import { testPort } from '../support/ports'

const children: ChildProcess[] = []

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.pid !== undefined && isProcessAlive(child.pid))
      child.kill('SIGKILL')
  }
})

function delay(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms))
}

/** A real child that reports ready once its signal handler is installed, so a signal cannot race startup. */
function spawnSleeper(options: { ignoreTerm?: boolean } = {}): Promise<number> {
  const handler = options.ignoreTerm === true ? 'process.on("SIGTERM", () => {}); ' : ''
  const script = `${handler}process.stdout.write("ready\\n"); setInterval(() => {}, 1000)`
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'ignore'] })
  children.push(child)
  if (child.pid === undefined)
    throw new Error('could not spawn a helper process')
  const pid = child.pid

  return new Promise((resolve) => {
    child.stdout?.once('data', () => resolve(pid))
  })
}

async function waitFor(predicate: () => boolean | Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate())
      return
    await delay(25)
  }
  throw new Error('waitFor timed out')
}

/** A port no parallel test can be handed too (see `test/support/ports.ts`). */
async function freePort(): Promise<number> {
  return testPort()
}

async function waitForZombieChild(parentPid: number): Promise<number> {
  let found: number | null = null
  await waitFor(() => {
    // A failing ps (fork limit, EAGAIN on a loaded box) is retried like an empty answer, not a failure.
    let output: string
    try {
      output = execFileSync('ps', ['-o', 'pid=,stat=', '--ppid', String(parentPid)], { encoding: 'utf8' })
    }
    catch {
      return false
    }
    const rows = output
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((line) => {
        const [pid, state] = line.trim().split(/\s+/)
        return { pid: Number(pid), state: state ?? '' }
      })
      .filter(row => row.state.startsWith('Z'))
    if (rows.length > 0) {
      found = rows[0]!.pid
      return true
    }
    return false
  })
  if (found === null)
    throw new Error('no zombie child appeared')
  return found
}

describe('isProcessAlive', () => {
  it('reports a running child, and stops reporting it once it exits', async () => {
    const pid = await spawnSleeper()
    expect(isProcessAlive(pid)).toBe(true)

    process.kill(pid, 'SIGKILL')
    await waitFor(() => !isProcessAlive(pid))
    expect(isProcessAlive(pid)).toBe(false)
  })

  it('treats an unserveable pid as alive, and a gone one as dead', () => {
    expect(isProcessAlive(2 ** 30), 'no such process').toBe(false)

    // A real EPERM needs another user's process, so process.kill is made to answer as the OS does.
    const original = process.kill
    try {
      process.kill = (() => {
        const error = new Error('operation not permitted') as NodeJS.ErrnoException
        error.code = 'EPERM'
        throw error
      }) as typeof process.kill
      expect(isProcessAlive(1), 'EPERM means alive but not ours to signal').toBe(true)

      process.kill = (() => {
        const error = new Error('no such process') as NodeJS.ErrnoException
        error.code = 'ESRCH'
        throw error
      }) as typeof process.kill
      expect(isProcessAlive(1), 'ESRCH means gone').toBe(false)
    }
    finally {
      process.kill = original
    }
  })
})

describe('processLiveness', () => {
  it('calls a pid born after the record recycled, and one born before it live', async () => {
    const pid = await spawnSleeper()
    const birth = await processBirth(pid)
    expect(birth, 'the platform must report a birth time for this test to mean anything').not.toBeNull()

    expect(await processLiveness(pid, birth!.startMs + 3600_000)).toBe('live')
    expect(await processLiveness(pid, birth!.startMs - 3600_000)).toBe('recycled')
  })

  it('reads a dead pid as gone', async () => {
    const pid = await spawnSleeper()
    process.kill(pid, 'SIGKILL')
    await waitFor(() => !isProcessAlive(pid))
    expect(await processLiveness(pid, Date.now())).toBe('gone')
  })

  /** Built from a real zombie: sh forks a background child and then execs, so nothing ever reaps it. */
  it.runIf(process.platform === 'linux')('reads a zombie as gone, though signal 0 succeeds', async () => {
    const parent = spawn('sh', ['-c', 'sleep 0.3 & exec sleep 30'], { stdio: 'ignore' })
    children.push(parent)
    try {
      const pid = await waitForZombieChild(parent.pid!)
      expect(isProcessAlive(pid), 'a zombie still answers signal 0').toBe(true)
      expect(await waitForProcessExit(pid, 0)).toBe(true)
      expect(await waitForProcessExit(parent.pid!, 0)).toBe(false)
      expect(await processLiveness(pid, Date.now())).toBe('gone')
    }
    finally {
      parent.kill('SIGKILL')
    }
  })

  it('reports unknown when the platform cannot give a birth time', async () => {
    const pid = await spawnSleeper()
    expect(await processLiveness(pid, Date.now(), { readBirth: async () => null })).toBe('unknown')
  })

  it('parses a ps start line, with and without the weekday', () => {
    const parsed = parsePsBirth('S Wed Oct  7 19:43:26 2026')
    expect(parsed).not.toBeNull()
    expect(parsed!.zombie).toBe(false)
    expect(new Date(parsed!.startMs).getFullYear()).toBe(2026)
    expect(parsePsBirth('Z Wed Oct  7 19:43:26 2026')!.zombie).toBe(true)
    expect(parsePsBirth('')).toBeNull()
    expect(parsePsBirth('S')).toBeNull()
  })

  it('counts /proc fields from after the last parenthesis in the command name', () => {
    // `S` (state) + 19 fields + starttime at field 22, with a command name containing `)`.
    const stat = `1234 (weird ) name) S ${Array.from({ length: 18 }).fill('0').join(' ')} 500`
    const parsed = parseProcBirth(stat, 1000, 100)
    expect(parsed).not.toBeNull()
    // 1000s of boot + 500 ticks at 100 Hz = 5s.
    expect(parsed!.startMs).toBe(1000 * 1000 + 5000)
    expect(parsed!.zombie).toBe(false)
    expect(parseProcBirth(stat.replace(') S ', ') Z '), 1000, 100)!.zombie).toBe(true)
    expect(parseProcBirth('no parenthesis here', 1000)).toBeNull()
  })

  /** 2026-01-01T00:00:00Z is 11644473600 + 1767225600 seconds after the FILETIME epoch. */
  it('converts FILETIME ticks from the 1601 epoch, not the 0001 one', () => {
    const expected = Date.UTC(2026, 0, 1)
    const filetimeTicks = (expected + 11644473600000) * 1e4
    expect(parseFiletime(filetimeTicks)).toBe(expected)

    const dateTimeTicks = (expected + 62135596800000) * 1e4
    expect(dateTimeTicks).toBeGreaterThan(filetimeTicks)
    expect(parseFiletime(dateTimeTicks)).not.toBe(expected)

    expect(parseFiletime(Number.NaN)).toBeNull()
    expect(parseFiletime(0)).toBeNull()
    expect(parseFiletime(-1)).toBeNull()
  })
})

describe('terminatePids', () => {
  it('stops a process on SIGTERM, without forcing it', async () => {
    const pid = await spawnSleeper()
    const result = await terminatePids([pid], { graceMs: 4000 })

    expect(result.stopped).toEqual([pid])
    expect(result.forced).toEqual([])
    expect(isProcessAlive(pid)).toBe(false)
  })

  // Windows turns every signal into an immediate terminate, so ignoring SIGTERM cannot be expressed there.
  it.runIf(process.platform !== 'win32')('kills what ignores SIGTERM', async () => {
    const pid = await spawnSleeper({ ignoreTerm: true })
    const result = await terminatePids([pid], { graceMs: 300 })

    expect(result.stopped).toEqual([])
    expect(result.forced).toEqual([pid])
    await waitFor(() => !isProcessAlive(pid))
  })

  it('claims nothing about a pid that is already gone', async () => {
    const pid = await spawnSleeper()
    process.kill(pid, 'SIGKILL')
    await waitFor(() => !isProcessAlive(pid))

    const result = await terminatePids([pid], { graceMs: 100 })
    expect(result.stopped).toEqual([])
    expect(result.forced).toEqual([])
  })

  it('deduplicates the pids it was given', async () => {
    const pid = await spawnSleeper()
    const result = await terminatePids([pid, pid], { graceMs: 4000 })

    expect(result.stopped).toEqual([pid])
    expect(result.forced).toEqual([])
  })
})

describe('killPortHolders', () => {
  it('never touches a listener it was told to exclude', async () => {
    const port = await freePort()
    const child = spawn(process.execPath, ['-e', `require("node:net").createServer().listen(${port}, "127.0.0.1")`], { stdio: 'ignore' })
    children.push(child)
    if (child.pid === undefined)
      throw new Error('could not spawn a listener')
    const pid = child.pid

    try {
      await waitFor(async () => (await listPortHolders(port)).includes(pid))

      expect(await killPortHolders(port, new Set([pid]))).toEqual([])
      expect(isProcessAlive(pid)).toBe(true)

      expect(await killPortHolders(port)).toContain(pid)
      await waitFor(() => !isProcessAlive(pid))
    }
    finally {
      if (isProcessAlive(pid))
        process.kill(pid, 'SIGKILL')
    }
  })
})

/** A #!/bin/sh shim: on Windows it would report null, the same answer a missing docker gives. */
const posixShim = it.runIf(process.platform !== 'win32')

describe('findDockerPortHolder', () => {
  async function withFakeDocker(script: string, body: () => Promise<void>): Promise<void> {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-docker-shim-'))
    const bin = path.join(dir, 'docker')
    fs.writeFileSync(bin, `#!/bin/sh\n${script}\n`, { mode: 0o755 })
    const original = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${original ?? ''}`
    try {
      await body()
    }
    finally {
      process.env.PATH = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  }

  posixShim('names the container, its project and the compose directory publishing the port', async () => {
    await withFakeDocker('printf \'blog-web-1\\tblog\\t/srv/blog\\n\'', async () => {
      expect(await findDockerPortHolder(8080)).toEqual({ container: 'blog-web-1', project: 'blog', composeDir: '/srv/blog', port: 8080 })
    })
  })

  posixShim('answers null for a container that is not from compose', async () => {
    await withFakeDocker('printf \'plain-container\\t\\t\\n\'', async () => {
      expect(await findDockerPortHolder(8080)).toEqual({ container: 'plain-container', project: null, composeDir: null, port: 8080 })
    })
  })

  posixShim('answers null when no container publishes the port', async () => {
    await withFakeDocker('exit 0', async () => {
      expect(await findDockerPortHolder(8080)).toBeNull()
    })
  })

  posixShim('answers null when docker is missing, rather than claiming anything', async () => {
    await withFakeDocker('exit 127', async () => {
      expect(await findDockerPortHolder(8080)).toBeNull()
    })
  })
})

describe('releaseDockerPort', () => {
  posixShim('stops the named container and reports success', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-docker-rel-'))
    const bin = path.join(dir, 'docker')
    const calls = path.join(dir, 'calls')
    // Record argv so the test asserts *which* container was stopped, not merely that it ran.
    fs.writeFileSync(bin, `#!/bin/sh\nprintf '%s ' "$@" > ${calls}\nexit 0\n`, { mode: 0o755 })
    const original = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${original ?? ''}`
    try {
      const holder = { container: 'blog-web-1', project: 'blog', composeDir: '/srv/blog', port: 8080 }
      expect(await releaseDockerPort(holder)).toBe(true)
      expect(fs.readFileSync(calls, 'utf8').trim()).toBe('stop blog-web-1')
    }
    finally {
      process.env.PATH = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })

  posixShim('reports failure when docker refuses, rather than claiming the port is free', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-docker-rel-'))
    const bin = path.join(dir, 'docker')
    fs.writeFileSync(bin, '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const original = process.env.PATH
    process.env.PATH = `${dir}${path.delimiter}${original ?? ''}`
    try {
      expect(await releaseDockerPort({ container: 'gone', project: null, composeDir: null, port: 8080 })).toBe(false)
    }
    finally {
      process.env.PATH = original
      fs.rmSync(dir, { recursive: true, force: true })
    }
  })
})
