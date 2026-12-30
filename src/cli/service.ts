import type { ParentPanel } from '#src/cli/parent-panel'
import { Buffer } from 'node:buffer'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { defineCommand } from 'citty'
import { asyncRunner, findBootEntries } from '#src/cli/boot-entries'
import { dim, fail, green, invocation, paint } from '#src/cli/io'

/**
 * `service install|uninstall|status` — start the panel at boot with the OS's own service manager.
 *
 * One pure generator per platform; the installer writes into a directory it is handed, so a test never
 * touches systemd, launchd or Task Scheduler. A unit signals only the panel on stop (a persistent entry
 * outlives it) and restarts on failure only.
 */

export type ServicePlatform = 'linux' | 'darwin' | 'win32'

/**
 * Marks a file as this command's, in each format's own comment syntax. `home-hosted.service` is also
 * the name a distro package or a hand-written unit uses, so a path alone does not prove ownership.
 */
export const SERVICE_MARKER = 'Managed by home-hosted — `home-hosted service uninstall` removes it'

export function markerLine(platform: ServicePlatform): string | null {
  if (platform === 'linux')
    return `# ${SERVICE_MARKER}`
  if (platform === 'darwin')
    return `<!-- ${SERVICE_MARKER} -->`
  return null
}

/** A file with no marker is not ours — the safe direction for `uninstall`. */
export function isServiceOurs(contents: string, platform: ServicePlatform): boolean {
  if (platform === 'win32')
    return contents.includes(SERVICE_MARKER)
  const marker = markerLine(platform)
  return marker !== null && contents.includes(marker)
}

/**
 * `startup` is the Windows-only no-privilege form: a `.cmd` in the user's Startup folder, because
 * registering any scheduled task needs an administrator.
 */
export type ServiceScope = 'user' | 'system' | 'startup'

export interface ServiceSpec {
  /** Absolute runtime or standalone executable. */
  node: string
  /** Loader flags and script, empty for a standalone executable. */
  entry: string[]
  home: string
  project: string
  discoveryDir?: string
  pathEnv: string
  /** Where the panel's console goes when the manager has no journal of its own (launchd). */
  logFile: string
  scope: ServiceScope
  /** The account a system unit runs as, so the home stays owned by the person who installed it. */
  user: string
  name: string
}

export function serviceArgv(spec: Pick<ServiceSpec, 'node' | 'entry' | 'home' | 'project'>): string[] {
  return [spec.node, ...spec.entry, '--home', spec.home, '--project', spec.project, 'up', '--foreground']
}

/** One systemd word: quoted when needed, with `$` and `%` escaped (systemd expands both). */
function systemdWord(word: string): string {
  const escaped = word.replace(/%/g, '%%').replace(/\$/g, '$$$$')
  return /[\s"'\\]/.test(escaped) || escaped.length === 0 ? `"${escaped.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"` : escaped
}

function systemdEnv(key: string, value: string): string {
  return `Environment=${systemdWord(`${key}=${value}`)}`
}

/**
 * Refuse a value that cannot be represented in the file. These come from argv/env, and a newline in
 * `--home` would inject a whole directive into a unit that starts at boot.
 */
export function validateServiceSpec(spec: Pick<ServiceSpec, 'node' | 'entry' | 'home' | 'project' | 'discoveryDir' | 'pathEnv' | 'logFile' | 'user' | 'name'>): void {
  if (spec.discoveryDir && !path.isAbsolute(spec.discoveryDir))
    throw new Error('HHOSTED_DISCOVERY_DIR must be an absolute path')
  const values: Array<[string, string]> = [
    ['node', spec.node],
    ['home', spec.home],
    ['project', spec.project],
    ['discovery directory', spec.discoveryDir ?? ''],
    ['PATH', spec.pathEnv],
    ['log file', spec.logFile],
    ['user', spec.user],
    ['name', spec.name],
    ...spec.entry.map((value, index) => [`entry[${index}]`, value] as [string, string]),
  ]
  for (const [what, value] of values) {
    // C0 except a plain space, plus DEL.
    for (const character of value) {
      const code = character.codePointAt(0)!
      const control = (code < 0x20 && code !== 0x09) || code === 0x7F
      if (control) {
        const codePoint = code.toString(16).toUpperCase().padStart(4, '0')
        throw new Error(`the ${what} contains a control character (U+${codePoint}), which a service file cannot carry: ${JSON.stringify(value)}`)
      }
    }
  }
}

export function systemdUnit(spec: ServiceSpec): string {
  const lines = [
    // Ownership first: `uninstall` and `status` refuse a file without it.
    markerLine('linux')!,
    '[Unit]',
    `Description=home-hosted control panel (${spec.home})`,
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    ...(spec.scope === 'system' ? [`User=${spec.user}`] : []),
    `WorkingDirectory=${systemdWord(spec.project)}`,
    `ExecStart=${serviceArgv(spec).map(systemdWord).join(' ')}`,
    systemdEnv('HHOSTED_HOME', spec.home),
    systemdEnv('HHOSTED_PROJECT', spec.project),
    ...(spec.discoveryDir ? [systemdEnv('HHOSTED_DISCOVERY_DIR', spec.discoveryDir)] : []),
    systemdEnv('PATH', spec.pathEnv),
    // Only the panel: it stops its own servers, and a persistent entry is meant to outlive it.
    'KillMode=process',
    // `down` exits 0 and stays down; a crash comes back.
    'Restart=on-failure',
    'RestartSec=5',
    // The panel waits out each entry's own stop grace before it exits.
    'TimeoutStopSec=600',
    '',
    '[Install]',
    `WantedBy=${spec.scope === 'system' ? 'multi-user.target' : 'default.target'}`,
    '',
  ]
  return lines.join('\n')
}

/**
 * One word of a `cmd.exe` command line — a different layer from `windowsArg` (the CRT's argv):
 * `& | < > ( ) ^` are metacharacters and `%` is doubled so `%NAME%` is not expanded.
 */
function batchWord(word: string): string {
  // Inside double quotes `cmd` still expands `%NAME%` but not `&`.
  const quoted = /[\s&|<>^()%"]/.test(word) ? `"${word.replace(/"/g, '""')}"` : word
  return quoted.replace(/%/g, '%%')
}

export function startupCommandLine(spec: Pick<ServiceSpec, 'node' | 'entry' | 'home' | 'project'>): string {
  // No `--foreground`: nothing supervises this entry, so `up` detaches; otherwise `cmd.exe` would keep
  // a console window open for the whole logon session.
  return [spec.node, ...spec.entry, '--home', spec.home, '--project', spec.project, 'up'].map(batchWord).join(' ')
}

/**
 * The Startup folder's `.cmd`: a user-scoped Windows entry that needs no administrator. It gives no
 * restart policy or supervision; a crash waits for the next logon.
 */
export function startupCmd(spec: ServiceSpec): string {
  return ['@echo off', `rem ${SERVICE_MARKER}`, startupCommandLine(spec), ''].join('\r\n')
}

export function startupFolderDir(env: NodeJS.ProcessEnv = process.env): string {
  // `path.win32` whatever host evaluates it (a test on Linux, `--print` from WSL).
  const join = path.win32.join
  const appData = env.APPDATA?.trim()
  if (appData !== undefined && appData.length > 0)
    return join(appData, 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
  return join(os.homedir(), 'AppData', 'Roaming', 'Microsoft', 'Windows', 'Start Menu', 'Programs', 'Startup')
}

function xml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

export function launchdLabel(name: string): string {
  return `dev.${name}`
}

export function launchdPlist(spec: ServiceSpec): string {
  const strings = (values: string[]): string => values.map(value => `    <string>${xml(value)}</string>`).join('\n')
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    // Ownership, in the one place an XML prolog allows a comment.
    markerLine('darwin')!,
    '<plist version="1.0">',
    '<dict>',
    '  <key>Label</key>',
    `  <string>${xml(launchdLabel(spec.name))}</string>`,
    ...(spec.scope === 'system' ? ['  <key>UserName</key>', `  <string>${xml(spec.user)}</string>`] : []),
    '  <key>ProgramArguments</key>',
    '  <array>',
    strings(serviceArgv(spec)),
    '  </array>',
    '  <key>WorkingDirectory</key>',
    `  <string>${xml(spec.project)}</string>`,
    '  <key>EnvironmentVariables</key>',
    '  <dict>',
    '    <key>HHOSTED_HOME</key>',
    `    <string>${xml(spec.home)}</string>`,
    '    <key>HHOSTED_PROJECT</key>',
    `    <string>${xml(spec.project)}</string>`,
    ...(spec.discoveryDir ? ['    <key>HHOSTED_DISCOVERY_DIR</key>', `    <string>${xml(spec.discoveryDir)}</string>`] : []),
    '    <key>PATH</key>',
    `    <string>${xml(spec.pathEnv)}</string>`,
    '  </dict>',
    '  <key>RunAtLoad</key>',
    '  <true/>',
    // Restart on a crash, not after `home-hosted down` (exit 0).
    '  <key>KeepAlive</key>',
    '  <dict>',
    '    <key>SuccessfulExit</key>',
    '    <false/>',
    '  </dict>',
    // launchd's KillMode=process: a stop signals the panel, not every process it started.
    '  <key>AbandonProcessGroup</key>',
    '  <true/>',
    '  <key>StandardOutPath</key>',
    `  <string>${xml(spec.logFile)}</string>`,
    '  <key>StandardErrorPath</key>',
    `  <string>${xml(spec.logFile)}</string>`,
    '</dict>',
    '</plist>',
    '',
  ].join('\n')
}

/**
 * Quote one argv word the way `CreateProcess` parses a command line: backslashes are literal except
 * before a `"`, where they pair up, and a trailing run doubles so the closing quote survives.
 */
export function windowsArg(word: string): string {
  if (word.length > 0 && !/[\s"]/.test(word))
    return word
  return `"${word.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1')}"`
}

/**
 * A Task Scheduler task: at logon for `user`, at boot as SYSTEM for `system`. A task cannot carry
 * environment variables, so home and project travel as flags and PATH is the account's own.
 */
export function scheduledTaskXml(spec: ServiceSpec): string {
  const [command, ...args] = serviceArgv(spec)
  const trigger = spec.scope === 'system'
    ? '    <BootTrigger>\n      <Enabled>true</Enabled>\n    </BootTrigger>'
    : `    <LogonTrigger>\n      <Enabled>true</Enabled>\n      <UserId>${xml(spec.user)}</UserId>\n    </LogonTrigger>`
  const principal = spec.scope === 'system'
    ? '    <Principal id="Author">\n      <UserId>S-1-5-18</UserId>\n      <RunLevel>HighestAvailable</RunLevel>\n    </Principal>'
    : `    <Principal id="Author">\n      <UserId>${xml(spec.user)}</UserId>\n      <LogonType>InteractiveToken</LogonType>\n      <RunLevel>LeastPrivilege</RunLevel>\n    </Principal>`
  return [
    '<?xml version="1.0" encoding="UTF-16"?>',
    '<Task version="1.2" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">',
    '  <RegistrationInfo>',
    // Ownership marker: a task is addressed by name in a global folder.
    `    <Description>home-hosted control panel (${xml(spec.home)}) — ${xml(SERVICE_MARKER)}</Description>`,
    '  </RegistrationInfo>',
    '  <Triggers>',
    trigger,
    '  </Triggers>',
    '  <Principals>',
    principal,
    '  </Principals>',
    '  <Settings>',
    '    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>',
    '    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>',
    '    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>',
    '    <ExecutionTimeLimit>PT0S</ExecutionTimeLimit>',
    '    <RestartOnFailure>',
    '      <Interval>PT1M</Interval>',
    '      <Count>3</Count>',
    '    </RestartOnFailure>',
    '  </Settings>',
    '  <Actions Context="Author">',
    '    <Exec>',
    `      <Command>${xml(command!)}</Command>`,
    `      <Arguments>${xml(args.map(windowsArg).join(' '))}</Arguments>`,
    `      <WorkingDirectory>${xml(spec.project)}</WorkingDirectory>`,
    '    </Exec>',
    '  </Actions>',
    '</Task>',
    '',
  ].join('\r\n')
}

/** The unit's name: one per home, so two homes never share a unit. */
export function serviceName(home: string, fingerprint: (root: string) => string): string {
  return path.resolve(home) === path.resolve(path.join(os.homedir(), '.home-hosted')) ? 'home-hosted' : `home-hosted-${fingerprint(home).slice(0, 8)}`
}

export function serviceFileName(platform: ServicePlatform, scope: ServiceScope, name: string): string {
  if (platform === 'linux')
    return `${name}.service`
  if (platform === 'darwin')
    return `${launchdLabel(name)}.plist`
  return scope === 'startup' ? `${name}.cmd` : `${name}.xml`
}

export function renderService(platform: ServicePlatform, spec: ServiceSpec): { text: string, bytes: Buffer, fileName: string } {
  // Every path (`--print` included) renders first, so validating here covers all of them.
  validateServiceSpec(spec)
  const fileName = serviceFileName(platform, spec.scope, spec.name)
  if (platform === 'linux') {
    const text = systemdUnit(spec)
    return { text, bytes: Buffer.from(text, 'utf8'), fileName }
  }
  if (platform === 'darwin') {
    const text = launchdPlist(spec)
    return { text, bytes: Buffer.from(text, 'utf8'), fileName }
  }
  if (spec.scope === 'startup') {
    const text = startupCmd(spec)
    return { text, bytes: Buffer.from(text, 'utf8'), fileName }
  }
  const text = scheduledTaskXml(spec)
  // schtasks reads the encoding the declaration names: UTF-16 with a BOM.
  return { text, bytes: Buffer.from(`\uFEFF${text}`, 'utf16le'), fileName }
}

/** Task Scheduler keeps the task itself; its XML is kept in the home as the record of what was registered. */
export function serviceDir(platform: ServicePlatform, scope: ServiceScope, context: { homedir: string, env: NodeJS.ProcessEnv, hhDir: string }): string {
  if (platform === 'linux') {
    if (scope === 'system')
      return '/etc/systemd/system'
    const config = context.env.XDG_CONFIG_HOME?.trim()
    return path.join(config !== undefined && config.length > 0 ? config : path.join(context.homedir, '.config'), 'systemd', 'user')
  }
  if (platform === 'darwin')
    return scope === 'system' ? '/Library/LaunchDaemons' : path.join(context.homedir, 'Library', 'LaunchAgents')
  if (scope === 'startup')
    return startupFolderDir(context.env)
  return path.join(context.hhDir, '.service')
}

/** Injectable so a test records instead of running. */
export type ServiceRunner = (command: string, args: string[]) => { status: number | null, stdout: string, stderr: string }

const defaultRunner: ServiceRunner = (command, args) => {
  const result = spawnSync(command, args, { encoding: 'utf8', windowsHide: true })
  return { status: result.error === undefined ? result.status : 127, stdout: result.stdout ?? '', stderr: result.stderr ?? (result.error?.message ?? '') }
}

export function managerCommands(platform: ServicePlatform, scope: ServiceScope, action: 'install' | 'uninstall' | 'status', file: string, name: string): Array<[string, string[]]> {
  if (platform === 'linux') {
    const ctl = (...args: string[]): [string, string[]] => ['systemctl', [...(scope === 'user' ? ['--user'] : []), ...args]]
    const unit = `${name}.service`
    if (action === 'install')
      return [ctl('daemon-reload'), ctl('enable', '--now', unit)]
    if (action === 'uninstall')
      return [ctl('disable', '--now', unit), ctl('daemon-reload')]
    return [ctl('is-active', unit)]
  }
  if (platform === 'darwin') {
    if (action === 'install')
      return [['launchctl', ['load', '-w', file]]]
    if (action === 'uninstall')
      return [['launchctl', ['unload', '-w', file]]]
    return [['launchctl', ['list', launchdLabel(name)]]]
  }
  // Explorer reads the Startup folder at logon; starting the file by hand would only spawn a second panel.
  if (scope === 'startup')
    return []
  if (action === 'install')
    return [['schtasks', ['/Create', '/TN', name, '/XML', file]], ['schtasks', ['/Run', '/TN', name]]]
  if (action === 'uninstall')
    return [['schtasks', ['/End', '/TN', name]], ['schtasks', ['/Delete', '/TN', name, '/F']]]
  return [['schtasks', ['/Query', '/TN', name]]]
}

export interface ServiceOptions {
  action: 'install' | 'uninstall' | 'status'
  scope: ServiceScope
  print: boolean
  platform?: NodeJS.Platform
  /** Overrides `serviceDir()` — keeps a test off the real manager's directories. */
  targetDir?: string
  container?: string | null
  run?: ServiceRunner
  spec?: ServiceSpec
  out?: (text: string) => void
}

/**
 * This node's own directory first (so a server's `node` is the panel's), then the installing shell's
 * PATH minus fnm's per-shell directories, which are gone after a reboot.
 */
export function servicePath(current: string, node: string): string {
  const separator = process.platform === 'win32' ? ';' : ':'
  const parts = current.split(separator).filter(part => part.length > 0 && !/fnm_multishells/.test(part))
  return [...new Set([path.dirname(node), ...parts])].join(separator)
}

/**
 * Node resolves pnpm's package link before evaluating import.meta.url. Keep the link in the
 * service so the next boot follows an upgrade. Only accept the CLI we actually invoked, even
 * when a global install and a project dependency coexist. Workspaces may hoist the dependency.
 */
export function serviceEntry(entry: string, project: string): string {
  if (!entry.endsWith(path.join('dist', 'cli.js')))
    return entry

  for (let dir = path.resolve(project); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', 'home-hosted', 'dist', 'cli.js')
    try {
      if (fs.realpathSync(candidate) === fs.realpathSync(entry))
        return candidate
    }
    catch {
      // Missing, broken or inaccessible dependency link. Try the workspace parent.
    }
    if (dir === path.dirname(dir))
      return entry
  }
}

export async function currentSpec(entry: string, scope: ServiceScope): Promise<ServiceSpec> {
  const { cliLaunch } = await import('#src/helpers/runtime')
  const { daemonLogPath, dataRoot, homeFingerprint, projectDir } = await import('#src/helpers/paths')
  const name = serviceName(dataRoot, homeFingerprint)
  const launch = cliLaunch(serviceEntry(entry, projectDir))
  return {
    node: launch.command,
    entry: launch.args,
    home: dataRoot,
    project: projectDir,
    ...(process.env.HHOSTED_DISCOVERY_DIR ? { discoveryDir: process.env.HHOSTED_DISCOVERY_DIR } : {}),
    pathEnv: servicePath(process.env.PATH ?? '', launch.command),
    logFile: daemonLogPath,
    scope,
    user: serviceUser(),
    name,
  }
}

/**
 * The account a unit should run as — the person, not whoever elevated the command. `SUDO_USER`/
 * `PKEXEC_USER` survive elevation; a name is trusted only while its `*_UID` sibling agrees, since a
 * stale inherited name would collapse the unit to root.
 */
export function serviceUser(env: NodeJS.ProcessEnv = process.env): string {
  const own = os.userInfo().username
  const pairs: Array<[string | undefined, string | undefined]> = [
    [env.SUDO_USER, env.SUDO_UID],
    [env.PKEXEC_USER, env.PKEXEC_UID],
  ]
  for (const [name, uid] of pairs) {
    const wanted = name?.trim()
    if (wanted === undefined || wanted.length === 0)
      continue
    const asNumber = uid === undefined ? Number.NaN : Number.parseInt(uid, 10)
    if (!Number.isInteger(asNumber) || asNumber <= 0)
      return wanted
    // Both present: they must agree and name a visible account, or fall back to the process's own login.
    const entry = passwdEntryFor(asNumber)
    if (entry !== null && entry === wanted)
      return wanted
  }
  return own
}

function passwdEntryFor(uid: number): string | null {
  try {
    const text = fs.readFileSync('/etc/passwd', 'utf8')
    for (const line of text.split('\n')) {
      const fields = line.split(':')
      if (fields.length > 2 && Number.parseInt(fields[2] ?? '', 10) === uid)
        return fields[0] ?? null
    }
    return null
  }
  catch {
    return null
  }
}

/**
 * The container this process runs in, or `null`. A boot entry written inside one lands in the
 * container's filesystem, which the host's manager never reads. Probes are cheap local reads ordered
 * by confidence; failure means "not a container".
 */
export function detectContainer(env: NodeJS.ProcessEnv = process.env): string | null {
  const exists = (file: string): boolean => {
    try {
      fs.accessSync(file)
      return true
    }
    catch {
      return false
    }
  }
  if (exists('/.dockerenv'))
    return 'Docker (/.dockerenv)'
  if (exists('/run/.containerenv'))
    return 'Podman (/run/.containerenv)'
  const stated = env.container?.trim()
  if (stated !== undefined && stated.length > 0)
    return `container environment (container=${stated})`
  if (exists('/proc/1/cgroup')) {
    try {
      const cgroup = fs.readFileSync('/proc/1/cgroup', 'utf8')
      for (const [needle, label] of [['kubepods', 'Kubernetes (cgroup kubepods)'], ['docker', 'Docker (cgroup docker)'], ['lxc', 'LXC (cgroup lxc)'], ['containerd', 'containerd (cgroup)']] as const) {
        if (cgroup.includes(needle))
          return label
      }
    }
    catch {
    }
  }
  return null
}

export const CONTAINER_RESTART_HINT = 'use the container restart policy instead: `docker run --restart unless-stopped`, or `restart: unless-stopped` in a compose file'

function asPlatform(platform: NodeJS.Platform): ServicePlatform {
  if (platform === 'linux' || platform === 'darwin' || platform === 'win32')
    return platform
  fail(`no service manager this command knows on ${platform} — run \`${invocation()} up --foreground\` under your own`)
}

/**
 * Whether the file carries this command's marker. A failed read counts as not ours: deleting the
 * wrong file is not recoverable. A scheduled task is checked through `schtasks /Query /XML`.
 */
export function ownsFile(file: string, platform: ServicePlatform, run: ServiceRunner, name: string, scope: ServiceScope): boolean {
  try {
    // A Startup `.cmd` is the artifact itself; only a scheduled task needs the manager asked.
    if (platform === 'win32' && scope !== 'startup') {
      // `/Query` exits non-zero for a name nobody registered — the same "not ours" as an unmarked file.
      const result = run('schtasks', ['/Query', '/TN', name, '/XML'])
      return result.status === 0 && isServiceOurs(result.stdout, platform)
    }
    if (platform === 'linux') {
      // `FragmentPath` names the file systemd actually loaded: a same-named unit elsewhere on the search
      // path can shadow ours.
      const unit = `${name}.service`
      const probe = run('systemctl', [...(scope === 'system' ? [] : ['--user']), 'show', '-p', 'FragmentPath', unit])
      const loaded = /FragmentPath=(.+)/.exec(probe.stdout)?.[1]?.trim()
      if (loaded !== undefined && loaded.length > 0 && loaded !== file)
        return isServiceOurs(readMaybe(loaded) ?? '', platform)
    }
    return isServiceOurs(readMaybe(file) ?? '', platform)
  }
  catch {
    return false
  }
}

function readMaybe(file: string): string | null {
  try {
    return fs.readFileSync(file, 'utf8')
  }
  catch {
    return null
  }
}

/** The panel that starts this one by itself, if one does. */
async function startingPanel(): Promise<ParentPanel | null> {
  const [{ readParentPanel }, { GlobalSettingsStore }, { globalSettingsPath, parentPanelPath }, { readRuntime }] = await Promise.all([
    import('#src/cli/parent-panel'),
    import('#src/config/settings'),
    import('#src/helpers/paths'),
    import('#src/helpers/daemon'),
  ])
  if (!fs.existsSync(parentPanelPath))
    return null
  const settings = new GlobalSettingsStore(globalSettingsPath)
  settings.load({ write: false })
  const parent = readParentPanel(readRuntime()?.port ?? settings.control.port)
  return parent?.autostart === true ? parent : null
}

export async function runService(options: ServiceOptions, entry: string): Promise<void> {
  const platform = asPlatform(options.platform ?? process.platform)
  const out = options.out ?? ((text: string) => process.stdout.write(text))
  const run = options.run ?? defaultRunner
  const spec = options.spec ?? await currentSpec(entry, options.scope)
  const rendered = renderService(platform, spec)

  if (options.print) {
    out(rendered.text)
    return
  }

  const { hhDir } = await import('#src/helpers/paths')
  const scopeDir = (scope: ServiceScope): string => options.targetDir ?? serviceDir(platform, scope, { homedir: os.homedir(), env: process.env, hhDir })
  const dir = scopeDir(options.scope)
  const file = path.join(dir, rendered.fileName)
  const commands = managerCommands(platform, options.scope, options.action, file, spec.name)

  const container = options.container === undefined ? detectContainer() : options.container

  if (options.action === 'status') {
    const owned = fs.existsSync(file) && ownsFile(file, platform, run, spec.name, options.scope)
    const other = owned ? undefined : (await findBootEntries({ platform, home: spec.home, dir: scopeDir, run: options.run ?? asyncRunner }).catch(() => [])).find(entry => entry.state === 'enabled' && !isServiceOurs(readMaybe(entry.file) ?? '', platform))
    if (other !== undefined) {
      out(`${green('covered')} ${other.file} ${dim('— another boot entry already starts this panel, so there is nothing to install')}\n`)
      return
    }
    const parent = owned ? null : await startingPanel()
    if (parent !== null) {
      out(`${green('covered')} the panel at ${parent.home} starts this one as "${parent.server}" ${dim('— it is back after a reboot when that panel is, so check the boot service there')}\n`)
      return
    }
    if (!fs.existsSync(file)) {
      const next = container === null
        ? `\`${invocation()} service install${options.scope === 'system' ? ' --system' : ''}\` adds it`
        : `this panel runs inside ${container}; ${CONTAINER_RESTART_HINT}`
      out(`not installed ${dim(`(no ${file}) — ${next}`)}\n`)
      process.exitCode = 1
      return
    }
    if (!owned) {
      out(`${paint('33', 'note')} ${file} exists but was not written by this command — leaving it alone\n`)
      out(`${dim('  \`service install\` refuses to replace it; remove it yourself if it is yours')}\n`)
      process.exitCode = 1
      return
    }
    out(`${green('installed')} ${file}\n`)
    if (container !== null)
      out(`${paint('33', 'note')} this panel runs inside ${container}, so the host's service manager never reads that file — ${CONTAINER_RESTART_HINT}\n`)
    for (const [command, args] of commands) {
      const result = run(command, args)
      out(`  ${dim(`${command} ${args.join(' ')}:`)} ${(result.stdout.trim() || result.stderr.trim() || `exit ${result.status}`).split('\n')[0]}\n`)
    }
    return
  }

  if (options.action === 'uninstall') {
    if (!fs.existsSync(file))
      fail(`not installed — there is no ${file}`)
    // Never delete a unit or task this command did not write.
    if (!ownsFile(file, platform, run, spec.name, options.scope))
      fail(`${file} was not written by \`${invocation()} service install\` — refusing to remove it; delete it yourself if it is yours`)
    for (const [command, args] of commands) {
      const result = run(command, args)
      if (result.status !== 0)
        process.stderr.write(`${paint('33', 'note')} ${command} ${args.join(' ')}: ${result.stderr.trim() || `exit ${result.status}`}\n`)
    }
    fs.rmSync(file, { force: true })
    out(`${green('removed')} ${file}\n`)
    return
  }

  if (container !== null)
    fail(`this panel runs inside ${container}, where ${rendered.fileName} would live in the container's own filesystem and never reach the host's service manager — ${CONTAINER_RESTART_HINT}`)

  // Refused over an existing one: it may have been edited, and re-registering is an unasked restart.
  if (fs.existsSync(file))
    fail(`already installed at ${file} — \`${invocation()} service uninstall${options.scope === 'system' ? ' --system' : ''}\` first, or edit it there`)
  // The manager would start a second panel, which exits 1 at once and is retried for as long as this one runs.
  // `--startup` starts nothing now, and at logon its `up` finds a running panel and leaves it.
  if (options.scope !== 'startup') {
    const { readRuntime, runtimeIsAlive } = await import('#src/helpers/daemon')
    const running = readRuntime()
    if (running !== null && await runtimeIsAlive(running))
      fail(`the panel is already running (pid ${running.pid}) and a service cannot take it over — \`${invocation()} down\` first, then install again: the service starts it`)
  }
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, rendered.bytes, { mode: 0o644 })
  }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    fail(code === 'EACCES' || code === 'EPERM'
      ? `cannot write ${file} — a --system service needs an administrator (sudo on Linux and macOS)`
      : `cannot write ${file}: ${(error as Error).message}`)
  }
  out(`${green('wrote')} ${file}\n`)
  for (const [command, args] of commands) {
    const result = run(command, args)
    if (result.status !== 0) {
      // Registering any task needs elevation; point a non-admin at the Startup folder.
      const hint = platform === 'win32' && /access is denied|elevat/i.test(result.stderr)
        ? `\n  ${dim(`no administrator rights? \`${invocation()} service install --startup\` needs none — it puts a .cmd in your Startup folder (no restart policy, starts at logon)`)}`
        : ''
      fail(`\`${command} ${args.join(' ')}\` failed: ${result.stderr.trim() || `exit ${result.status}`} — the file is in place; fix that and run it yourself${hint}`)
    }
  }
  out(`${green('installed')} ${spec.name} — it starts at ${options.scope === 'system' ? 'boot' : 'login'}${options.scope === 'startup' ? ' (no restart policy: a crash waits for the next logon)' : ' and is running now'}\n`)
  if (platform === 'linux' && options.scope === 'user')
    out(`${dim(`a user service stops at logout and waits for a login after a reboot — \`loginctl enable-linger ${spec.user}\` keeps it running without one`)}\n`)
  const stopHint = options.scope === 'startup'
    ? `\`${invocation()} down\` stops the panel; the next logon starts it again (\`service uninstall\` removes the file)`
    : `\`${platform === 'linux' ? `systemctl ${options.scope === 'user' ? '--user ' : ''}stop ${spec.name}` : platform === 'darwin' ? `launchctl unload ${file}` : `schtasks /End /TN ${spec.name}`}\` — \`down\` also works, and it stays down until the next ${options.scope === 'system' ? 'boot' : 'login'}`
  out(`${dim(`stop it with ${stopHint}`)}\n`)
}

export function serviceCommand(entry: string) {
  return defineCommand({
    meta: { name: 'service' },
    args: {
      action: { type: 'positional', required: false, description: 'install | uninstall | status' },
      user: { type: 'boolean', description: 'a service for this account (the default)' },
      system: { type: 'boolean', description: 'a machine-wide service, started at boot (needs an administrator)' },
      startup: { type: 'boolean', description: 'Windows only: a Startup-folder .cmd, which needs no administrator (starts at logon, no restart policy)' },
      print: { type: 'boolean', description: 'with install: print the unit and install nothing' },
    },
    run: async ({ args }) => {
      const action = typeof args.action === 'string' && args.action.length > 0 ? args.action : 'status'
      if (action !== 'install' && action !== 'uninstall' && action !== 'status')
        fail(`unknown service action "${action}" — install, uninstall or status`)
      const chosen = [args.user === true, args.system === true, args.startup === true].filter(Boolean).length
      if (chosen > 1)
        fail('pick one of --user, --system and --startup')
      if (args.startup === true && process.platform !== 'win32')
        fail('--startup is Windows only: Linux and macOS already install a per-account entry that needs no administrator')
      if (args.print === true && action !== 'install')
        fail(`--print does nothing for \`service ${action}\` — it prints the unit \`install\` would write`)
      await runService({ action, scope: args.system === true ? 'system' : args.startup === true ? 'startup' : 'user', print: args.print === true }, entry)
    },
  })
}
