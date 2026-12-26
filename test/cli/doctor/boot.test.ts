import type { BootEntry } from '#src/cli/boot-entries'
import type { ServiceRunner } from '#src/cli/service'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { bootFindings, parentFindings, readBootEntries } from '#src/cli/doctor/boot'
import { SERVICE_MARKER } from '#src/cli/service'

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-doctor-boot-'))
afterAll(() => fs.rmSync(scratch, { recursive: true, force: true }))

/** A systemd that answers `is-enabled` with `said`, recording what it was asked. */
function systemd(said: string): { run: ServiceRunner, asked: string[] } {
  const asked: string[] = []
  const run: ServiceRunner = (command, args) => {
    asked.push([command, ...args].join(' '))
    return { status: said === 'enabled' ? 0 : 1, stdout: args.includes('is-enabled') ? `${said}\n` : '', stderr: '' }
  }
  return { run, asked }
}

function unitDir(name: string, contents: string | null): string {
  const dir = path.join(scratch, name)
  fs.mkdirSync(dir, { recursive: true })
  if (contents !== null)
    fs.writeFileSync(path.join(dir, 'hh-x.service'), contents)
  return dir
}

function read(dir: string, run: ServiceRunner): Promise<BootEntry[]> {
  return readBootEntries({
    platform: 'linux',
    name: 'hh-x',
    home: '/srv/panel',
    dir: scope => scope === 'user' ? dir : path.join(scratch, 'none'),
    run,
    search: run,
  })
}

describe('the boot service check', () => {
  it('asks the manager nothing when there is no unit', async () => {
    const { run, asked } = systemd('enabled')
    expect(await read(unitDir('empty', null), run)).toEqual([])
    expect(asked).toEqual([])
  })

  it('reads whether an installed unit is enabled, with queries only', async () => {
    const dir = unitDir('ours', `# ${SERVICE_MARKER}\n`)
    const enabled = systemd('enabled')
    expect(await read(dir, enabled.run)).toMatchObject([{ scope: 'user', state: 'enabled' }])
    expect(await read(dir, systemd('disabled').run)).toMatchObject([{ state: 'disabled' }])
    expect(await read(dir, systemd('').run)).toMatchObject([{ state: 'unknown' }])
    expect(enabled.asked.length).toBeGreaterThan(0)
    expect(enabled.asked.filter(line => !/^systemctl (?:--user )?(?:show|is-enabled) /.test(line))).toEqual([])
  })

  it('leaves a unit it did not write alone', async () => {
    expect(await read(unitDir('theirs', '[Unit]\n'), systemd('enabled').run)).toMatchObject([{ state: 'foreign' }])
  })

  const options = { platform: 'linux' as const, name: 'hh-x', container: null, lingers: true, panelRunning: false }

  it('warns of a user unit that waits for a login', () => {
    const user: BootEntry = { scope: 'user', file: '/u', state: 'enabled' }
    expect(bootFindings([user], options)).toMatchObject([{ status: 'ok' }])
    expect(bootFindings([user], { ...options, lingers: false })).toMatchObject([{ status: 'warning', fix: 'loginctl enable-linger' }])
    expect(bootFindings([user, { ...user, scope: 'system' }], { ...options, lingers: false })).toMatchObject([{ status: 'ok' }])
  })

  it('passes a panel another one starts only when that one comes back', () => {
    const parent = { home: '/main', server: 'local', autostart: true }
    const [ok] = bootFindings([{ scope: 'system', file: 'u', state: 'enabled' }], options)
    expect(parentFindings(parent, [ok!])).toMatchObject([{ status: 'ok' }])
    expect(parentFindings(parent, bootFindings([], options))).toMatchObject([{ status: 'warning' }])
    expect(parentFindings({ ...parent, autostart: false }, [ok!])).toMatchObject([{ status: 'warning' }])
  })

  it('warns with no unit, naming `down` first while the panel runs', () => {
    const [found] = bootFindings([], options)
    expect(found).toMatchObject({ status: 'warning' })
    expect(found!.fix).not.toContain(' down')
    expect(bootFindings([], { ...options, panelRunning: true })[0]!.fix).toMatch(/ down, then .* service install .* up brings/)
    expect(bootFindings([], { ...options, platform: 'win32', panelRunning: true })[0]!.fix).toMatch(/service install --startup$/)
    expect(bootFindings([], { ...options, container: 'Docker' })).toMatchObject([{ status: 'unchecked' }])
  })

  it('passes an enabled unit and says how to enable a disabled one', () => {
    expect(bootFindings([{ scope: 'user', file: 'u', state: 'enabled' }], options)).toMatchObject([{ status: 'ok' }])
    expect(bootFindings([{ scope: 'user', file: 'u', state: 'disabled' }], options)).toMatchObject([{ status: 'warning', fix: 'systemctl --user enable hh-x' }])
  })
})
