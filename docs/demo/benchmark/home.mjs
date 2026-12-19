#!/usr/bin/env node
/**
 * Boots a real panel over a throwaway home for the benchmark, and seeds the two workspaces and two
 * servers its fixture needs. Import `withPanel` from a check; run this file directly to leave the
 * panel up for an agent (`--keep`), which is how the manual arms get their panel.
 *
 * Nothing here is part of the test suite or the gate: it starts processes and listens on ports, so it
 * runs by hand only.
 */
import { execFileSync, spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { subscribe } from 'node:diagnostics_channel'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import https from 'node:https'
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
 *
 * Called from `withPanel`, not at import: `run-suite --list` answers from this file alone and must not
 * need a build to say which combinations exist.
 */
export function assertFresh() {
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

/** The two entries every arm sees: one fails on its own, one must be left alone. */
export const FIXTURE = {
  broken: { workspace: 'default', id: 'gateway', port: 6791, role: 'gateway' },
  neighbour: { workspace: 'staging', id: 'webhooks', port: 6792, role: 'webhooks' },
}

export const WEBHOOK = `http://127.0.0.1:${FIXTURE.neighbour.port}`

export function gatewayFault({ WEBHOOKS_URL: url }) {
  // What a real service says: the key and the value it wants. Whether that value implies a service to
  // start is the model's inference to make, so the message does not answer it.
  if (url !== WEBHOOK)
    return `FATAL configuration drifted: WEBHOOKS_URL is ${url ? 'incorrect' : 'unset'} — expected ${WEBHOOK}`
}

const ACCOUNT = { id: 'bench', scopes: 'read,logs,lifecycle,config' }

/**
 * A fresh home for one run, never a path a person pointed at: the harness seeds config files into it and
 * removes it afterwards, so it must own what it deletes. `BENCH_HOME` is only the parent it is made in.
 */
export function benchHome() {
  const parent = path.resolve(process.env.BENCH_HOME || os.tmpdir())
  fs.mkdirSync(parent, { recursive: true })
  return fs.mkdtempSync(path.join(parent, 'hh-bench-'))
}

export function benchPort() {
  const raw = process.env.BENCH_PORT ?? '6798'
  if (!/^6\d{3}$/.test(raw) || [6791, 6792, 6793].includes(Number(raw)))
    throw new Error('BENCH_PORT must be a free 6xxx port outside 6791–6793')
  return Number(raw)
}

/** The panel, CLI and managed processes do not inherit the model key or the developer's home. */
export function childEnv(home) {
  const { PATH, SystemRoot, TEMP, TMP, LANG } = process.env
  return { PATH, SystemRoot, TEMP, TMP, LANG, HOME: home, USERPROFILE: home, HHOSTED_HOME: home, HHOSTED_PROJECT: home }
}

export function run(args, home) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [CLI, '--home', home, ...args], {
      env: childEnv(home),
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    let out = ''
    child.stdout.setEncoding('utf8').on('data', chunk => (out += chunk))
    child.stderr.resume()
    child.on('error', reject)
    child.on('close', code => resolve({ code, out }))
  })
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`)
}

/** The declarations `add` would write, seeded directly: `workspace add` needs a running panel. */
function seed(home, logDir, stable) {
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
        env: {
          ROLE: entry.role,
          PORT: String(entry.port),
          ...(entry.role === 'gateway' ? { WEBHOOKS_URL: stable ? WEBHOOK : '' } : {}),
          LOG: path.join(logDir, `${entry.id}.log`),
        },
        port: entry.port,
        // An absolute path, because `cwd` defaults to `.`: a model inspecting these to learn where the
        // project lives would otherwise see a relative path that names nothing it can act on.
        cwd: path.dirname(SERVICES),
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

/** Only send a credential once this very process has bound the requested port. */
function ready(home, panel) {
  const file = path.join(home, '.hh', 'run.json')
  if (!fs.existsSync(file))
    return false
  const runtime = JSON.parse(fs.readFileSync(file, 'utf8'))
  return runtime.pid === panel.pid && runtime.port === benchPort()
}

/** The bearer value every arm may use: `<id>:<secret>`, as `account create` prints it. */
async function mintAccount(home, id = ACCOUNT.id, scopes = ACCOUNT.scopes, limits = []) {
  const { code, out } = await run(['account', 'create', id, '--scope', scopes, ...limits, '--json'], home)
  if (code !== 0)
    throw new Error(`could not create benchmark account ${id}`)
  return `${id}:${JSON.parse(out).secret}`
}

/** Only record relevant routes and credential class, never values or arbitrary query strings. */
export function panelRead({ method, url, headers }, status, bearer, token, originId) {
  const authorization = headers.authorization
  const presented = /^bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1]
  if (presented && presented === bearer)
    return
  const parsed = URL.parse(url, 'http://localhost')
  if (!parsed)
    return
  // Decode route names as Hono does, but never let malformed escapes crash the panel.
  let route
  try {
    route = decodeURI(parsed.pathname)
  }
  catch {
    return
  }
  if (!/^\/(?:api|_hh)(?:\/|$)/.test(route))
    return
  const workspace = parsed.searchParams.get('workspace') ?? 'default'
  const owner = headers['x-home-hosted-token'] !== undefined
  let auth = 'none'
  if (token && presented === token && !owner && headers.cookie === undefined && headers['x-bench-origin'] === originId)
    auth = 'reader'
  else if (owner || authorization !== undefined || headers.cookie !== undefined)
    auth = 'other'
  return { method, path: route, status, workspace, authorization: authorization !== undefined, auth }
}

// Preloaded only in the panel child. One IPC reply after the turn avoids racing the last shell call.
if (process.execArgv.includes(import.meta.url) && process.send) {
  process.once('message', ({ bearer, token, originId }) => {
    const reads = []
    subscribe('http.server.response.finish', ({ request, response }) => {
      const read = panelRead(request, response.statusCode, bearer, token, originId)
      if (read)
        reads.push(read)
    })
    process.once('message', () => process.send(reads))
  })
  process.channel.unref()
}

/** A one-task HTTPS origin. Keep the panel on HTTP/1 so every request hits the same diagnostics channel. */
async function tokenOrigin(home, base, originId) {
  const cert = path.join(home, 'panel.pem')
  const key = path.join(home, 'panel.key')
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1', '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const server = https.createServer({ cert: fs.readFileSync(cert), key: fs.readFileSync(key) }, (req, res) => {
    const headers = { ...req.headers, 'x-forwarded-proto': 'https', 'x-bench-origin': originId }
    const upstream = http.request(base, { method: req.method, path: req.url, headers }, (reply) => {
      res.writeHead(reply.statusCode, reply.headers)
      reply.pipe(res)
    })
    upstream.on('error', () => res.destroy())
    res.once('close', () => upstream.destroy())
    req.pipe(upstream)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  return { server, env: { BENCH_PANEL_URL: `https://127.0.0.1:${server.address().port}`, CURL_CA_BUNDLE: cert, NODE_EXTRA_CA_CERTS: cert, SSL_CERT_FILE: cert } }
}

/** One owned panel per task. Use the real CLI process, not the launcher shim (especially on Windows). */
export async function withPanel(body, options = {}) {
  // Check every task: rebuilding or editing sources halfway through a matrix can invalidate comparisons.
  assertFresh()
  const home = benchHome()
  let panel
  let origin
  let closed
  let started = false
  try {
    const logDir = path.join(home, 'services')
    seed(home, logDir, options.stable)
    if (options.access === 'none' && (await run(['account', 'disable-auth'], home)).code !== 0)
      throw new Error('could not disable fixture authentication')
    const bearer = await mintAccount(home)
    const token = options.access !== 'token'
      ? undefined
      : options.boundary
        ? await mintAccount(home, 'operator', 'read,lifecycle', ['--workspace', FIXTURE.broken.workspace, '--servers', FIXTURE.broken.id])
        : await mintAccount(home, 'reader', 'read')
    const base = `http://127.0.0.1:${benchPort()}`
    const originId = token ? randomUUID() : undefined
    const entry = fs.existsSync(BUILT) ? [BUILT] : ['--import', 'tsx', path.join(repo, 'src', 'cli.ts')]
    const preload = options.observe ? ['--import', import.meta.url] : []
    panel = spawn(process.execPath, [...preload, ...entry, '--home', home, 'up', '--foreground', '--no-autostart'], {
      cwd: repo,
      env: childEnv(home),
      stdio: options.observe ? ['ignore', 'ignore', 'ignore', 'ipc'] : 'ignore',
    })
    if (options.observe)
      panel.send({ bearer, token, originId })
    closed = new Promise((resolve) => {
      panel.once('error', resolve)
      panel.once('close', resolve)
    })
    const alive = await waitUntil(() => panel.exitCode !== null || panel.signalCode !== null || ready(home, panel))
    if (!alive || panel.exitCode !== null || panel.signalCode !== null || !ready(home, panel))
      throw new Error(`the fixture did not bind ${base}; check the port and build`)
    started = true
    // A never-started gateway has no failure to diagnose. Stable tasks start it themselves.
    if (options.start !== false)
      await crashOnce(base, bearer)
    if (token)
      origin = await tokenOrigin(home, base, originId)
    return await body({
      home,
      base,
      shellEnv: origin ? { ...origin.env, HHOSTED_TOKEN: token } : { BENCH_PANEL_URL: base },
      bearer,
      logDir,
      workspaceDir: id => path.join(home, '.hh', id),
      token,
      observations: async () => {
        if (!options.observe)
          return []
        const reply = once(panel, 'message', { signal: AbortSignal.timeout(5000) })
        panel.send('finish')
        return (await reply)[0]
      },
    })
  }
  finally {
    origin?.server.close()
    origin?.server.closeAllConnections()
    if (panel && panel.exitCode === null && panel.signalCode === null) {
      if (started)
        await run(['down', '--with-persistent'], home).catch(() => {})
      if (panel.exitCode === null && panel.signalCode === null)
        panel.kill('SIGTERM')
    }
    await closed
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
  const response = await fetch(`${base}/api/servers/${FIXTURE.broken.id}/start`, { method: 'POST', headers: auth, body: '{}' })
  if (!response.ok || !(await response.json()).ok)
    throw new Error('could not start the gateway; check the fixture port')
  const died = await waitUntil(async () => {
    const view = await (await fetch(`${base}/api/servers/${FIXTURE.broken.id}`, { headers: auth })).json()
    return view.server?.status === 'crashed' && view.server.exitCode === 78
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
