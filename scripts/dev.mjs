#!/usr/bin/env node
/**
 * Dev runner: the control plane (tsx watch) and the Vite dev server for one UI, so UI edits hot-reload
 * while the API keeps running.
 *
 *   pnpm dev                            # panel 6600 + stock UI 6601
 *   pnpm dev --ui noc-console           # panel 6600 + noc-console on 6601
 *   pnpm dev --port 6610 --ui-port 6611
 *   pnpm dev --home /tmp/hh-dev         # a state directory of your own
 *   HHOSTED_DEV_PANEL_PORT=6610 pnpm dev
 *
 * Ports are 66xx, not 3999 (an installed panel may hold it) and not 6000 (reserved by Windows on WSL2
 * hosts, so nothing can bind it). State is `.dev-state/` unless `--home` says otherwise; an exported
 * `HHOSTED_HOME` is ignored, so dev never runs on a real panel's config by accident.
 */
// @ts-check
import { spawn, spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(fileURLToPath(new URL('.', import.meta.url)))

const DEFAULT_PANEL_PORT = 6600
const DEFAULT_UI_PORT = 6601

/**
 * pnpm, preferring the one beside this node: `PATH` may hold neither (`env -i`, an editor task, a
 * systemd unit). Windows needs the `.cmd` shim, run with `shell: true`.
 */
const windows = process.platform === 'win32'
function resolvePnpm() {
  const name = windows ? 'pnpm.cmd' : 'pnpm'
  const besideNode = path.join(path.dirname(process.execPath), name)
  if (fs.existsSync(besideNode))
    return besideNode
  return name
}
const pnpm = resolvePnpm()

/** `PATH` for every child with this node's directory on it: pnpm's scripts call a bare `node`. */
const childPath = (() => {
  const nodeDir = path.dirname(process.execPath)
  const current = process.env.PATH ?? ''
  const parts = current.split(path.delimiter).filter(part => part.length > 0)
  return parts.includes(nodeDir) ? current : [nodeDir, ...parts].join(path.delimiter)
})()

/** `resolveDataRoot()`'s own default: the one directory dev must never touch on its own. */
const REAL_STATE = path.join(os.homedir(), '.home-hosted')
/** The dev login. Weak on purpose: the dev panel is loopback-only. */
const DEV_ACCOUNT = 'default'
const DEV_PASSWORD = 'dev'

function parseArgs(argv) {
  const options = { ui: 'stock', panelPort: undefined, uiPort: undefined, home: undefined, help: false, passthrough: [] }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    const [name, inline] = arg.includes('=') ? arg.split(/=(.*)/s, 2) : [arg, undefined]
    const value = () => inline ?? argv[++index]
    if (name === '--ui') {
      options.ui = value()
      continue
    }
    if (name === '--port') {
      options.panelPort = Number(value())
      continue
    }
    if (name === '--ui-port') {
      options.uiPort = Number(value())
      continue
    }
    // Consumed here, not passed through: this script owns where state lives.
    if (name === '--home') {
      options.home = value()
      continue
    }
    // Answered here: passed through, `up` would print its help only after building and binding.
    if (name === '--help' || name === '-h') {
      options.help = true
      continue
    }
    options.passthrough.push(arg)
  }
  options.uiPort ??= Number(process.env.HHOSTED_DEV_UI_PORT ?? DEFAULT_UI_PORT)
  options.panelPort ??= Number(process.env.HHOSTED_DEV_PANEL_PORT ?? DEFAULT_PANEL_PORT)
  return options
}

const options = parseArgs(process.argv.slice(2))

/** Print this script's own flags and stop, before anything is built or bound. */
if (options.help) {
  process.stdout.write(`pnpm dev — run the panel and a UI dev server together

  pnpm dev                            panel ${DEFAULT_PANEL_PORT} + ${options.ui} UI ${DEFAULT_UI_PORT}
  pnpm dev --ui <name>                another UI from uis/
  pnpm dev --port <n> --ui-port <n>   different ports
  pnpm dev --home <dir>               a state directory of your own (default .dev-state/)

Environment: HHOSTED_DEV_PANEL_PORT, HHOSTED_DEV_UI_PORT, HHOSTED_DEV_SKIP_BUILD.
Any other flag is passed through to \`home-hosted up\`.
`)
  process.exit(0)
}

const uiDir = path.join(root, 'uis', options.ui)
if (!fs.existsSync(path.join(uiDir, 'vite.config.ts'))) {
  const names = fs.readdirSync(path.join(root, 'uis'), { withFileTypes: true })
    .filter(entry => entry.isDirectory() && fs.existsSync(path.join(root, 'uis', entry.name, 'vite.config.ts')))
    .map(entry => entry.name)
  process.stderr.write(`unknown UI "${options.ui}" — pick one of: ${names.join(', ')}\n`)
  process.exit(1)
}
for (const [label, port] of [['panel', options.panelPort], ['ui', options.uiPort]]) {
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    process.stderr.write(`invalid ${label} port: ${port}\n`)
    process.exit(1)
  }
}

/** `--home` or `.dev-state/`. `HHOSTED_HOME` is not consulted: an inherited value may be the real panel's. */
const stateDir = options.home === undefined ? path.join(root, '.dev-state') : path.resolve(options.home)
/** Through any symlink, so a link to the real state is still caught; a missing target resolves as spelt. */
function canonical(target) {
  try {
    return fs.realpathSync(target)
  }
  catch {
    return path.resolve(target)
  }
}

if (canonical(stateDir) === canonical(REAL_STATE)) {
  process.stderr.write(`refusing to run dev against ${REAL_STATE} — that is the installed panel's state\n`)
  process.stderr.write('  pass a different directory: pnpm dev --home /tmp/hh-dev\n')
  process.exit(1)
}

/**
 * Seed the known dev account into a state that has no credential yet; an existing one is left alone.
 * Delegated to `account create`, the one writer of the record's shape.
 */
function seedDevPassword() {
  const secretsPath = path.join(stateDir, '.hh', '.control-secrets.json')
  try {
    const existing = JSON.parse(fs.readFileSync(secretsPath, 'utf8'))
    // `password` is the legacy key; a current file has `accounts` instead.
    if (existing !== null && typeof existing === 'object'
      && (existing.password != null || (Array.isArray(existing.accounts) && existing.accounts.length > 0))) {
      return false
    }
  }
  catch {
    // Absent or unreadable; the panel reports an unreadable file itself.
  }

  const result = spawnSync(pnpm, ['exec', 'tsx', 'src/cli.ts', '--home', stateDir, 'account', 'create', DEV_ACCOUNT, '--scope', 'read,lifecycle,config,proxy,admin'], {
    cwd: root,
    stdio: 'ignore',
    shell: windows,
    // `HHOSTED_SECRET` is the non-interactive way to give `account create` a known secret.
    env: { ...process.env, PATH: childPath, HHOSTED_HOME: stateDir, HHOSTED_SECRET: DEV_PASSWORD },
  })
  if (result.status !== 0) {
    // `status` is null when the process never started; give the reason, not "exited null".
    const why = result.error ? result.error.message : `exited ${result.status}`
    process.stderr.write(`could not seed the dev account: ${why}\n`)
    return false
  }
  return true
}

/**
 * Build the git-ignored i18n catalogs before Vite starts. Vite does not watch them, so a sheet edited
 * since the last build renders its keys as raw names until this runs.
 */
function buildLocales() {
  // `process.execPath`, not a bare `node`, which `PATH` may not have.
  const result = spawnSync(process.execPath, ['scripts/build-locales.mjs'], {
    cwd: root,
    stdio: 'ignore',
    shell: windows,
  })
  // Not fatal: a stale catalog is better than refusing to start.
  if (result.status !== 0) {
    const why = result.error ? ` (${result.error.message})` : ''
    process.stderr.write(`could not rebuild the i18n catalogs${why} — serving whatever is on disk\n`)
  }
}

/**
 * Build `uis/stock/dist`, which the panel's own port serves (Vite serves the other one from source),
 * when it is missing or older than the newest source file.
 */
function buildStockUi() {
  const dist = path.join(root, 'uis', 'stock', 'dist', 'index.html')
  const sources = [
    path.join(root, 'uis', 'stock', 'src'),
    path.join(root, 'src', 'shared'),
    path.join(root, 'uis', 'stock', 'i18n', 'generated'),
  ]

  /** The newest mtime under these directories — what `dist/` has to be younger than. */
  function newest(directories) {
    let latest = 0
    const walk = (current) => {
      let entries
      try {
        entries = fs.readdirSync(current, { withFileTypes: true })
      }
      catch {
        return
      }
      for (const entry of entries) {
        const full = path.join(current, entry.name)
        if (entry.isDirectory()) {
          walk(full)
          continue
        }
        try {
          latest = Math.max(latest, fs.statSync(full).mtimeMs)
        }
        catch {
          // A file that vanished mid-walk cannot be the newest one.
        }
      }
    }
    for (const directory of directories)
      walk(directory)
    return latest
  }

  let built = 0
  try {
    built = fs.statSync(dist).mtimeMs
  }
  catch {
    // Missing: build.
  }
  if (built !== 0 && built > newest(sources))
    return

  process.stdout.write(`building the stock UI the panel serves${built === 0 ? '' : ' (dist is older than the source)'}…\n`)
  const result = spawnSync(pnpm, ['run', 'build:ui'], {
    cwd: root,
    stdio: 'ignore',
    shell: windows,
    // Not spawned through `run()`, so it carries the PATH itself.
    env: { ...process.env, PATH: childPath },
  })
  // Not fatal: a stale panel build is a degraded demo, and refusing to start over it is worse.
  if (result.status !== 0)
    process.stderr.write(`the stock UI build failed${result.error ? ` (${result.error.message})` : ` (exited ${result.status})`} — the panel at / serves whatever dist/ holds\n`)
}

/**
 * `HHOSTED_DEV_SKIP_BUILD=1` skips both pre-builds, for a caller that already built them (CI, the test
 * that drives this script): they write into the repo while a parallel test run reads those files.
 */
const skipBuild = process.env.HHOSTED_DEV_SKIP_BUILD === '1'
if (!skipBuild) {
  buildLocales()
  buildStockUi()
}

const seeded = seedDevPassword()

/** The panel gets `--port` unless the caller already named one in the passthrough. */
const named = options.passthrough.some(arg => arg === '--port' || arg === '-p' || arg.startsWith('--port='))
const panelArgs = [
  'exec',
  'tsx',
  'watch',
  'src/cli.ts',
  'up',
  '--foreground',
  ...(named ? options.passthrough : ['--port', String(options.panelPort), ...options.passthrough]),
  // Also in the environment; repeated here so `ps` shows where the panel writes.
  '--home',
  stateDir,
]

const children = []

function run(label, command, args, env) {
  const child = spawn(command, args, {
    cwd: root,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: childPath, ...env },
    // Windows-only, for the `.cmd` shim; a POSIX shell would mangle a path containing a space.
    shell: windows,
  })
  child.stdout.on('data', chunk => process.stdout.write(`[${label}] ${chunk}`))
  child.stderr.on('data', chunk => process.stderr.write(`[${label}] ${chunk}`))
  // A command that cannot be spawned fires `error`, not `exit`; unhandled, it is a raw stack trace.
  child.on('error', (error) => {
    process.stderr.write(`[${label}] could not start \`${command}\`: ${error.message}\n`)
    if (error.code === 'ENOENT' && command === pnpm)
      process.stderr.write(`[${label}] pnpm was not found. Run \`pnpm install\` in ${root} first, or put pnpm on PATH.\n`)
    stopAll(1)
  })
  child.on('exit', (code) => {
    console.log(`[${label}] exited with code ${code}`)
    stopAll(code ?? 0)
  })
  children.push(child)
  return child
}

let stopping = false
function stopAll(code) {
  if (stopping)
    return
  stopping = true
  for (const child of children) {
    try {
      child.kill('SIGTERM')
    }
    catch {
      // already gone
    }
  }
  setTimeout(() => process.exit(code), 500)
}

process.on('SIGINT', () => stopAll(0))
process.on('SIGTERM', () => stopAll(0))

// `HHOSTED_PROJECT` is pinned so a relative entry path resolves against this checkout.
const devEnv = {
  HHOSTED_HOME: stateDir,
  HHOSTED_PROJECT: root,
  HHOSTED_DEV_UI_PORT: String(options.uiPort),
  HHOSTED_DEV_PANEL: `http://127.0.0.1:${options.panelPort}`,
}

process.stdout.write(`panel    http://127.0.0.1:${options.panelPort}\n`)
process.stdout.write(`${options.ui.padEnd(8)} http://127.0.0.1:${options.uiPort}\n`)
process.stdout.write(`state    ${stateDir}\n`)
if (seeded)
  process.stdout.write(`account  ${DEV_ACCOUNT} / ${DEV_PASSWORD} (seeded for this dev state) — sign in at the URL below\n`)
else
  process.stdout.write(`account  ${DEV_ACCOUNT} / ${DEV_PASSWORD} unless changed in the UI\n`)
if (options.home === undefined && process.env.HHOSTED_HOME !== undefined)
  process.stdout.write(`         (HHOSTED_HOME=${process.env.HHOSTED_HOME} is set and ignored — pass --home to use it)\n`)

// A custom UI installed in this state silently shadows `uis/stock/dist` on the panel's port.
const installedUi = path.join(stateDir, '.hh', '.ui', 'index.html')
if (fs.existsSync(installedUi)) {
  process.stdout.write(
    `ui       a custom UI is installed in this state and shadows uis/${options.ui}/dist\n`
    + `         the panel at / serves .hh/.ui — \`home-hosted --home '${stateDir}' ui-revert\` to see the stock build\n`,
  )
}

run('control', pnpm, panelArgs, devEnv)
run(`${options.ui} ui`, pnpm, ['exec', 'vite', '--config', path.relative(root, path.join(uiDir, 'vite.config.ts'))], devEnv)
