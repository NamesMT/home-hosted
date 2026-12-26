import type { ServicePlatform, ServiceRunner } from '#src/cli/service'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { findBootEntries } from '#src/cli/boot-entries'
import { bootFindings, readBootEntries } from '#src/cli/doctor/boot'
import { launchdPlist, scheduledTaskXml, systemdUnit } from '#src/cli/service'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-boot-entries-'))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

let count = 0
function folder(files: Record<string, string>): string {
  const root = path.join(scratch, String(count++))
  for (const [name, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(root, name)), { recursive: true })
    fs.writeFileSync(path.join(root, name), text)
  }
  return root
}

function answering(answer: (line: string) => string | null): ServiceRunner {
  return (command, args) => {
    const stdout = answer([command, ...args].join(' '))
    return { status: stdout === null ? 1 : 0, stdout: stdout ?? '', stderr: '' }
  }
}

const home = '/srv/my 100% "panel"'
const spec = { node: '/usr/bin/node', entry: ['/opt/cli.js'], home, project: '/srv', pathEnv: '/bin', logFile: '/l', scope: 'system' as const, user: 'me', name: 'x' }

function linux(files: Record<string, string>, wanted: string, said = 'enabled') {
  const root = folder(files)
  return { root, options: { platform: 'linux' as ServicePlatform, name: 'home-hosted-ab', home: wanted, dir: (scope: string) => scope === 'system' ? path.join(root, 'etc') : path.join(root, 'config/systemd/user'), run: answering(() => `${said}\n`), search: answering(() => `${said}\n`) } }
}

const plugin = (dir: string, command = 'up --foreground'): string => `# Managed by dsh\n[Service]\nExecStart=/p/bin/home-hosted.mjs ${command} --home ${dir} --project /home/me\nEnvironment=HHOSTED_HOME=${dir}\n`

describe('boot entries under another name', () => {
  it('finds a unit another tool wrote, and doctor passes it', async () => {
    const { root, options } = linux({ 'etc/home-hosted.service': plugin('/srv/panel') }, '/srv/panel')
    const entries = await readBootEntries(options)
    expect(entries).toEqual([{ scope: 'system', file: path.join(root, 'etc/home-hosted.service'), name: 'home-hosted', state: 'enabled' }])
    expect(bootFindings(entries, { platform: 'linux', name: options.name, container: null, lingers: false, panelRunning: true })).toMatchObject([{ status: 'ok' }])
  })

  it('names that unit when it has to be enabled', async () => {
    const { options } = linux({ 'etc/other.service': plugin('/srv/panel') }, '/srv/panel', 'disabled')
    expect(bootFindings(await readBootEntries(options), { platform: 'linux', name: options.name, container: null, lingers: true, panelRunning: true })).toMatchObject([{ status: 'warning', fix: 'systemctl enable other' }])
  })

  it('accepts a file of our own name that something else wrote for this home', async () => {
    const { options } = linux({ 'etc/home-hosted-ab.service': plugin('/srv/panel') }, '/srv/panel')
    expect(await readBootEntries(options)).toMatchObject([{ state: 'enabled' }])
  })

  it.each([
    ['another home', plugin('/srv/panel2')],
    ['a home below this one', plugin('/srv/panel/inner')],
    ['another command', plugin('/srv/panel', 'backup create')],
    ['a comment', `# ${plugin('/srv/panel').split('\n')[2]}\n[Service]\nExecStart=/bin/true\n`],
  ])('ignores a unit with %s', async (_what, text) => {
    expect(await readBootEntries(linux({ 'etc/a.service': text }, '/srv/panel').options)).toEqual([])
  })

  it('reads the escaping of every format', async () => {
    expect(await findBootEntries(linux({ 'etc/a.service': systemdUnit(spec) }, home).options)).toHaveLength(1)
    const root = folder({ 'a.plist': launchdPlist(spec) })
    expect(await findBootEntries({ platform: 'darwin', home, dir: scope => scope === 'user' ? root : path.join(root, 'none'), run: answering(line => line === 'launchctl list dev.x' ? '' : null) })).toMatchObject([{ name: 'dev.x', state: 'enabled' }])
  })

  it('finds a desktop autostart entry unless it is switched off, and warns that it needs a login', async () => {
    const entry = '[Desktop Entry]\nExec=/p/hh up --home /srv/panel\n'
    expect(await readBootEntries(linux({ 'config/autostart/a.desktop': entry }, '/srv/panel').options)).toMatchObject([{ scope: 'startup', state: 'enabled' }])
    expect(bootFindings([{ scope: 'startup', file: 'a', state: 'enabled' }], { platform: 'linux', name: 'x', container: null, lingers: true, panelRunning: true })).toMatchObject([{ status: 'warning' }])
    expect(await readBootEntries(linux({ 'config/autostart/a.desktop': `${entry}Hidden=true\n` }, '/srv/panel').options)).toEqual([])
  })

  it('finds Windows tasks and Run values, directly or through a script', async () => {
    const windowsHome = 'C:\\Users\\Jané Doe\\panel'
    const task = scheduledTaskXml({ ...spec, home: windowsHome }).replaceAll('\r\n', '\n')
    const script = 'C:\\Users\\Jane Doe\\AppData\\Local\\home-hosted\\hh.vbs'
    const search = (tasks: string, values: string, approved = '') => findBootEntries({
      platform: 'win32',
      home: windowsHome,
      dir: () => path.join(scratch, 'none'),
      run: answering(line => line.includes('StartupApproved') ? approved : line.startsWith('reg ') ? values : tasks),
      read: file => file === script ? `rc = sh.Run("""C:\\node.exe"" up --home ""c:\\users\\jan" & ChrW(&H00E9) & " doe\\panel"" --project ""C:\\p""", 0, True)` : '',
    })
    expect(await search(`<Tasks>\n<!-- \\Other -->\n${task.replaceAll('panel', 'else')}\n<!-- \\hh-boot -->\n${task}</Tasks>`, '')).toMatchObject([{ name: 'hh-boot', scope: 'system', state: 'enabled' }])
    expect(await search(`<!-- \\hh-boot -->\n${task.replace('<Enabled>true', '<Enabled>false')}`, '')).toMatchObject([{ state: 'disabled' }])
    const values = `\r\nHKEY_CURRENT_USER\\Run\r\n    Other App    REG_SZ    C:\\other.exe\r\n    home-hosted    REG_SZ    C:\\Windows\\System32\\wscript.exe //B //nologo "${script}"\r\n`
    expect(await search('', values, '    home-hosted    REG_BINARY    020000000000000000000000\r\n')).toMatchObject([{ scope: 'startup', state: 'enabled' }])
    expect(await search('', values, '    home-hosted    REG_BINARY    030000000000000000000000\r\n')).toEqual([])
  })
})
