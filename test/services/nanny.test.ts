import type { NannySpec } from '#src/shared/contracts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'
import {
  HEARTBEAT_STALE_MS,
  NANNY_HEARTBEAT_MS,
  nannyIsAlive,
  nannyLogFile,
  nannySpecPath,
  nannyStatePath,
  readNannyState,
  sweepNannySpecs,
  takeNannySpec,
  writeNannySpec,
} from '#src/providers/nanny'

it('limits idle state rewrites and leaves time for delayed heartbeats on older panels', () => {
  expect(NANNY_HEARTBEAT_MS).toBeGreaterThanOrEqual(15_000)
  expect(NANNY_HEARTBEAT_MS + 10_000).toBeLessThanOrEqual(HEARTBEAT_STALE_MS)
  expect(HEARTBEAT_STALE_MS).toBe(30_000)
})

const CLI_ENTRY = fileURLToPath(new URL('../../src/cli.ts', import.meta.url))

const cleanups: Array<() => Promise<void> | void> = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

async function tempDir(): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-nanny-'))
  // maxRetries: Windows cannot remove a directory a process still holds open.
  cleanups.push(() => fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }))
  return dir
}

function baseSpec(dir: string): NannySpec {
  return {
    serverId: 'keep',
    command: process.execPath,
    args: ['-e', 'setInterval(() => {}, 1000)'],
    cwd: dir,
    env: {},
    logDir: path.join(dir, 'logs'),
    logs: { persist: true, maxBytes: 1_000_000, keep: 3 },
    stop: { signal: 'SIGTERM', killGroup: false, graceMs: 2000, killPortHolders: false },
  }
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

/** Below the 30 s test timeout, so a stall fails with its own message instead of vitest's. */
async function waitFor<T>(what: string, probe: () => T | undefined, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const value = probe()
    if (value !== undefined)
      return value
    if (Date.now() > deadline)
      throw new Error(`waitFor timed out after ${timeoutMs}ms: ${what}`)
    await new Promise(resolve => setTimeout(resolve, 50))
  }
}

function linesOf(file: string): Array<{ stream: string, text: string }> {
  try {
    return fs.readFileSync(file, 'utf8')
      .split('\n')
      .filter(line => line.trim().length > 0)
      .map(line => JSON.parse(line) as { stream: string, text: string })
  }
  catch {
    return []
  }
}

async function startNanny(spec: NannySpec, specPath: string, statePath: string): Promise<number> {
  const { spawn } = await import('node:child_process')
  const handoff = writeNannySpec(specPath, spec)
  const child = spawn(process.execPath, [
    '--import',
    import.meta.resolve('tsx'),
    CLI_ENTRY,
    '__nanny',
    '--id',
    spec.serverId,
    '--spec',
    specPath,
    '--state',
    statePath,
  ], { stdio: 'ignore', env: { ...process.env, ...handoff } })
  child.unref()
  cleanups.push(async () => {
    // Windows refuses to remove a directory a live process sits in, so both pids are killed first.
    const state = readNannyState(statePath)
    const pids = [child.pid, state?.childPid].filter((pid): pid is number => typeof pid === 'number')
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL')
      }
      catch {
        // Already gone.
      }
    }
    const deadline = Date.now() + 10_000
    while (Date.now() < deadline && pids.some(pid => isAlive(pid)))
      await new Promise(resolve => setTimeout(resolve, 50))
  })
  return child.pid!
}

describe('nanny', () => {
  it('authenticates the running generation even with an old timestamp and rejects mismatched records', async () => {
    const home = await tempDir()
    const file = path.join(home, 'keep.json')
    const pid = await startNanny(baseSpec(home), path.join(home, 'keep.spec.json'), file)
    const state = await waitFor('startup record', () => readNannyState(file) ?? undefined)
    expect(state.proof?.version).toBe(1)
    expect(state.nannyPid).toBe(pid)
    const unknownBirth = { statePath: file, readBirth: async () => null }
    expect(await nannyIsAlive({ ...state, heartbeatAt: 0 }, 'keep', unknownBirth)).toBe(true)
    expect(await nannyIsAlive(state, 'keep', { ...unknownBirth, statePath: path.join(home, 'other', 'keep.json') })).toBe(false)
    expect(await nannyIsAlive({ ...state, childPid: process.pid }, 'keep', unknownBirth)).toBe(false)
    expect(await nannyIsAlive({ ...state, nannyPid: process.pid }, 'keep', unknownBirth)).toBe(false)
    expect(await nannyIsAlive(state, 'another', unknownBirth)).toBe(false)
    expect(await nannyIsAlive(state, 'keep', { readBirth: async () => ({ startMs: state.startedAt + 5000, zombie: false }) })).toBe(false)
  })

  /** Node runs a signal handler only between synchronous runs, so an await before spawnManaged makes `pending` live. */
  it('installs its traps before spawning, with no await in between', () => {
    const source = fs.readFileSync(fileURLToPath(new URL('../../src/services/nanny.ts', import.meta.url)), 'utf8')
    const traps = source.indexOf('for (const signal of NANNY_TRAPPED_SIGNALS)')
    const spawn = source.indexOf('spawnManaged(')
    expect(traps, 'the traps must be installed from the shared set').toBeGreaterThan(-1)
    expect(spawn, 'the spawn must be there').toBeGreaterThan(-1)
    expect(traps, 'traps before the child exists').toBeLessThan(spawn)

    const window = source.slice(traps, source.indexOf('spawned = child'))
    expect(window, 'no await between the traps and the spawn').not.toMatch(/\bawait\b/)
  })

  /** Not on Windows: handles are duplicated per process, so a successor never holds this nanny's pipes. */
  it.runIf(process.platform !== 'win32')('exits with its child, even when a successor kept its pipes open', async () => {
    const dir = await tempDir()
    const logDir = path.join(dir, 'logs')
    const specPath = path.join(dir, 'keep.spec.json')
    const statePath = path.join(dir, 'keep.json')
    const grandPidFile = path.join(dir, 'grand.pid')

    const childScript = path.join(dir, 'child.cjs')
    fs.writeFileSync(childScript, [
      'const fs = require(\'node:fs\')',
      'const { spawn } = require(\'node:child_process\')',
      `const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { detached: true, stdio: 'inherit' })`,
      'g.unref()',
      `fs.writeFileSync(${JSON.stringify(grandPidFile)}, String(g.pid))`,
      'console.log(\'child: successor spawned, exiting\')',
      'process.exit(0)',
    ].join('\n'))

    const nannyPid = await startNanny({
      serverId: 'keep',
      command: process.execPath,
      args: [childScript],
      cwd: dir,
      env: {},
      logDir,
      logs: { persist: true, maxBytes: 1_000_000, keep: 3 },
      stop: { signal: 'SIGTERM', killGroup: false, graceMs: 2000, killPortHolders: false },
    }, specPath, statePath)

    const grandPid = await waitFor('the successor to write its pid file', () => {
      try {
        return Number.parseInt(fs.readFileSync(grandPidFile, 'utf8'), 10)
      }
      catch {
        return undefined
      }
    })
    cleanups.push(() => {
      try {
        process.kill(grandPid, 'SIGKILL')
      }
      catch {
        // Already gone.
      }
    })

    await waitFor('the nanny to record its last exit', () => readNannyState(statePath)?.lastExit !== undefined ? true : undefined)
    await waitFor('the nanny process to exit', () => isAlive(nannyPid) ? undefined : true)
    expect(isAlive(grandPid)).toBe(true)
  })

  /** Not on Windows: a grandchild's inherited stderr does not reach this nanny's pipes there. */
  it.runIf(process.platform !== 'win32')('drains the pipes before it exits, so output still in flight reaches the log', async () => {
    // Have the helper announce it is ready before the parent exits. Otherwise slow interpreter
    // startup can consume the entire drain window before the intended 150 ms delay even starts.
    const dir = await tempDir()
    const logDir = path.join(dir, 'logs')
    const specPath = path.join(dir, 'keep.spec.json')
    const statePath = path.join(dir, 'keep.json')
    const logFile = nannyLogFile(logDir, 'keep')

    const tail = [
      'const line = "x".repeat(1023) + "\\n"',
      'process.once("disconnect", () => setTimeout(() => {',
      '  process.stderr.write(line.repeat(512))',
      '  process.stderr.write("THE-LAST-LINE\\n")',
      '}, 150))',
      'process.send("ready")',
    ].join('\n')
    const parent = [
      `const helper = require("node:child_process").spawn(process.execPath, ["-e", ${JSON.stringify(tail)}], { stdio: ["inherit", "inherit", "inherit", "ipc"] })`,
      'helper.once("message", () => process.exit(3))',
    ].join('\n')
    const nannyPid = await startNanny({
      ...baseSpec(dir),
      logs: { persist: true, maxBytes: 50_000_000, keep: 3 },
      args: ['-e', parent],
    }, specPath, statePath)

    await waitFor('the nanny process to exit', () => isAlive(nannyPid) ? undefined : true)
    const lines = linesOf(logFile).filter(line => line.stream === 'stderr')
    expect(lines.filter(line => line.text.startsWith('x')).length).toBe(512)
    expect(lines.at(-1)?.text).toBe('THE-LAST-LINE')
    expect(readNannyState(statePath)?.lastExit?.code).toBe(3)
  })

  it('validates before writing and keeps invalid secrets off disk', async () => {
    const dir = await tempDir()
    const file = nannySpecPath(dir, 'keep')
    const spec = baseSpec(dir)
    spec.logs.keep = 0
    expect(() => writeNannySpec(file, spec)).toThrow('invalid nanny spec')
    expect(fs.existsSync(file)).toBe(false)
  })

  it('runs a validated spec without loading ArkType or passing the digest to the child', async () => {
    const dir = await tempDir()
    const file = nannySpecPath(dir, 'keep')
    const state = nannyStatePath(dir, 'keep')
    const spec = baseSpec(dir)
    spec.args = ['-e', 'process.exitCode = process.env.HHOSTED_NANNY_SPEC_SHA256 === undefined ? 0 : 1']
    const handoff = writeNannySpec(file, spec)
    const guard = path.join(dir, 'guard.mjs')
    fs.writeFileSync(guard, [
      'import { registerHooks } from "node:module"',
      'registerHooks({ resolve(name, context, next) {',
      '  if (name === "arktype") throw new Error("nanny imported ArkType")',
      '  return next(name, context)',
      '} })',
    ].join('\n'))
    const { spawnSync } = await import('node:child_process')
    const result = spawnSync(process.execPath, [
      '--import',
      import.meta.resolve('tsx'),
      '--import',
      pathToFileURL(guard).href,
      CLI_ENTRY,
      '__nanny',
      '--id',
      spec.serverId,
      '--spec',
      file,
      '--state',
      state,
    ], { env: { ...process.env, ...handoff }, encoding: 'utf8', timeout: 20_000 })
    expect(result.status, result.stderr).toBe(0)
    expect(readNannyState(state)?.lastExit?.code).toBe(0)
  })

  it('rejects a spec swapped after validation and removes the replacement', async () => {
    const dir = await tempDir()
    const file = nannySpecPath(dir, 'keep')
    const spec = baseSpec(dir)
    const handoff = writeNannySpec(file, spec)
    fs.writeFileSync(file, JSON.stringify({ ...spec, args: ['-e', 'process.exit(0)'] }))
    const { spawnSync } = await import('node:child_process')
    const result = spawnSync(process.execPath, [
      '--import',
      import.meta.resolve('tsx'),
      CLI_ENTRY,
      '__nanny',
      '--id',
      spec.serverId,
      '--spec',
      file,
      '--state',
      nannyStatePath(dir, 'keep'),
    ], { env: { ...process.env, ...handoff }, encoding: 'utf8', timeout: 20_000 })
    expect(result.stderr).toContain('nanny spec changed')
    expect(result.status).toBe(1)
    expect(fs.existsSync(file)).toBe(false)
    expect(fs.existsSync(nannyStatePath(dir, 'keep'))).toBe(false)
  })

  it('consumes a spec it cannot parse, so no secret file is left behind', async () => {
    const dir = await tempDir()
    const specPath = nannySpecPath(dir, 'keep')
    fs.writeFileSync(specPath, '{"serverId":"keep","command":1}')

    expect(() => takeNannySpec(specPath)).toThrow()
    expect(fs.existsSync(specPath)).toBe(false)
  })

  it('sweeps every spec a nanny never read', async () => {
    const dir = await tempDir()
    writeNannySpec(nannySpecPath(dir, 'one'), { ...baseSpec(dir), serverId: 'one' })
    writeNannySpec(nannySpecPath(dir, 'two'), { ...baseSpec(dir), serverId: 'two' })
    fs.writeFileSync(nannyStatePath(dir, 'one'), '{}')

    expect(sweepNannySpecs(dir)).toBe(2)
    expect(fs.existsSync(nannyStatePath(dir, 'one'))).toBe(true)
  })

  it('runs the entry, writes its output as JSONL and records how it ended', async () => {
    const dir = await tempDir()
    const logDir = path.join(dir, 'logs')
    const specPath = path.join(dir, 'keep.spec.json')
    const statePath = path.join(dir, 'keep.json')
    const logFile = nannyLogFile(logDir, 'keep')

    const nannyPid = await startNanny({
      serverId: 'keep',
      command: process.execPath,
      args: ['-e', 'console.log("hello"); console.error("careful"); setInterval(() => {}, 1000)'],
      cwd: dir,
      env: {},
      logDir,
      logs: { persist: true, maxBytes: 1_000_000, keep: 3 },
      stop: { signal: 'SIGTERM', killGroup: false, graceMs: 2000, killPortHolders: false },
    }, specPath, statePath)

    await waitFor('the child\'s stdout to reach the log', () => linesOf(logFile).some(line => line.text === 'hello') ? true : undefined)
    await waitFor('the child\'s stderr to reach the log', () => linesOf(logFile).some(line => line.text === 'careful' && line.stream === 'stderr') ? true : undefined)
    await waitFor('the spawn spec to be consumed and swept', () => fs.existsSync(specPath) ? undefined : true)

    const state = await waitFor('the nanny state file to appear', () => readNannyState(statePath) ?? undefined)
    expect(state.serverId).toBe('keep')
    expect(state.nannyPid).toBe(nannyPid)
    expect(state.childPid).not.toBeNull()
    expect(state.logFile).toBe(logFile)
    expect(linesOf(logFile).some(line => line.text.includes('runs this entry'))).toBe(true)
  })

  // Windows has no signals: SIGTERM is a hard terminate there, so the nanny cannot record the stop.
  it.runIf(process.platform !== 'win32')('takes its child down on SIGTERM and records how it went', async () => {
    const dir = await tempDir()
    const logDir = path.join(dir, 'logs')
    const specPath = path.join(dir, 'keep.spec.json')
    const statePath = path.join(dir, 'keep.json')
    const logFile = nannyLogFile(logDir, 'keep')

    const nannyPid = await startNanny({
      ...baseSpec(dir),
      args: ['-e', 'setInterval(() => {}, 1000)'],
    }, specPath, statePath)

    const state = await waitFor('the nanny state file to appear', () => readNannyState(statePath) ?? undefined)
    const childPid = state.childPid
    if (childPid === null)
      throw new Error('the nanny recorded no child')

    process.kill(nannyPid, 'SIGTERM')

    const exit = await waitFor('the nanny to record an exit', () => readNannyState(statePath)?.lastExit ?? undefined)
    expect(exit.signal).toBe('SIGTERM')
    // runtimeMs can legitimately be 0 when the child dies within the same millisecond.
    expect(Number.isFinite(exit.runtimeMs)).toBe(true)
    expect(exit.runtimeMs).toBeGreaterThanOrEqual(0)

    // Waited for: the log line flushes after lastExit is written, so a single read races it.
    await waitFor('the nanny to log how it exited', () =>
      linesOf(logFile).some(line => line.text.includes('exited with signal SIGTERM')) ? true : undefined)
    await waitFor('the child process to exit', () => isAlive(childPid) ? undefined : true)
    await waitFor('the nanny process to exit', () => isAlive(nannyPid) ? undefined : true)
  })

  it.runIf(process.platform !== 'win32')('never leaves a child behind when the stop beats the spawn', async () => {
    const dir = await tempDir()
    const specPath = path.join(dir, 'keep.spec.json')
    const statePath = path.join(dir, 'keep.json')

    const nannyPid = await startNanny(baseSpec(dir), specPath, statePath)
    process.kill(nannyPid, 'SIGTERM')

    await waitFor('the nanny process to exit', () => isAlive(nannyPid) ? undefined : true)
    const state = readNannyState(statePath)
    if (state?.childPid != null) {
      expect(state.lastExit?.signal).toBe('SIGTERM')
      await waitFor('the adopted child to exit', () => isAlive(state.childPid!) ? undefined : true)
    }
  })

  it('reports an entry that cannot be started instead of hanging', async () => {
    const dir = await tempDir()
    const logDir = path.join(dir, 'logs')
    const specPath = path.join(dir, 'broken.spec.json')
    const statePath = path.join(dir, 'broken.json')

    await startNanny({
      serverId: 'broken',
      command: path.join(dir, 'does-not-exist'),
      args: [],
      cwd: dir,
      env: {},
      logDir,
      logs: { persist: true, maxBytes: 1_000_000, keep: 3 },
      stop: { signal: 'SIGTERM', killGroup: false, graceMs: 2000, killPortHolders: false },
    }, specPath, statePath)

    const exit = await waitFor('the nanny to record an exit', () => readNannyState(statePath)?.lastExit ?? undefined)
    expect(exit.code).toBeNull()
    expect(exit.signal).toBeNull()
  })

  it('refuses a spec that belongs to another entry', async () => {
    const dir = await tempDir()
    const specPath = path.join(dir, 'other.spec.json')
    writeNannySpec(specPath, {
      serverId: 'other',
      command: process.execPath,
      args: ['-e', 'setInterval(() => {}, 1000)'],
      cwd: dir,
      env: {},
      logDir: path.join(dir, 'logs'),
      logs: { persist: true, maxBytes: 1_000_000, keep: 3 },
      stop: { signal: 'SIGTERM', killGroup: false, graceMs: 2000, killPortHolders: false },
    })

    const { spawn } = await import('node:child_process')
    const child = spawn(process.execPath, [
      '--import',
      import.meta.resolve('tsx'),
      CLI_ENTRY,
      '__nanny',
      '--id',
      'keep',
      '--spec',
      specPath,
      '--state',
      path.join(dir, 'keep.json'),
    ], { stdio: 'ignore' })

    const code = await new Promise<number | null>(resolve => child.once('exit', value => resolve(value)))
    expect(code).not.toBe(0)
  })
})
