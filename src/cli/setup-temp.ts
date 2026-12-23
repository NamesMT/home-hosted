import fs from 'node:fs'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, fail, green, invocation, paint, prompt } from '#src/cli/io'
import { GlobalSettingsStore } from '#src/config/settings'
import { globalSettingsPath } from '#src/helpers/paths'
import { installLibreHardwareMonitor, lhmDirectoryWindows, lhmInstalled, probeWslTemperature, removeWslTemperatureScript, tempCommandFor, windowsScriptPath, writeWslTemperatureScript, wslScriptPath } from '#src/providers/wsl-temperature'

/**
 * `setup-temp` — teach the panel how to read this machine's CPU temperature.
 *
 * `--wsl` is one *source*; the next bridge is another flag beside it, not a second command.
 */

export const setupTempArgs = {
  wsl: { type: 'boolean', description: 'read the temperature through the Windows host (WSL2)', default: false },
  clear: { type: 'boolean', description: 'stop using a configured command, and delete its helper when this home runs it', default: false },
  // No `default`: absent asks, `--download` installs, `--no-download` refuses.
  download: { type: 'boolean', description: 'download LibreHardwareMonitor without asking; --no-download never does (for a script)' },
} as const

export type TemperatureSource = 'wsl'

export function sourceFromFlags(flags: { wsl?: boolean, clear?: boolean }): TemperatureSource | null {
  if (flags.clear === true)
    return null
  if (flags.wsl === true)
    return 'wsl'
  return null
}

/**
 * The refusal for a flag set that cannot mean what it says, or `null`. `--download` only modifies
 * `--wsl`, and `--clear` conflicts with both.
 */
export function flagProblem(flags: { wsl?: boolean, clear?: boolean, download?: boolean }): string | null {
  const download = flags.download === undefined ? null : flags.download === true ? '--download' : '--no-download'
  if (flags.clear === true) {
    if (download !== null)
      return `\`--clear\` and \`${download}\` ask for opposite things — clear the source, or set one up, not both`
    if (flags.wsl === true)
      return '`--clear` and `--wsl` ask for opposite things — clear the source, or set one up, not both'
    return null
  }
  if (download !== null && flags.wsl !== true)
    return `\`${download}\` only means something with \`--wsl\` — pass \`setup-temp --wsl ${download}\`, or drop it to read the state`
  return null
}

/**
 * `--clear`: stop using the configured command, and delete the machine-wide helper only when this
 * home's command runs it — another home may use it. `helper` is injected so a test never names the
 * real path.
 */
export function clearTemperatureSource(store: GlobalSettingsStore, helper: string | null): { ok: true, lines: string[] } | { ok: false, error: string } {
  if (store.configError !== null)
    return { ok: false, error: `cannot clear the temperature source: ${store.configError}` }

  const command = store.host.tempCommand.trim()
  const hasHelper = helper !== null && fs.existsSync(helper)
  const ownsHelper = hasHelper && command === tempCommandFor(helper)
  const lines: string[] = []

  if (command.length === 0) {
    lines.push('no temperature command is set — nothing to clear')
  }
  else {
    store.updateHost({ tempCommand: '' })
    lines.push(`${green('temperature command cleared')} — the tile uses the built-in probe again`)
  }
  if (ownsHelper) {
    // The file can survive a removal (owned by another account); say what happened.
    const removed = removeWslTemperatureScript(helper)
    lines.push(removed
      ? `  ${dim(`helper ${helper} deleted`)}`
      : `  ${paint('33', 'note')} the helper at ${helper} could not be deleted — it is owned by another account; remove it from an elevated PowerShell: Remove-Item -LiteralPath '${helper}' -Force`)
  }
  else if (hasHelper) {
    lines.push(`  ${dim(`the shared helper at ${helper} was left in place — this home's command did not run it, and another home may`)}`)
  }
  return { ok: true, lines }
}

export async function runSetupTemp(flags: { wsl?: boolean, clear?: boolean, download?: boolean }): Promise<void> {
  const problem = flagProblem(flags)
  if (problem !== null)
    fail(problem)

  const store = new GlobalSettingsStore(globalSettingsPath)
  store.load()

  if (flags.clear === true) {
    const cleared = clearTemperatureSource(store, wslScriptPath())
    if (!cleared.ok)
      fail(cleared.error)
    await (await import('#src/cli/audit')).auditCli('setup-temp --clear')
    for (const line of cleared.lines) process.stdout.write(`${line}\n`)
    return
  }

  const host = store.host
  const configured = host.tempCommand.trim().length > 0
  const source = sourceFromFlags(flags)
  if (source === null) {
    if (configured) {
      process.stdout.write(`${green('a temperature command is set')}: ${bold(host.tempCommand)}\n`)
      const probe = await probeWslTemperature(host.tempCommand, host.tempCommandTimeoutMs)
      process.stdout.write(probe.celsius === null
        ? `  ${dim(`it did not answer: ${probe.error ?? 'unknown reason'}`)}\n`
        : `  last reading: ${green(`${probe.celsius}°C`)}\n`)
      return
    }
    process.stdout.write('the panel reads the temperature from the kernel when the machine exposes a sensor.\n')
    process.stdout.write(`this machine: ${host.tempCelsius > 0 ? `threshold ${host.tempCelsius}°C` : 'no temperature alert'}\n`)
    process.stdout.write(`\n${dim('if the Host vitals tile says n/a, set a source up:')}\n`)
    process.stdout.write(`  ${bold(`${invocation()} setup-temp --wsl`)}   read it through the Windows host (WSL2)\n`)
    return
  }

  if (source === 'wsl') {
    const { isWsl } = await import('#src/providers/wsl-temperature')
    if (!isWsl()) {
      fail(`--wsl is for a WSL2 guest, and this is not one. Run \`${invocation()} setup-temp\` with no flag to see the options`)
    }
    const scriptPath = wslScriptPath()
    if (scriptPath === null) {
      fail('the Windows drive is not mounted, so the helper cannot be written where powershell.exe can read it')
    }
    // The sensor comes from LibreHardwareMonitor, which the panel does not ship.
    if (!lhmInstalled())
      await offerLibreHardwareMonitor(flags)

    writeWslTemperatureScript(scriptPath)
    const command = tempCommandFor(scriptPath)
    process.stdout.write(`  helper  ${dim(`${scriptPath}  (${windowsScriptPath(scriptPath)} on Windows)`)}\n`)

    // Probe before saving: a command that cannot work must not reach the config.
    const probe = await probeWslTemperature(command, 5000)
    if (probe.celsius === null) {
      fail(`not set up — the helper did not answer: ${probe.error ?? 'unknown reason'}\n  the script is at ${scriptPath}; the config was left unchanged`)
    }

    store.updateHost({ tempCommand: command, tempCommandTimeoutMs: 5000 })
    await (await import('#src/cli/audit')).auditCli('setup-temp --wsl')
    process.stdout.write(`${green('WSL temperature bridge set up')}\n`)
    process.stdout.write(`  command ${bold(command)}\n`)
    process.stdout.write(`  reading ${green(`${probe.celsius}°C`)}\n`)
  }
}

/** A prompt, never a silent fetch; a non-interactive stdin answers no. */
async function offerLibreHardwareMonitor(flags: { download?: boolean }): Promise<void> {
  const where = lhmDirectoryWindows() ?? 'C:\\ProgramData\\home-hosted\\LibreHardwareMonitor'

  if (flags.download !== true) {
    if (flags.download === false) {
      process.stdout.write(`${dim(`LibreHardwareMonitor is not installed; install it into ${where}, or pass --download`)}\n`)
      return
    }
    const answer = await prompt(`LibreHardwareMonitor is required to read the sensor. Download it now (~6 MB)? [y/N] `)
    if (!/^y(?:es)?$/i.test(answer.trim())) {
      process.stdout.write(`${dim(`left it alone — install it into ${where} and re-run this command`)}\n`)
      return
    }
  }

  const result = await installLibreHardwareMonitor({ onProgress: message => process.stdout.write(`  ${dim(message)}\n`) })
  if (result.error !== null)
    fail(`the download did not install — ${result.error}`)
  process.stdout.write(`  library ${green('installed')} in ${result.dir}\n`)
}

export const setupTempCommand = defineCommand({
  meta: { name: 'setup-temp' },
  args: setupTempArgs,
  async run({ args }) {
    await runSetupTemp({ wsl: args.wsl === true, clear: args.clear === true, download: args.download })
  },
})
