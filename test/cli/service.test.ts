import type { ServiceRunner, ServiceSpec } from '#src/cli/service'
import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { detectContainer, isServiceOurs, launchdPlist, managerCommands, renderService, runService, scheduledTaskXml, serviceDir, serviceEntry, servicePath, serviceUser, startupCmd, startupCommandLine, systemdUnit, windowsArg } from '#src/cli/service'
import { runCli } from '../support/run-cli'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function scratch(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-service-'))
  dirs.push(dir)
  return dir
}

const spec: ServiceSpec = {
  node: '/home/me/.nvm/versions/node/v24.1.0/bin/node',
  entry: ['/home/me/.nvm/versions/node/v24.1.0/lib/node_modules/home-hosted/dist/cli.js'],
  home: '/home/me/my servers/state',
  project: '/home/me/my servers',
  pathEnv: '/home/me/.nvm/versions/node/v24.1.0/bin:/usr/bin',
  logFile: '/home/me/my servers/state/.hh/.logs/home-hosted.log',
  scope: 'user',
  user: 'me',
  name: 'home-hosted',
}

it('keeps the discovery directory in boot environments', () => {
  const custom = { ...spec, discoveryDir: '/home/me/a & b' }
  expect(systemdUnit(custom)).toContain('HHOSTED_DISCOVERY_DIR=/home/me/a & b')
  expect(launchdPlist(custom)).toContain('<string>/home/me/a &amp; b</string>')
})

describe('the installed CLI path', () => {
  it('follows an upgraded workspace link after the old store directory is removed', () => {
    const root = scratch()
    const link = path.join(root, 'node_modules', 'home-hosted')
    const project = path.join(root, 'packages', 'app')
    fs.mkdirSync(project, { recursive: true })
    function install(version: string): string {
      const target = path.join(root, 'node_modules', '.pnpm', version, 'node_modules', 'home-hosted')
      fs.mkdirSync(path.join(target, 'dist'), { recursive: true })
      fs.writeFileSync(path.join(target, 'dist', 'cli.js'), version)
      fs.symlinkSync(target, link, 'junction')
      return path.join(target, 'dist', 'cli.js')
    }

    const first = install('v1')
    const saved = serviceEntry(first, project)
    expect(saved).toBe(path.join(link, 'dist', 'cli.js'))
    fs.unlinkSync(link)
    fs.rmSync(path.join(root, 'node_modules', '.pnpm', 'v1'), { recursive: true })
    install('v2')
    expect(fs.readFileSync(saved, 'utf8')).toBe('v2')
  })

  it('keeps a global CLI even when the project has its own copy', () => {
    const root = scratch()
    const global = path.join(root, 'global', 'dist', 'cli.js')
    const local = path.join(root, 'node_modules', 'home-hosted', 'dist', 'cli.js')
    for (const file of [global, local]) {
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '')
    }
    expect(serviceEntry(global, root)).toBe(global)
  })
})

describe('the systemd unit', () => {
  const unit = systemdUnit(spec)

  it('signals only the panel on stop, and restarts only a failure', () => {
    expect(unit).toContain('KillMode=process')
    expect(unit).toContain('Restart=on-failure')
    expect(unit).not.toContain('Restart=always')
  })

  it('runs the absolute node and entry, with the home and project, in the foreground', () => {
    expect(unit).toContain('ExecStart=/home/me/.nvm/versions/node/v24.1.0/bin/node /home/me/.nvm/versions/node/v24.1.0/lib/node_modules/home-hosted/dist/cli.js --home "/home/me/my servers/state" --project "/home/me/my servers" up --foreground')
    expect(unit).toContain('Environment="HHOSTED_HOME=/home/me/my servers/state"')
    expect(unit).toContain('Environment=PATH=/home/me/.nvm/versions/node/v24.1.0/bin:/usr/bin')
    expect(unit).toContain('WorkingDirectory="/home/me/my servers"')
  })

  it('is a default.target user unit, or a multi-user system unit with a User', () => {
    expect(unit).toContain('WantedBy=default.target')
    expect(unit).not.toContain('User=')
    const system = systemdUnit({ ...spec, scope: 'system' })
    expect(system).toContain('WantedBy=multi-user.target')
    expect(system).toContain('User=me')
  })

  it('escapes what systemd would expand', () => {
    expect(systemdUnit({ ...spec, home: '/srv/50%$off' })).toContain('/srv/50%%$$off')
  })
})

describe('the launchd plist', () => {
  const plist = launchdPlist(spec)

  it('keeps the panel\'s children alive on stop and restarts only a failure', () => {
    expect(plist).toMatch(/<key>AbandonProcessGroup<\/key>\s*<true\/>/)
    expect(plist).toMatch(/<key>SuccessfulExit<\/key>\s*<false\/>/)
    expect(plist).toContain('<string>dev.home-hosted</string>')
  })

  it('carries the argv, the PATH and the home', () => {
    expect(plist).toContain(`<string>${spec.node}</string>`)
    expect(plist).toContain('<string>--foreground</string>')
    expect(plist).toContain(`<string>${spec.pathEnv}</string>`)
    expect(plist).toContain('<key>HHOSTED_HOME</key>')
  })
})

describe('the Task Scheduler task', () => {
  it('starts at logon for a user, at boot as SYSTEM for the machine', () => {
    const user = scheduledTaskXml({ ...spec, node: 'C:\\Program Files\\nodejs\\node.exe', entry: ['C:\\hh\\dist\\cli.js'], home: 'C:\\Users\\me\\hh state', project: 'C:\\Users\\me' })
    expect(user).toContain('<LogonTrigger>')
    expect(user).toContain('<Command>C:\\Program Files\\nodejs\\node.exe</Command>')
    expect(user).toContain('<Arguments>C:\\hh\\dist\\cli.js --home &quot;C:\\Users\\me\\hh state&quot; --project C:\\Users\\me up --foreground</Arguments>')
    const system = scheduledTaskXml({ ...spec, scope: 'system' })
    expect(system).toContain('<BootTrigger>')
    expect(system).toContain('<UserId>S-1-5-18</UserId>')
  })

  it('is written as UTF-16 with a BOM, the encoding its declaration names', () => {
    const rendered = renderService('win32', spec)
    expect(rendered.bytes.subarray(0, 2)).toEqual(Buffer.from([0xFF, 0xFE]))
    expect(rendered.fileName).toBe('home-hosted.xml')
  })
})

describe('the PATH a unit runs under', () => {
  it.runIf(process.platform !== 'win32')('puts this node first and drops the fnm per-shell directories', () => {
    expect(servicePath('/home/me/.local/state/fnm_multishells/123_456/bin:/usr/bin:/home/me/.fnm/v24/bin', '/home/me/.fnm/v24/bin/node'))
      .toBe('/home/me/.fnm/v24/bin:/usr/bin')
  })
})

describe('where each unit goes', () => {
  const context = { homedir: '/home/me', env: {}, hhDir: '/home/me/.home-hosted/.hh' }
  it('follows each manager', () => {
    expect(serviceDir('linux', 'user', context)).toBe(path.join('/home/me', '.config', 'systemd', 'user'))
    expect(serviceDir('linux', 'user', { ...context, env: { XDG_CONFIG_HOME: '/cfg' } })).toBe(path.join('/cfg', 'systemd', 'user'))
    expect(serviceDir('linux', 'system', context)).toBe('/etc/systemd/system')
    expect(serviceDir('darwin', 'user', context)).toBe(path.join('/home/me', 'Library', 'LaunchAgents'))
    expect(serviceDir('win32', 'user', context)).toBe(path.join(context.hhDir, '.service'))
  })
})

describe('installing', () => {
  function recorder(): { run: ServiceRunner, calls: string[] } {
    const calls: string[] = []
    return { calls, run: (command, args) => {
      calls.push([command, ...args].join(' '))
      return { status: 0, stdout: 'active', stderr: '' }
    } }
  }

  it('writes the unit into the directory it is given and runs the manager there', async () => {
    const dir = scratch()
    const { run, calls } = recorder()
    let printed = ''
    await runService({ action: 'install', scope: 'user', print: false, platform: 'linux', targetDir: dir, run, spec, out: (text) => { printed += text } }, 'unused')

    expect(fs.readFileSync(path.join(dir, 'home-hosted.service'), 'utf8')).toBe(systemdUnit(spec))
    expect(calls).toEqual(['systemctl --user daemon-reload', 'systemctl --user enable --now home-hosted.service'])
    expect(printed).toContain('loginctl enable-linger me')
  })

  /** What each manager reports: the user one has a same-named unit of somebody else's, the system one has ours. */
  function twoManagers(dir: string): { run: ServiceRunner, calls: string[] } {
    const foreign = path.join(scratch(), 'home-hosted.service')
    fs.writeFileSync(foreign, '[Unit]\nDescription=somebody elses panel\n')
    const calls: string[] = []
    return { calls, run: (command, args) => {
      calls.push([command, ...args].join(' '))
      if (!args.includes('show'))
        return { status: 0, stdout: 'active', stderr: '' }
      return { status: 0, stdout: `FragmentPath=${args.includes('--user') ? foreign : path.join(dir, 'home-hosted.service')}\n`, stderr: '' }
    } }
  }

  it.each(['status', 'uninstall'] as const)('asks the system manager about a --system unit on %s, never the user one', async (action) => {
    const dir = scratch()
    const file = path.join(dir, 'home-hosted.service')
    const system: ServiceSpec = { ...spec, scope: 'system' }
    fs.writeFileSync(file, systemdUnit(system))
    const { run, calls } = twoManagers(dir)
    let printed = ''
    await runService({ action, scope: 'system', print: false, platform: 'linux', container: null, targetDir: dir, run, spec: system, out: (text) => { printed += text } }, 'unused')

    expect(printed).toContain(`${action === 'status' ? 'installed' : 'removed'} ${file}`)
    expect(calls.filter(call => call.includes('--user'))).toEqual([])
  })

  it('still sees a user unit that shadows ours', async () => {
    const dir = scratch()
    fs.writeFileSync(path.join(dir, 'home-hosted.service'), systemdUnit(spec))
    let printed = ''
    await runService({ action: 'status', scope: 'user', print: false, platform: 'linux', container: null, targetDir: dir, run: twoManagers(dir).run, spec, out: (text) => { printed += text } }, 'unused')
    expect(printed).toContain('was not written by this command')
    process.exitCode = undefined
  })

  it('says on status that it runs inside a container, installed or not', async () => {
    const dir = scratch()
    const status = async (container: string | null): Promise<string> => {
      let printed = ''
      await runService({ action: 'status', scope: 'user', print: false, platform: 'linux', container, targetDir: dir, run: recorder().run, spec, out: (text) => { printed += text } }, 'unused')
      return printed
    }
    const missing = await status('Docker (/.dockerenv)')
    expect(missing).toContain('not installed')
    expect(missing).toContain('inside Docker (/.dockerenv)')
    expect(missing).toContain('--restart unless-stopped')
    expect(missing, 'install refuses here, so it is not the hint').not.toContain('service install')

    fs.writeFileSync(path.join(dir, 'home-hosted.service'), systemdUnit(spec))
    expect(await status('Docker (/.dockerenv)')).toContain('inside Docker (/.dockerenv)')
    expect(await status(null)).not.toContain('inside')
    process.exitCode = undefined
  })

  it('prints without writing or running anything with --print', async () => {
    const dir = scratch()
    const { run, calls } = recorder()
    let printed = ''
    await runService({ action: 'install', scope: 'user', print: true, platform: 'darwin', targetDir: dir, run, spec, out: (text) => { printed += text } }, 'unused')
    expect(printed).toBe(launchdPlist(spec))
    expect(calls).toEqual([])
    expect(fs.readdirSync(dir)).toEqual([])
  })

  it('refuses to install beside a running panel, which the service could only fail against', async () => {
    const dir = scratch()
    const { run, calls } = recorder()
    const { clearRuntime, writeRuntime } = await import('#src/helpers/daemon')
    const { dataRoot, daemonLogPath } = await import('#src/helpers/paths')
    const runtime = { version: '0.0.0', pid: process.pid, url: 'http://127.0.0.1:1', probeUrl: 'http://127.0.0.1:1', protocol: 'http' as const, port: 1, bindHost: '127.0.0.1', startedAt: Date.now(), projectDir: dir, dataRoot, configPath: '', logFile: daemonLogPath, token: 'x' }
    fs.mkdirSync(path.join(dataRoot, '.hh'), { recursive: true })
    writeRuntime(runtime)
    const exit = vi.spyOn(process, 'exit').mockImplementation(() => {
      throw new Error('refused')
    })
    const stderr = vi.spyOn(process.stderr, 'write').mockReturnValue(true)
    const install = (scope: 'user' | 'startup', platform: 'linux' | 'win32') =>
      runService({ action: 'install', scope, print: false, platform, container: null, targetDir: dir, run, spec: { ...spec, scope }, out: () => {} }, 'unused')
    try {
      await expect(install('user', 'linux')).rejects.toThrow('refused')
      expect(String(stderr.mock.calls[0]![0])).toMatch(/already running .* down` first/)
      expect(fs.readdirSync(dir)).toEqual([])
      expect(calls).toEqual([])
      // Nothing starts until the next logon, so there is nothing to collide with.
      await install('startup', 'win32')
      expect(fs.readdirSync(dir)).toEqual(['home-hosted.cmd'])
    }
    finally {
      exit.mockRestore()
      stderr.mockRestore()
      clearRuntime(runtime)
    }
  })

  it('names the manager commands for removal and status', () => {
    expect(managerCommands('linux', 'system', 'uninstall', '/x', 'home-hosted')).toEqual([['systemctl', ['disable', '--now', 'home-hosted.service']], ['systemctl', ['daemon-reload']]])
    expect(managerCommands('darwin', 'user', 'install', '/x.plist', 'home-hosted')).toEqual([['launchctl', ['load', '-w', '/x.plist']]])
    expect(managerCommands('win32', 'user', 'install', 'C:\\x.xml', 'home-hosted')[0]).toEqual(['schtasks', ['/Create', '/TN', 'home-hosted', '/XML', 'C:\\x.xml']])
  })

  // The `runIf(linux)` cases below drive the real CLI: only systemd's unit path follows
  // `XDG_CONFIG_HOME` into scratch; elsewhere the file would land in the real account.
  it.runIf(process.platform === 'linux')('refuses when it is already installed, before the manager is asked', () => {
    const home = scratch()
    const config = scratch()
    const env = { XDG_CONFIG_HOME: config, NO_COLOR: '1' }
    const status = runCli(['service', 'status'], { home, env })
    expect(status.status).toBe(1)
    const file = /not installed \(no (.+)\) —/.exec(status.stdout)?.[1]
    expect(file, status.stdout).toBeDefined()
    expect(file!.startsWith(config)).toBe(true)
    fs.mkdirSync(path.dirname(file!), { recursive: true })
    fs.writeFileSync(file!, '# edited by hand\n')

    const result = runCli(['service', 'install'], { home, env })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('already installed')
    expect(fs.readFileSync(file!, 'utf8')).toBe('# edited by hand\n')
  })

  it.runIf(process.platform === 'linux')('leaves a unit it did not write alone, and says so', () => {
    const home = scratch()
    const config = scratch()
    const env = { XDG_CONFIG_HOME: config, NO_COLOR: '1' }
    const named = runCli(['service', 'status'], { home, env })
    const file = /not installed \(no (.+)\) —/.exec(named.stdout)?.[1]
    expect(file, named.stdout).toBeDefined()
    fs.mkdirSync(path.dirname(file!), { recursive: true })
    fs.writeFileSync(file!, '[Unit]\nDescription=somebody elses panel\n[Service]\nExecStart=/bin/true\n')

    const status = runCli(['service', 'status'], { home, env })
    expect(status.status).toBe(1)
    expect(status.stdout).toContain('was not written by this command')
    expect(status.stdout, 'it must not claim to be installed').not.toContain(`installed ${file}`)

    const removed = runCli(['service', 'uninstall'], { home, env })
    expect(removed.status).toBe(1)
    expect(removed.stderr).toContain('refusing to remove it')
    expect(fs.existsSync(file!), 'the other person\'s unit survives').toBe(true)
  })

  it('tells a file it wrote from a foreign one, on every platform', () => {
    // Driven through the generators, not `--print`, which answers for the host platform (a plist on macOS).
    const unit = systemdUnit(spec)
    expect(isServiceOurs(unit, 'linux'), 'a unit we wrote is ours').toBe(true)
    expect(isServiceOurs('[Unit]\nDescription=somebody elses panel\n[Service]\nExecStart=/bin/true\n', 'linux'), 'an unmarked unit is not').toBe(false)

    const plist = launchdPlist(spec)
    expect(isServiceOurs(plist, 'darwin'), 'a plist we wrote is ours').toBe(true)
    expect(isServiceOurs('<?xml version="1.0"?>\n<plist version="1.0"><dict/></plist>', 'darwin'), 'an unmarked plist is not').toBe(false)

    const task = scheduledTaskXml(spec)
    expect(isServiceOurs(task, 'win32'), 'a task we wrote is ours').toBe(true)
    expect(isServiceOurs('<Task><RegistrationInfo><Description>home-hosted</Description></RegistrationInfo></Task>', 'win32'), 'a task without the marker is not').toBe(false)

    for (const platform of ['linux', 'darwin', 'win32'] as const)
      expect(isServiceOurs('', platform), `an empty file is not ours (${platform})`).toBe(false)
  })

  it.runIf(process.platform === 'linux')('recognises the unit it wrote, so the guard is not a blanket refusal', () => {
    const home = scratch()
    const config = scratch()
    const env = { XDG_CONFIG_HOME: config, NO_COLOR: '1' }
    const named = runCli(['service', 'status'], { home, env })
    const file = /not installed \(no (.+)\) —/.exec(named.stdout)?.[1]
    expect(file, named.stdout).toBeDefined()
    fs.mkdirSync(path.dirname(file!), { recursive: true })
    fs.writeFileSync(file!, runCli(['service', 'install', '--print'], { home, env }).stdout)

    const status = runCli(['service', 'status'], { home, env })
    expect(status.stdout, status.stderr).toContain('installed')
    expect(status.stdout).not.toContain('was not written by this command')
  })

  it.runIf(process.platform === 'linux')('refuses to install inside a container, naming the restart policy', () => {
    const home = scratch()
    const config = scratch()
    const env = { XDG_CONFIG_HOME: config, NO_COLOR: '1', container: 'docker' }

    const printed = runCli(['service', 'install', '--print'], { home, env })
    expect(printed.status, 'printing installs nothing, so it still works').toBe(0)
    expect(printed.stdout).toContain('[Unit]')

    const refused = runCli(['service', 'install'], { home, env })
    expect(refused.status).toBe(1)
    expect(refused.stderr).toContain('inside container environment')
    expect(refused.stderr).toContain('--restart unless-stopped')
    expect(fs.existsSync(path.join(config, 'systemd', 'user', 'home-hosted.service'))).toBe(false)
  })

  it('detects the container markers it claims, and says none on a plain host', () => {
    expect(detectContainer({ container: 'docker' })).toBe('container environment (container=docker)')
    expect(detectContainer({ container: '  ' })).toBeNull()
    // Inside CI this may be a real container, which is truthful either way, so the shape is asserted, not absence.
    const found = detectContainer({})
    expect(found === null || typeof found === 'string').toBe(true)
  })

  it('refuses a fact containing a control character, rather than rendering it', () => {
    const injected = { ...spec, home: '/h\nExecStartPre=/bin/evil' }
    expect(() => renderService('linux', injected)).toThrow(/control character/)
    expect(() => renderService('linux', injected)).toThrow(/home.*U\+000A/i)

    for (const platform of ['linux', 'darwin', 'win32'] as const) {
      expect(() => renderService(platform, { ...spec, project: '/p\r' }), `${platform} must refuse CR`).toThrow(/control character/)
      expect(() => renderService(platform, { ...spec, user: 'u\u0000' }), `${platform} must refuse NUL`).toThrow(/control character/)
    }

    expect(() => renderService('linux', { ...spec, home: '/h\twith tab' })).not.toThrow()
  })

  it('takes the elevating tool\'s login while it agrees with its uid', () => {
    const own = os.userInfo().username

    expect(serviceUser({ SUDO_USER: own })).toBe(own)
    expect(serviceUser({ PKEXEC_USER: own })).toBe(own)
    expect(serviceUser({})).toBe(own)

    // Windows has no `/etc/passwd` and macOS keeps accounts in Open Directory, so the uid half runs only on Linux.
    let passwd = ''
    try {
      passwd = fs.readFileSync('/etc/passwd', 'utf8')
    }
    catch {
      expect(process.platform, 'no passwd file means no local rows to check').toBe('win32')
      return
    }
    const line = passwd.split('\n').find(entry => entry.startsWith(`${own}:`))
    if (line === undefined) {
      expect(process.platform, 'no local row for this login means accounts live elsewhere').toBe('darwin')
      return
    }
    const ownUid = line.split(':')[2]!

    expect(serviceUser({ SUDO_USER: own, SUDO_UID: ownUid })).toBe(own)
    expect(serviceUser({ SUDO_USER: own === 'root' ? 'nobody' : 'root', SUDO_UID: ownUid })).toBe(own)
  })

  it('round-trips every word through the real CreateProcess rules', () => {
    const values = [
      'plain',
      'with space',
      'C:\\Program Files\\home-hosted',
      'a"b',
      'a\\"b',
      'a\\\\"b',
      'trailing\\',
      'trail\\\\',
      // A trailing backslash reaches the quoter only when the word also needs quoting, so these values contain spaces.
      'C:\\Program Files\\hh\\',
      'a b\\',
      'x y\\\\',
      'space then quote "',
      'ends with quote"',
      'quote at end"',
      '\\\"',
      'ünïcode 日本語',
      '-p',
      '{}',
      'a b c',
      '',
      'tab\there',
    ]
    for (const value of values) {
      const line = windowsArg(value)
      expect(createProcessArgv(line), `round-trip for ${JSON.stringify(value)} via ${JSON.stringify(line)}`).toEqual([value])
    }
    const words = ['C:\\Program Files\\node.exe', 'C:\\My App\\cli.js', '--home', 'C:\\Users\\A B\\.hh']
    expect(createProcessArgv(words.map(windowsArg).join(' '))).toEqual(words)
  })
})

/** An independent reading of the CRT/`CreateProcess` argv rules, not the writer's inverse, so the two cannot share a bug. */
function createProcessArgv(commandLine: string): string[] {
  const argv: string[] = []
  let index = 0
  while (index < commandLine.length) {
    while (index < commandLine.length && (commandLine[index] === ' ' || commandLine[index] === '\t'))
      index += 1
    if (index >= commandLine.length)
      break

    let word = ''
    let quoted = false
    while (index < commandLine.length) {
      const char = commandLine[index]!
      if (!quoted && (char === ' ' || char === '\t'))
        break
      if (char === '\\') {
        let backslashes = 0
        while (commandLine[index] === '\\') {
          backslashes += 1
          index += 1
        }
        if (commandLine[index] === '"') {
          word += '\\'.repeat(Math.floor(backslashes / 2))
          if (backslashes % 2 === 1)
            word += '"'
          else
            quoted = !quoted
          index += 1
          continue
        }
        word += '\\'.repeat(backslashes)
        continue
      }
      if (char === '"') {
        quoted = !quoted
        index += 1
        continue
      }
      word += char
      index += 1
    }
    argv.push(word)
  }
  return argv
}

describe('the Windows Startup-folder entry', () => {
  const startupSpec: ServiceSpec = { ...spec, scope: 'startup' }

  it('renders a .cmd that runs up, without --foreground', () => {
    const cmd = startupCmd(startupSpec)
    expect(cmd).toContain('rem Managed by home-hosted')
    expect(isServiceOurs(cmd, 'win32'), 'the marker makes it recognisable').toBe(true)
    expect(cmd).toContain(' up\r\n')
    expect(cmd).not.toContain('--foreground')
    expect(cmd).toContain('\r\n')
  })

  it('escapes what cmd.exe reads as syntax, and what it would expand', () => {
    const line = startupCommandLine({ ...spec, home: 'C:\\a&b', project: 'C:\\p%NAME%q' })
    expect(line).toContain('"C:\\a&b"')
    expect(line).toContain('%%NAME%%')
  })

  it('puts the .cmd in the per-user Startup folder, with Windows separators', () => {
    const dir = serviceDir('win32', 'startup', {
      homedir: 'C:\\Users\\u',
      env: { APPDATA: 'C:\\Users\\u\\AppData\\Roaming' },
      hhDir: 'x',
    })
    expect(dir).toBe('C:\\Users\\u\\AppData\\Roaming\\Microsoft\\Windows\\Start Menu\\Programs\\Startup')
    expect(dir).not.toContain('/')
  })

  it('asks no manager, because none registers or starts a Startup entry', () => {
    expect(managerCommands('win32', 'startup', 'install', 'C:\\x.cmd', 'hh')).toEqual([])
    expect(managerCommands('win32', 'startup', 'uninstall', 'C:\\x.cmd', 'hh')).toEqual([])
    expect(managerCommands('win32', 'startup', 'status', 'C:\\x.cmd', 'hh')).toEqual([])
  })

  it('renders the .cmd for the startup scope, and the task XML for the others', () => {
    expect(renderService('win32', startupSpec).fileName).toBe(`${spec.name}.cmd`)
    expect(renderService('win32', { ...spec, scope: 'user' }).fileName).toBe(`${spec.name}.xml`)
  })
})
