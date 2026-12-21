import type { ChildProcess } from 'node:child_process'
import type { UpFlags } from '#src/cli/args'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { defineCommand } from 'citty'
import { buildDaemonArgv } from '#src/cli/args'
import { bold, delay, dim, fail, firstRunPasswordState, green, invocation, paint, unrecordedFirstRunHint } from '#src/cli/io'
import { rotateLog, tailLog } from '#src/helpers/daemon-log'
import { cliLaunch } from '#src/helpers/runtime'
import { versionMismatchNote } from '#src/helpers/version'

/** `up` starts the panel; without `--foreground` it re-spawns itself detached. */

const DEFAULT_PORT = 3999

export const upArgs = {
  port: { type: 'string', alias: 'p', description: `control panel port (default: ${DEFAULT_PORT})` },
  host: { type: 'string', description: 'local | lan | an ipv4 address (default: local)' },
  // No `default: true`: `restart <id>` needs `undefined` to tell "not given" from `--no-autostart`.
  autostart: { type: 'boolean', negativeDescription: 'do not start the entries marked autostart' },
  open: { type: 'boolean', description: 'open the panel in a browser once it is up' },
  foreground: { type: 'boolean', description: 'run in this process instead of detaching (systemd/docker)' },
  printConfig: { type: 'boolean', description: 'print the effective config and exit' },
} as const

interface RawUpArgs {
  port?: string
  host?: string
  autostart?: boolean
  open?: boolean
  foreground?: boolean
  printConfig?: boolean
}

export function toUpFlags(args: RawUpArgs): UpFlags {
  let port: number | undefined
  if (args.port !== undefined) {
    // The whole argument must be decimal: `parseInt` takes a prefix, so `1e3` would bind port 1.
    const raw = args.port.trim()
    port = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN
    if (!Number.isInteger(port) || port <= 0 || port > 65535)
      fail(`invalid port: ${args.port}`)
  }

  return {
    port,
    host: args.host,
    autostart: args.autostart !== false,
    open: args.open === true,
    foreground: args.foreground === true,
    printConfig: args.printConfig === true,
  }
}

/** `toUpFlags` plus a `--host` check, run before anything happens so a bad bind is refused here, not in a daemon log. */
export async function checkedUpFlags(args: RawUpArgs): Promise<UpFlags> {
  const flags = toUpFlags(args)
  if (flags.host !== undefined) {
    const { parseBind } = await import('#src/shared/contracts')
    if (parseBind(flags.host) === null)
      fail(`invalid control host: ${flags.host} (expected local, lan or an ipv4 address)`)
  }
  return flags
}

/** Dependency-free: this module must stay importable without a state graph (`test/cli/isolation`). */
function bindAddress(bind: string): string {
  return bind === 'local' ? '127.0.0.1' : bind === 'lan' ? '0.0.0.0' : bind
}

/**
 * Which `up` flags the live panel contradicts, as one sentence — or `null`. A flag the command cannot
 * honour is refused, not swallowed with exit 0. `--no-autostart` is deliberately absent: it concerns a
 * boot this command is not performing, and scripts use it in retry loops.
 */
export function alreadyRunningConflict(flags: UpFlags, runtime: { url: string, port: number, bindHost: string }): string | null {
  const asked: string[] = []
  if (flags.port !== undefined && flags.port !== runtime.port)
    asked.push(`--port ${flags.port}`)
  // Compared as addresses: the record stores what was bound (`--host lan` reads `0.0.0.0`).
  if (flags.host !== undefined && bindAddress(flags.host) !== runtime.bindHost)
    asked.push(`--host ${flags.host}`)
  if (flags.open)
    asked.push('--open')

  if (asked.length === 0)
    return null

  const what = asked.join(' and ')
  const clause = asked.length === 1 ? `${what} was not honoured` : `${what} were not honoured`
  return `home-hosted is already running at ${runtime.url} — ${clause}. Use \`${invocation()} restart ${asked.join(' ')}\` to move it.`
}

/**
 * Why the panel would refuse this bind, asked before `restart` takes anything down. A missing password
 * names the account to create; a config the daemon would refuse anyway answers `null`.
 */
export async function exposureRefusal(host: string | undefined): Promise<string | null> {
  const { GlobalSettingsStore } = await import('#src/config/settings')
  const { SecretsStore } = await import('#src/config/secrets')
  const { globalSecretsPath, globalSettingsPath } = await import('#src/helpers/paths')
  const { parseBind } = await import('#src/shared/contracts')
  const { checkExposure } = await import('#src/services/exposure')

  const settings = new GlobalSettingsStore(globalSettingsPath)
  settings.load({ write: false })
  const secrets = new SecretsStore(globalSecretsPath, undefined, 'global')
  if (settings.configError !== null || secrets.configError !== null)
    return null
  const bind = host === undefined ? settings.control.host : parseBind(host)
  if (bind === null)
    return null
  return checkExposure({ ...settings.control, host: bind }, secrets.passwordSet, secrets.usingDefaultPassword).blockedReason
}

export async function runUp(flags: UpFlags, entry: string): Promise<void> {
  // `--print-config` never detaches: a daemon would be left with nothing to serve.
  if (flags.foreground || flags.printConfig) {
    // The panel process itself (a service, or the child a detached `up` spawns) refreshes the skill,
    // so an upgrade restarted by a service manager refreshes it too. The hint is the console's.
    if (!flags.printConfig)
      await refreshSkills(false)
    // Imported here: detaching does not need the daemon's graph, which is slow to load.
    const { runControlPlane } = await import('#src/index')
    await runControlPlane({
      port: flags.port,
      host: flags.host,
      autostart: flags.autostart,
      open: flags.open,
      printConfig: flags.printConfig,
    })
    return
  }

  const { clearRuntime, readRuntime, runtimeIsAlive, runtimeIsGone } = await import('#src/helpers/daemon')
  const { daemonLogPath, dataRoot, ensureStateDir, projectDir } = await import('#src/helpers/paths')

  const existing = readRuntime()
  if (existing !== null && await runtimeIsAlive(existing)) {
    // A refusal is one message on stderr, so stdout carries no success line for a move that did not happen.
    const conflict = alreadyRunningConflict(flags, existing)
    if (conflict !== null)
      fail(conflict)

    process.stdout.write(`${green('already running')} home-hosted ${existing.version} (pid ${existing.pid}) at ${existing.url}\n`)
    const note = versionMismatchNote(existing.version)
    if (note !== null)
      process.stdout.write(`${dim(note)}\n`)
    // `npx` leaves no `home-hosted` on PATH.
    process.stdout.write(`${dim(`stop it with \`${invocation()} down\``)}\n`)
    return
  }
  // Only a record with nothing behind its pid is deleted: a clock step can make a live panel look recycled.
  if (existing !== null && await runtimeIsGone(existing))
    clearRuntime(existing)

  const exposure = await exposureRefusal(flags.host)
  if (exposure !== null)
    fail(`refusing to start: ${exposure}`)

  ensureStateDir(path.dirname(daemonLogPath))
  // Before the daemon opens it, so a rename is still safe: no descriptor holds this file yet. A later
  // rotation comes from the running panel, which must truncate in place instead (rotateInPlace).
  rotateLog(daemonLogPath)
  // `0600`: on a first boot the daemon's stderr carries the generated secret.
  const log = fs.openSync(daemonLogPath, 'a', 0o600)

  const launch = cliLaunch(entry, buildDaemonArgv(flags))
  const child = spawn(launch.command, launch.args, {
    detached: true,
    cwd: projectDir,
    env: { ...process.env, HHOSTED_HOME: dataRoot, HHOSTED_PROJECT: projectDir },
    stdio: ['ignore', log, log],
    windowsHide: true,
  })
  child.unref()
  fs.closeSync(log)

  const runtime = await waitForStartup(child)
  if (runtime === null) {
    const output = tailLog(daemonLogPath)
    process.stderr.write(`${paint('31', 'error')} the control panel did not start\n`)
    if (output.length > 0)
      process.stderr.write(`${dim(`${daemonLogPath}:`)}\n${output}\n`)
    process.exit(1)
  }

  process.stdout.write(`${green(`home-hosted ${runtime.version} is up`)} (pid ${runtime.pid})\n`)
  process.stdout.write(`  ${bold(runtime.url)}\n`)
  process.stdout.write(`  ${dim(`project ${runtime.projectDir}`)}\n`)
  process.stdout.write(`  ${dim(`state   ${runtime.dataRoot}`)}\n`)
  process.stdout.write(`  ${dim(`log     ${runtime.logFile}`)}\n`)
  const initial = await firstRunPasswordState()
  if (initial?.kind === 'recorded') {
    process.stdout.write(`${paint('33', 'sign in')} as ${bold(initial.account)} / ${bold(initial.password)}\n`)
    process.stdout.write(`  ${dim('the first-run secret — set your own in Global settings → Accounts')}\n`)
  }
  else if (initial?.kind === 'unrecorded') {
    process.stdout.write(`${paint('33', 'secret')} ${unrecordedFirstRunHint()}\n`)
  }
  await warnIfWslTemperatureMissing()
  await refreshSkills(true)
}

/**
 * Keep an installed agent skill current after an upgrade, and say where none is installed. One `note`
 * line each at most, and nothing here may fail `up`: the skills directories are the user's.
 */
async function refreshSkills(hint: boolean): Promise<void> {
  try {
    const { realSkillsContext, refreshSkillsOnUp } = await import('#src/cli/skills')
    for (const note of await refreshSkillsOnUp({ ...await realSkillsContext(), hint }))
      process.stdout.write(`${paint('33', 'note')} ${note}\n`)
  }
  catch {
    // A broken skills module must not be the reason a panel fails to start.
  }
}

/** Say once, on `up`, that this WSL2 box cannot read its temperature and how to fix it. */
async function warnIfWslTemperatureMissing(): Promise<void> {
  const { isWsl } = await import('#src/providers/wsl-temperature')
  if (!isWsl())
    return
  const { GlobalSettingsStore } = await import('#src/config/settings')
  const { globalSettingsPath } = await import('#src/helpers/paths')
  const store = new GlobalSettingsStore(globalSettingsPath)
  store.load()
  if (store.host.tempCommand.trim().length > 0)
    return
  process.stdout.write(
    `${paint('33', 'note')} WSL2 detected: the guest exposes no CPU temperature, so Host vitals shows n/a\n`
    + `  ${dim(`set it up with ${invocation()} setup-temp --wsl`)}\n`,
  )
}

async function waitForStartup(child: ChildProcess, timeoutMs = 20000) {
  const { readRuntime } = await import('#src/helpers/daemon')
  const deadline = Date.now() + timeoutMs

  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null)
      return null

    const runtime = readRuntime()
    if (runtime !== null && runtime.pid === child.pid)
      return runtime

    if (Date.now() > deadline)
      return null
    await delay(150)
  }
}

export function upCommand(entry: string) {
  return defineCommand({
    meta: { name: 'up' },
    args: upArgs,
    run: async ({ args }) => {
      await runUp(await checkedUpFlags(args), entry)
    },
  })
}
