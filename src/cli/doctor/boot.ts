/** Whether the panel comes back after a reboot, read with the queries `service status` uses. Never changes anything. */
import type { AsyncRunner, BootEntry } from '#src/cli/boot-entries'
import type { Finding } from '#src/cli/doctor/finding'
import type { ParentPanel } from '#src/cli/parent-panel'
import type { ServicePlatform, ServiceRunner, ServiceScope } from '#src/cli/service'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { findBootEntries, launchdState, systemdQuery, systemdState } from '#src/cli/boot-entries'
import { passed, unchecked, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { CONTAINER_RESTART_HINT, launchdLabel, managerCommands, ownsFile, serviceFileName } from '#src/cli/service'

/** A manager that hangs (a user bus that is not there) must not hang `doctor`. */
export const boundedRunner: ServiceRunner = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true, timeout: 2000 })
  return { status: result.error === undefined ? result.status : 127, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
}

export function bootScopes(platform: ServicePlatform): ServiceScope[] {
  return platform === 'win32' ? ['user', 'system', 'startup'] : ['user', 'system']
}

export async function readBootEntries(options: {
  platform: ServicePlatform
  name: string
  home: string
  dir: (scope: ServiceScope) => string
  /** Asks about the one file of our own name. */
  run: ServiceRunner
  /** Asks about everything else, without blocking. */
  search: AsyncRunner
}): Promise<BootEntry[]> {
  const { platform, name, home, dir, run, search } = options
  const own = bootScopes(platform).flatMap((scope): BootEntry[] => {
    const file = path.join(dir(scope), serviceFileName(platform, scope, name))
    // Windows keeps one scheduled task per name, whichever scope registered it.
    if (platform === 'win32' && scope === 'system')
      return []
    if (!fs.existsSync(file))
      return []
    return [{ scope, file, ...bootState({ platform, scope, file, name, run }) }]
  })
  if (own.some(entry => entry.state === 'enabled'))
    return own
  const others = (await findBootEntries({ platform, home, dir, run: search })).filter(other => !own.some(entry => entry.state !== 'foreign' && (entry.file === other.file || (platform === 'win32' && other.name === name))))
  // A file of this name that something else wrote is no obstacle when it starts this very panel.
  return [...own.filter(entry => entry.state !== 'foreign' || !others.some(other => other.file === entry.file)), ...others]
}

function bootState({ platform, scope, file, name, run }: { platform: ServicePlatform, scope: ServiceScope, file: string, name: string, run: ServiceRunner }): Pick<BootEntry, 'state' | 'said'> {
  if (platform === 'win32' && scope !== 'startup') {
    const [command, args] = managerCommands(platform, scope, 'status', file, name)[0]!
    const task = run(command, [...args, '/XML'])
    if (task.status !== 0)
      return { state: 'unregistered', said: task.stderr.trim().split('\n')[0] }
    if (!ownsFile(file, platform, run, name, scope))
      return { state: 'foreign' }
    // A trigger carries `<Enabled>true</Enabled>`; only a disabled task or trigger says false.
    return { state: /<Enabled>false<\/Enabled>/.test(task.stdout) ? 'disabled' : 'enabled' }
  }
  if (!ownsFile(file, platform, run, name, scope))
    return { state: 'foreign' }
  if (platform === 'linux')
    return systemdState(run(...systemdQuery(scope, `${name}.service`)))
  if (platform === 'darwin')
    return scope === 'system' ? { state: 'enabled' } : launchdState(run('launchctl', ['list', launchdLabel(name)]))
  return { state: 'enabled' }
}

/** `install` refuses while a panel started with `up` runs, and may fail once that one is down. */
function installFix(platform: ServicePlatform, panelRunning: boolean): string {
  const install = `${invocation()} service install`
  if (!panelRunning)
    return install
  // Needs no administrator, and leaves the running panel alone.
  if (platform === 'win32')
    return `${install} --startup`
  return `${invocation()} down, then ${install}${platform === 'linux' ? ' (it needs systemd)' : ''}; if that fails, ${invocation()} up brings the panel back`
}

/** For a panel another one runs as its server: it comes back when that one does. */
export function parentFindings(parent: ParentPanel, boot: readonly Finding[]): Finding[] {
  if (!parent.autostart)
    return [warning('boot.service', `the panel at ${parent.home} starts this one, but not by itself after a reboot`, { fix: `turn on autostart for "${parent.server}" in that panel` })]
  const trouble = boot.find(finding => finding.status !== 'ok')
  if (trouble !== undefined)
    return [{ ...trouble, title: `the panel at ${parent.home} starts this one; there, ${trouble.title}`, fix: 'run `doctor` for that panel' }]
  return [passed('boot.service', `the panel at ${parent.home} starts this one as "${parent.server}", and has a boot service`)]
}

export function bootFindings(entries: readonly BootEntry[], options: { platform: ServicePlatform, name: string, container: string | null, lingers: boolean, panelRunning: boolean }): Finding[] {
  const enabled = entries.find(entry => entry.state === 'enabled')
  // A user unit waits for a login, which a headless machine never has.
  if (enabled?.scope === 'user' && !options.lingers && !entries.some(entry => entry.state === 'enabled' && entry.scope !== 'user'))
    return [warning('boot.service', 'the boot service waits for you to log in after a reboot', { detail: enabled.file, fix: 'loginctl enable-linger' })]
  if (options.platform === 'linux' && enabled?.scope === 'startup' && !entries.some(entry => entry.state === 'enabled' && entry.scope !== 'startup'))
    return [warning('boot.service', 'the panel waits for a desktop login after a reboot', { detail: enabled.file })]
  if (enabled !== undefined)
    return [passed('boot.service', `a boot service is installed and enabled (${enabled.file})`)]
  if (entries.length === 0) {
    if (options.container !== null)
      return [unchecked('boot.service', 'restart after a reboot is the container\'s job', { detail: `this runs inside ${options.container}`, fix: CONTAINER_RESTART_HINT })]
    return [warning('boot.service', 'no boot service: the panel will not come back after a reboot', {
      fix: installFix(options.platform, options.panelRunning),
    })]
  }
  return entries.map((entry) => {
    const name = entry.name ?? options.name
    const system = entry.scope === 'system' ? ' --system' : ''
    switch (entry.state) {
      case 'disabled':
        return warning('boot.service', 'the boot service is installed but not enabled', {
          detail: entry.said === undefined ? entry.file : `${entry.file}: ${entry.said}`,
          fix: options.platform === 'linux'
            ? `systemctl ${entry.scope === 'user' ? '--user ' : ''}enable ${name}`
            : options.platform === 'darwin' ? `launchctl load -w ${entry.file}` : `schtasks /Change /TN "${name}" /ENABLE`,
        })
      case 'unregistered':
        return warning('boot.service', 'the boot service file exists but no task is registered', { detail: entry.file, fix: `delete that file, then ${invocation()} service install${system}` })
      case 'foreign':
        return warning('boot.service', 'a boot file of this name was not written by home-hosted', { detail: entry.file, fix: 'remove or rename it, then install the service' })
      default:
        return unchecked('boot.service', 'the service manager did not say whether the boot service is enabled', { detail: entry.said === undefined ? entry.file : `${entry.file}: ${entry.said}` })
    }
  })
}
