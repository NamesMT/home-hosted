import { Buffer } from 'node:buffer'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { root, smokeHome, smokeRunner } from '../support/cli-smoke'

const home = smokeHome()
const runCli = smokeRunner(home)

describe('cli smoke', () => {
  it('--help exits 0 and still lists every command and curated flag', () => {
    const help = runCli(['--help'])
    expect(help.status, help.stderr).toBe(0)

    for (const command of ['up', 'down', 'restart', 'status', 'logs', 'start', 'stop', 'account', 'migrate', 'init', 'ui-switch', 'ui-revert'])
      expect(help.stdout, command).toContain(command)

    for (const flag of ['--port', '--host', '--open', '--no-autostart', '--foreground', '--print-config', '--home', '--project'])
      expect(help.stdout, flag).toContain(flag)

    expect(help.stdout).toContain('Options for up')
    expect(help.stdout).toContain('Environment')
    for (const section of ['Options for logs', 'Options for usage', 'Arguments for backup', 'Options for setup-temp', 'Options for ui-update', 'Options for restart'])
      expect(help.stdout, section).toContain(section)
    for (const text of ['--free-port', 'HHOSTED_MIGRATE', 'HHOSTED_DDNS_SECRET', 'HHOSTED_CLIENT', 'saved to settings.json', 'Kill what holds port N', '- blocks all'])
      expect(help.stdout, text).toContain(text)
    expect(help.stdout).not.toContain('\x1B[')
  })

  /** `main()` answers `--help` before citty runs, so a module's own `meta.description` is unreachable and drifts. */
  it('keeps each command description in one place, not two', () => {
    const dir = path.join(root, 'src', 'cli')
    const offenders = fs.readdirSync(dir)
      .filter(name => name.endsWith('.ts'))
      // Exempt: `nanny` is dispatched before the curated help surface, so citty really reads its description.
      .filter(name => name !== 'nanny.ts')
      // Stop at the `meta` object's own closing brace; a fixed look-ahead reaches into `args:` descriptions.
      .filter(name => /meta:\s*\{[^{}]*description:/.test(fs.readFileSync(path.join(dir, name), 'utf8')))
    expect(offenders, 'the summary lives in cli.ts; a module copy is unreachable and drifts').toEqual([])
  })

  it('scopes `--help` to the command it follows', () => {
    const up = runCli(['up', '--help'])
    expect(up.status, up.stderr).toBe(0)
    expect(up.stdout).toContain('home-hosted up [options]')
    expect(up.stdout).toContain('--port')
    expect(up.stdout).toContain('--foreground')
    expect(up.stdout).not.toContain('--config')
    expect(up.stdout).not.toContain('--pm')
    expect(up.stdout).not.toContain('--generate')
    expect(up.stdout).not.toContain('Alias')

    const status = runCli(['status', '--help'])
    expect(status.status, status.stderr).toBe(0)
    expect(status.stdout).toContain('--json')
    expect(status.stdout).not.toContain('--foreground')

    const uiSwitch = runCli(['ui-switch', '-h'])
    expect(uiSwitch.status, uiSwitch.stderr).toBe(0)
    expect(uiSwitch.stdout).toContain('--asset')
    expect(uiSwitch.stdout).not.toContain('--pm')

    const start = runCli(['start', '--help'])
    expect(start.status, start.stderr).toBe(0)
    expect(start.stdout).toContain('home-hosted start <id>')
    expect(start.stdout).toContain('<id>')
    expect(start.stdout).not.toContain('--foreground')

    const down = runCli(['down', '--help'])
    expect(down.status, down.stderr).toBe(0)
    expect(down.stdout).toContain('--with-persistent')
    expect(down.stdout).not.toContain('--port')

    const revert = runCli(['ui-revert', '--help'])
    expect(revert.status, revert.stderr).toBe(0)
    expect(revert.stdout).toContain('no options')
    expect(revert.stdout).not.toContain('--asset')
  })

  it('answers `help <command>` and `<command> help` like `<command> --help`', () => {
    const flag = runCli(['up', '--help'])
    for (const argv of [['help', 'up'], ['up', 'help']]) {
      const result = runCli(argv)
      expect(result.status, `${argv.join(' ')}\n${result.stderr}`).toBe(0)
      expect(result.stdout, argv.join(' ')).toBe(flag.stdout)
    }
  })

  /** Read from the CLI's output, not its source: a `Record<string, string>` makes a stray or missing key legal. */
  it('lists every command in the reference, with a summary and not "undefined"', () => {
    const help = runCli(['--help'])
    expect(help.status, help.stderr).toBe(0)
    const listed = help.stdout.split('\n').filter(line => line.startsWith('  home-hosted '))
    const names = listed.map(line => line.trim().slice('home-hosted '.length).split(/[\s[]/)[0]!)

    // `nanny` is the hidden command the panel spawns; everything a person can type belongs here.
    for (const command of ['up', 'down', 'restart', 'status', 'logs', 'usage', 'backup', 'start', 'stop', 'free-port', 'account', 'setup-temp', 'migrate', 'init', 'ui-switch', 'ui-update', 'ui-revert', 'service', 'add', 'ls', 'secret', 'import', 'deploy', 'job'])
      expect(names, `the reference must list \`${command}\``).toContain(command)

    expect(help.stdout).not.toContain('undefined')
    expect(names).not.toContain('run')
  })

  /** `commandHelp` returns the whole reference for a name it has no synopsis of, so a fallthrough is silent. */
  it('scopes `--help` for every command, rather than falling through to the full reference', () => {
    for (const command of ['job', 'deploy', 'secret', 'backup', 'account', 'migrate', 'add', 'ls', 'import', 'usage', 'logs']) {
      const result = runCli([command, '--help'])
      expect(result.status, `${command}\n${result.stderr}`).toBe(0)
      expect(result.stdout, `${command} must show its own synopsis`).toContain(`home-hosted ${command}`)
      expect(result.stdout, `${command} must not print the whole reference`).not.toContain('home-hosted free-port')
    }
  })

  it('offers --with-persistent on both commands that take it', () => {
    for (const name of ['down', 'restart']) {
      const text = runCli([name, '--help'])
      expect(text.status, name).toBe(0)
      expect(text.stdout, name).toContain('--with-persistent')
    }
    expect(runCli(['up', '--help']).stdout).not.toContain('--with-persistent')
  })

  it('refuses a flag the command no longer takes, rather than ignoring it', () => {
    for (const argv of [['up', '--config', 'pinned.json'], ['up', '-c', 'pinned.json'], ['migrate', '-c', 'pinned.json']]) {
      const result = runCli(argv)
      expect(result.status, argv.join(' ')).toBe(1)
      expect(result.stderr, argv.join(' ')).toContain('Unknown option')
    }
  })

  it('refuses any flag or stray word on a command that takes no options', () => {
    for (const argv of [['ui-revert', '--dry-run'], ['ui-revert', '--bogus'], ['ui-revert', 'nonsense']]) {
      const result = runCli(argv)
      expect(result.status, argv.join(' ')).toBe(1)
      expect(result.stderr, argv.join(' ')).toMatch(/Unknown option|Unexpected argument/)
    }
    const plain = runCli(['ui-revert'])
    expect(plain.status, plain.stderr).toBe(0)
  })

  it('an unknown command exits 1 with a pointer to --help, not the whole reference', () => {
    const result = runCli(['nonsense'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('unknown command: nonsense')
    expect(result.stderr).toContain('`home-hosted --help` lists commands')
    expect(result.stderr).not.toContain('home-hosted — a control panel')
    expect(result.stderr.split('\n').length, 'a few lines, not the reference').toBeLessThan(5)
  })

  it('an unknown subcommand names its group, without escape codes', () => {
    const result = runCli(['account', 'bogus'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('unknown account command: bogus')
    expect(result.stderr).not.toContain('\u001B')
  })

  it('shows the Everywhere/Alias/Environment trailer only on the global help', () => {
    const up = runCli(['up', '--help']).stdout
    expect(up).not.toContain('Environment')
    expect(up).toContain('`home-hosted --help` lists every command')
    const all = runCli(['--help']).stdout
    expect(all).toContain('Environment')
    expect(all).toContain('Alias')
  })

  it('sends a script that still calls `token` to `account`', () => {
    const gone = runCli(['token', 'create', '--name', 'monitor', '--scope', 'read'])
    expect(gone.status).toBe(1)
    expect(gone.stderr).toContain('account create <id> --scope read')
  })

  it('lists the flags each command really takes', () => {
    const wanted: Array<[string, string[]]> = [
      ['service', ['--startup']],
      ['account', ['--label', '--json', 'enable-auth']],
      ['add', ['--secret-env']],
      ['import', ['--env', '--id', '--json']],
    ]
    for (const [command, flags] of wanted) {
      const help = runCli([command, '--help']).stdout
      for (const flag of flags)
        expect(help, `${command} --help names ${flag}`).toContain(flag)
    }
  })

  it('suggests the closest command when one is misspelled', () => {
    const typo = runCli(['restar'])
    expect(typo.status, typo.stderr).toBe(1)
    expect(typo.stderr).toContain('unknown command: restar')
    expect(typo.stderr, 'a one-edit typo names the command it meant').toContain('did you mean `restart`')

    expect(runCli(['stats']).stderr).toContain('did you mean `status`')

    const far = runCli(['zebra'])
    expect(far.stderr).toContain('unknown command: zebra')
    expect(far.stderr, 'an unrelated word must not be given a wrong suggestion').not.toContain('did you mean')
  })

  it('start/stop name the missing piece instead of failing obscurely', () => {
    const noId = runCli(['start'])
    expect(noId.status, noId.stderr).toBe(1)
    expect(noId.stderr).toContain('needs a server id')

    const noPanel = runCli(['stop', 'web'])
    expect(noPanel.status, noPanel.stderr).toBe(1)
    expect(noPanel.stderr).toContain('home-hosted is not running')
  })

  it('--version prints the package version', () => {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }
    const result = runCli(['--version'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.trim()).toBe(manifest.version)
  })
})

describe('print-config reads hand-edited files', () => {
  it('reports settings an editor saved with a byte-order mark', () => {
    const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-print-config-'))
    const dir = path.join(home, '.hh')
    try {
      fs.mkdirSync(path.join(dir, 'default', '.state'), { recursive: true })
      fs.writeFileSync(path.join(dir, 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }))
      fs.writeFileSync(
        path.join(dir, 'default', 'settings.json'),
        Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from(JSON.stringify({ logs: { keep: 3 } }))]),
      )

      const printed = smokeRunner(home)(['up', '--print-config'])
      const config = JSON.parse(printed.stdout) as { workspaces: Array<{ settings: { logs?: { keep?: number } } | null }> }
      expect(config.workspaces[0]!.settings, 'a BOM must not read as "no settings"').not.toBeNull()
      expect(config.workspaces[0]!.settings!.logs?.keep).toBe(3)
    }
    finally {
      fs.rmSync(home, { recursive: true, force: true })
    }
  })
})
