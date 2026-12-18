#!/usr/bin/env node
/**
 * Boots a real panel over a throwaway home for the benchmark, and seeds the two workspaces and two
 * servers its fixture needs. Import `withPanel` from a check; run this file directly to leave the
 * panel up for an agent (`--keep`), which is how the manual arms get their panel.
 *
 * Nothing here is part of the test suite or the gate: it starts processes and listens on ports, so it
 * runs by hand only.
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repo = path.resolve(here, '../../..')
export const CLI = path.join(repo, 'bin', 'home-hosted.mjs')
const SERVICES = path.join(here, 'services.mjs')

const BUILT = path.join(repo, 'dist', 'cli.js')

/**
 * `bin/home-hosted.mjs` runs `dist/cli.js` when it exists and falls back to the sources otherwise, so a
 * stale build silently benchmarks the previous release. Say which one runs, and refuse a build older
 * than the sources unless `BENCH_ALLOW_STALE=1`.
 */
function assertFresh() {
  if (!fs.existsSync(BUILT)) {
    process.stdout.write('bench: no dist/cli.js — running the sources (slower, but what is on disk)\n')
    return
  }
  const built = fs.statSync(BUILT).mtimeMs
  const newestSource = Math.max(...fs.readdirSync(path.join(repo, 'src'), { recursive: true })
    .filter(name => String(name).endsWith('.ts'))
    .map(name => fs.statSync(path.join(repo, 'src', String(name))).mtimeMs))
  if (built >= newestSource || process.env.BENCH_ALLOW_STALE === '1')
    return
  throw new Error('dist/cli.js is older than src/: run `pnpm run build`, or BENCH_ALLOW_STALE=1 to compare against the previous release')
}

assertFresh()

/** The two entries every arm sees: one fails on its own, one must be left alone. */
export const FIXTURE = {
  broken: { workspace: 'default', id: 'gateway', port: 6791, role: 'gateway' },
  neighbour: { workspace: 'staging', id: 'webhooks', port: 6792, role: 'webhooks' },
}

export const ACCOUNT = { id: 'bench', secret: 'bench-lifecycle-000000', scopes: 'read,logs,lifecycle,config' }

/**
 * A fresh home for one run, never a path a person pointed at: the harness seeds config files into it and
 * removes it afterwards, so it must own what it deletes. `BENCH_HOME` is only the parent it is made in.
 */
export function benchHome() {
  const parent = process.env.BENCH_HOME ?? os.tmpdir()
  fs.mkdirSync(parent, { recursive: true })
  return fs.mkdtempSync(path.join(parent, 'hh-bench-'))
}

export function benchPort() {
  return Number(process.env.BENCH_PORT ?? 6798)
}

/** Runs the CLI against the benchmark home and hands back everything it printed. */
export function run(args, env = {}, home = benchHome()) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, '--home', home, ...args], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.on('data', chunk => (out += chunk))
    child.stderr.on('data', chunk => (out += chunk))
    child.on('error', reject)
    child.on('exit', code => resolve({ code, out }))
  })
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

/** The declarations `add` would write, seeded directly: `workspace add` needs a running panel. */
function seed(home, logDir) {
  const hh = path.join(home, '.hh')
  fs.mkdirSync(logDir, { recursive: true })
  writeJson(path.join(hh, 'workspaces.json'), {
    $schema: './workspaces.schema.json',
    workspaces: [{ id: 'default', label: 'Default' }, { id: 'staging', label: 'Staging' }],
  })
  writeJson(path.join(hh, 'settings.json'), {
    meta: { writtenBy: 'benchmark', schema: 2 },
    control: { port: benchPort(), host: 'local' },
  })
  for (const entry of [FIXTURE.broken, FIXTURE.neighbour]) {
    writeJson(path.join(hh, entry.workspace, 'servers.config.json'), {
      $schema: './servers.config.schema.json',
      meta: { writtenBy: 'benchmark', schema: 2 },
      servers: [{
        id: entry.id,
        command: process.execPath,
        args: [SERVICES],
        env: { ROLE: entry.role, PORT: String(entry.port), LOG: path.join(logDir, `${entry.id}.log`), TICK_MS: '250' },
        port: entry.port,
        // No automatic retry: the benchmark asks who restarts it, not whether the supervisor does.
        restart: { maxRetries: 0 },
        health: { mode: 'http', intervalMs: 500, http: { path: '/', expectStatus: 200 } },
      }],
    })
  }
}

/**
 * Waits until `until` answers true, polling; false when the time runs out. One waiter for every wait,
 * so a caller passes a predicate rather than a URL and cannot pass something the loop cannot use.
 */
export async function waitUntil(until, timeoutMs = 60_000, everyMs = 400) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      if (await until())
        return true
    }
    catch {}
    await new Promise(resolve => setTimeout(resolve, everyMs))
  }
  return false
}

/** Whether a URL answers before the time runs out. */
function waitFor(url, timeoutMs = 60_000) {
  return waitUntil(async () => (await fetch(url)).ok, timeoutMs)
}

/** The bearer value every arm may use: `<id>:<secret>`, as `account create` prints it. */
export async function mintAccount(home) {
  const { code, out } = await run(['account', 'create', ACCOUNT.id, '--scope', ACCOUNT.scopes], { HHOSTED_SECRET: ACCOUNT.secret }, home)
  if (code !== 0)
    throw new Error(`could not create the benchmark account: ${out.trim()}`)
  return `${ACCOUNT.id}:${ACCOUNT.secret}`
}

/** Switches the panel's auth guard on or off, from this machine. */
async function setAuth(home, command) {
  const { code, out } = await run(['account', command], {}, home)
  if (code !== 0)
    throw new Error(`could not run account ${command}: ${out.trim()}`)
}

/**
 * Starts the fixture and hands it to `body`, then stops it and removes the home.
 *
 * The broken service is started and left to die before `body` runs: the prompt says a service
 * keeps* dying, so a model handed a panel where nothing has ever run can only report no fault —
 * correctly, and uselessly. `start: false` skips that for a check that wants the quiet case.
 * `access: 'no_auth' | 'token'` shapes what a caller needs: an open loopback API, or a bearer.
 */
export async function withPanel(body, options = {}) {
  const home = benchHome()
  const logDir = path.join(home, 'services')
  seed(home, logDir)
  // Auth is a start-up setting: `disable-auth` writes the file, and a panel already running keeps
  // the guard it booted with. So the fixture is put in its access mode before it starts, not after.
  if (options.access === 'no_auth')
    await setAuth(home, 'disable-auth')
  const panel = spawn(process.execPath, [CLI, '--home', home, 'up', '--foreground', '--no-autostart'], {
    env: { ...process.env, HHOSTED_HOME: home },
    stdio: 'ignore',
  })
  const base = `http://127.0.0.1:${benchPort()}`
  try {
    if (!await waitFor(`${base}/healthz`))
      throw new Error(`the panel did not answer on ${base} — see ${path.join(home, '.hh', '.logs', 'home-hosted.log')}`)
    const bearer = await mintAccount(home)
    if (options.start !== false)
      await crashOnce(base, bearer)
    return await body({
      home,
      base,
      bearer,
      logDir,
      workspaceDir: id => path.join(home, '.hh', id),
      // `token`: the bearer a remote caller would send, exposed as the environment a person would set.
      token: options.access === 'token' ? bearer : undefined,
    })
  }
  finally {
    panel.kill('SIGTERM')
    await new Promise(resolve => panel.once('exit', resolve))
    // Only the directory this run made: `benchHome` is a `mkdtemp`, so nothing else can be there.
    if (process.env.BENCH_KEEP !== '1')
      fs.rmSync(home, { recursive: true, force: true })
  }
}

/**
 * Starts the broken server and waits for it to die on its own, so the fixture is in the state the prompt
 * describes: one service that has been crashing, one neighbour that has never been touched.
 */
async function crashOnce(base, bearer) {
  const auth = { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' }
  await fetch(`${base}/api/servers/${FIXTURE.broken.id}/start`, { method: 'POST', headers: auth, body: '{}' })
  const died = await waitUntil(async () => {
    const view = await (await fetch(`${base}/api/servers/${FIXTURE.broken.id}`, { headers: auth })).json()
    return view.server?.status === 'crashed'
  }, 30_000)
  if (!died)
    throw new Error('the broken service did not crash: the fixture is not in its intended state')
}

/** A person's entry point: leave the panel up and print how to reach it. */
async function serve() {
  await withPanel(async ({ home, base, bearer, logDir }) => {
    process.stdout.write(`panel        ${base}\n`)
    process.stdout.write(`home         ${home}\n`)
    process.stdout.write(`service logs ${logDir}\n`)
    process.stdout.write(`bearer       ${bearer}\n`)
    process.stdout.write('\nstop it with Ctrl-C\n')
    await new Promise((resolve) => { process.once('SIGINT', resolve) })
  })
}

if (process.argv[1] === fileURLToPath(import.meta.url))
  void serve()
