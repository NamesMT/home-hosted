/**
 * Boot entries that start this home's panel under a name `service install` would not use: the DSH
 * plugin's, or a hand-written one. They are recognised by the home their command names. Queries only.
 */
import type { ServicePlatform, ServiceRunner, ServiceScope } from '#src/cli/service'
import { execFile } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export interface BootEntry {
  scope: ServiceScope
  file: string
  state: 'enabled' | 'disabled' | 'unregistered' | 'foreign' | 'unknown'
  /** What the service manager said, for a state that needs explaining. */
  said?: string
  /** What the service manager calls it, when that is not this home's own service name. */
  name?: string
}

type Answer = ReturnType<ServiceRunner>
export type AsyncRunner = (command: string, args: string[]) => Answer | Promise<Answer>

/** Never blocks: `doctor` runs its other checks meanwhile, and Windows can take seconds to list every task. */
export const asyncRunner: AsyncRunner = (command, args) => new Promise((resolve) => {
  // Every scheduled task as XML is past the default 1 MB on some machines.
  execFile(command, args, { encoding: 'utf8', windowsHide: true, timeout: 4000, maxBuffer: 32 * 1024 * 1024 }, (error, stdout, stderr) =>
    resolve({ status: error === null ? 0 : typeof error.code === 'number' ? error.code : 127, stdout, stderr }))
})

export function systemdQuery(scope: ServiceScope, unit: string): [string, string[]] {
  return ['systemctl', [...(scope === 'user' ? ['--user'] : []), 'is-enabled', unit]]
}

export function systemdState(answer: Answer): Pick<BootEntry, 'state' | 'said'> {
  const said = answer.stdout.trim()
  if (said.startsWith('enabled'))
    return { state: 'enabled' }
  return said.length > 0 ? { state: 'disabled', said } : { state: 'unknown', said: answer.stderr.trim().split('\n')[0] }
}

export function launchdState(answer: Answer): Pick<BootEntry, 'state' | 'said'> {
  return answer.status === 0 ? { state: 'enabled' } : { state: 'disabled', said: 'launchd has not loaded it' }
}

/** Whether a command, already unescaped, is `up` for this home. */
function startsPanel(command: string, home: string, platform: ServicePlatform): boolean {
  const flat = (text: string): string => (platform === 'win32' ? text.toLowerCase() : text).replace(/["'\s]+/g, ' ')
  const text = `${flat(command)} `
  const wanted = flat(home).trim()
  return / up /.test(text) && ['--home ', '--home=', 'HHOSTED_HOME=', 'HHOSTED_HOME '].some(flag => text.includes(`${platform === 'win32' ? flag.toLowerCase() : flag}${wanted} `))
}

function unitCommand(text: string): string {
  return text
    .replace(/\\\r?\n/g, ' ')
    .split(/\r?\n/)
    .filter(line => /^\s*(?:ExecStart|Exec|Environment)\s*=/.test(line))
    .join('\n')
    .replace(/%%/g, '%')
    .replace(/\$\$/g, '$')
    .replace(/\\(["\\])/g, '$1')
}

function xmlText(text: string): string {
  return text
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<Description>[\s\S]*?<\/Description>/g, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, '\'')
    .replace(/&amp;/g, '&')
}

function readText(file: string): string {
  try {
    return fs.readFileSync(file, 'utf8')
  }
  catch {
    return ''
  }
}

function filesIn(dir: string, extension: RegExp): string[] {
  try {
    return fs.readdirSync(dir).filter(name => extension.test(name)).sort().map(name => path.join(dir, name))
  }
  catch {
    return []
  }
}

export interface BootSearch {
  platform: ServicePlatform
  home: string
  dir: (scope: ServiceScope) => string
  run: AsyncRunner
  read?: (file: string) => string
}

export async function findBootEntries({ platform, home, dir, run, read = readText }: BootSearch): Promise<BootEntry[]> {
  if (platform === 'linux') {
    const units = await Promise.all((['user', 'system'] as const).flatMap(scope => filesIn(dir(scope), /\.service$/)
      .filter(file => startsPanel(unitCommand(read(file)), home, platform))
      .map(async (file): Promise<BootEntry> => ({ scope, file, name: path.basename(file, '.service'), ...systemdState(await run(...systemdQuery(scope, path.basename(file)))) }))))
    // `<config>/systemd/user` and `<config>/autostart` are siblings.
    const logins = filesIn(path.join(dir('user'), '..', '..', 'autostart'), /\.desktop$/).filter((file) => {
      const text = read(file)
      return startsPanel(unitCommand(text), home, platform) && !/^\s*(?:Hidden\s*=\s*true|X-GNOME-Autostart-enabled\s*=\s*false)/m.test(text)
    })
    return [...units, ...logins.map((file): BootEntry => ({ scope: 'startup', file, state: 'enabled' }))]
  }

  if (platform === 'darwin') {
    const found = await Promise.all((['user', 'system'] as const).flatMap(scope => filesIn(dir(scope), /\.plist$/).map(async (file): Promise<BootEntry[]> => {
      const text = read(file)
      if (!startsPanel(xmlText(text), home, platform) || !/<key>RunAtLoad<\/key>\s*<true\s*\/>/.test(text))
        return []
      const label = xmlText(/<key>Label<\/key>\s*<string>([^<]*)<\/string>/.exec(text)?.[1] ?? path.basename(file, '.plist'))
      // Without root, `launchctl list` sees only this account's jobs.
      return [{ scope, file, name: label, ...(scope === 'system' ? { state: 'enabled' } : launchdState(await run('launchctl', ['list', label]))) }]
    })))
    return found.flat()
  }

  /** A batch file doubles `%`; VBScript spells a character outside ASCII as `" & ChrW(&H00E9) & "`. */
  const script = (file: string): string => read(file)
    .replace(/%%/g, '%')
    .replace(/" & ChrW\(&H([0-9A-F]{4})\) & "/gi, (_all, code: string) => String.fromCharCode(Number.parseInt(code, 16)))
  // A Windows entry may start the panel through a script that hides its console window.
  const starts = (command: string): boolean => startsPanel(command, home, platform)
    || [...command.matchAll(/[a-z]:\\[^"<>|:/\r\n]*?\.(?:vbs|cmd|bat)\b/gi)].some(([file]) => startsPanel(script(file), home, platform))
  const scripts = filesIn(dir('startup'), /\.(?:vbs|cmd|bat)$/i)
    .filter(file => startsPanel(script(file), home, platform))
    .map((file): BootEntry => ({ scope: 'startup', file, state: 'enabled' }))
  const runKey = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run'
  const [approved, registered, scheduled] = await Promise.all([
    run('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\StartupApproved\\Run']),
    run('reg', ['query', runKey]),
    run('schtasks', ['/Query', '/XML']),
  ])
  // Task Manager leaves the value in place and records the switch here: an odd first byte is off.
  const approvals = approved.stdout.split(/\r?\n/)
  const switchedOff = (name: string): boolean => approvals.some(line => line.startsWith(`    ${name}    REG_BINARY    `) && /REG_BINARY {4}[0-9A-F][13579BDF]/i.test(line))
  const values = registered.stdout.split(/\r?\n/).flatMap((line): BootEntry[] => {
    const [, name, command] = /^ {4}(.+?) {4}REG_(?:EXPAND_)?SZ {4}(.*)$/.exec(line) ?? []
    return name !== undefined && !switchedOff(name) && starts(command!) ? [{ scope: 'startup', file: `${runKey}\\${name}`, state: 'enabled' }] : []
  })
  const tasks = [...scheduled.stdout.matchAll(/<!-- \\(.+?) -->\s*(?:<\?xml[^>]*>\s*)?(<Task[\s>][\s\S]*?<\/Task>)/g)].flatMap(([, name, xml]): BootEntry[] => {
    if (!/<(?:Boot|Logon)Trigger[\s>]/.test(xml!) || !starts(xmlText(xml!)))
      return []
    return [{ scope: xml!.includes('<BootTrigger') ? 'system' : 'user', file: `scheduled task ${name}`, name, state: /<Enabled>false<\/Enabled>/.test(xml!) ? 'disabled' : 'enabled' }]
  })
  const found = [...scripts, ...values, ...tasks]
  if (found.length === 0 && scheduled.status === 127)
    throw new Error('the task scheduler did not answer')
  return found
}
