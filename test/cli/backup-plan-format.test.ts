import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runCli } from '../support/run-cli'

const dirs: string[] = []

afterAll(() => {
  for (const dir of dirs.splice(0))
    fs.rmSync(dir, { recursive: true, force: true })
})

function makeHome(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-plan-'))
  dirs.push(home)
  const hh = path.join(home, '.hh')
  fs.mkdirSync(path.join(hh, 'default'), { recursive: true })
  fs.writeFileSync(path.join(hh, 'settings.json'), '{"meta":{"writtenBy":"test","schema":2},"control":{}}\n')
  fs.writeFileSync(path.join(hh, 'workspaces.json'), '{"workspaces":[{"id":"default","label":"default"}]}\n')
  fs.writeFileSync(path.join(hh, 'default', 'settings.json'), '{"meta":{"writtenBy":"test","schema":2}}\n')
  const data = path.join(home, 'data')
  fs.mkdirSync(data, { recursive: true })
  fs.writeFileSync(path.join(data, 'f.txt'), 'x')
  fs.writeFileSync(path.join(hh, 'default', 'servers.config.json'), `${JSON.stringify({
    meta: { writtenBy: 'test', schema: 2 },
    servers: [{ id: 'db', command: 'node', backupPaths: [data] }],
  })}\n`)
  return home
}

function cli(home: string, args: string[]): string {
  const result = runCli(args, { home, env: { NO_COLOR: '1' } })
  return result.status === 0 ? result.stdout : result.output
}

describe('the plan tree', () => {
  it('shows a root row per scope, the entry, then its leaves', () => {
    const home = makeHome()
    const out = cli(home, ['backup', 'create', '--all'])

    expect(out).toMatch(/^ {2}global$/m)
    expect(out).toMatch(/^ {2}workspace$/m)
    expect(out).toMatch(/^ {4}- global:settings {2}Global settings$/m)
    expect(out).toMatch(/^ {4}- workspace:default(?: {2}\S.*)?$/m)
    expect(out).toMatch(/^ {6}- workspace:default:servers {2}Servers$/m)
    expect(out).toMatch(/^ {4}- global:secrets {2}Global secrets \(accounts, API tokens\)/m)
    // The pre-0.14 single-credential slots are noise while empty.
    expect(out).not.toMatch(/global:secrets:(?:password|apiToken)/)
  }, 60_000)

  it('prints the same shape for a restore plan', () => {
    const home = makeHome()
    cli(home, ['backup', 'create', '--all', '--confirm'])
    const archive = fs.readdirSync(path.join(home, '.hh', '.backups')).find(name => name.endsWith('.zip'))!

    const out = cli(home, ['backup', 'restore', archive, '--all'])
    expect(out).toMatch(/^ {2}global$/m)
    expect(out).toMatch(/^ {2}workspace$/m)
    expect(out).toMatch(/^ {4}- workspace:default(?: {2}\S.*)?$/m)
    expect(out).toMatch(/^ {6}- workspace:default:servers(?: {2}\S.*)?$/m)
  }, 60_000)
})

describe('a mistyped id', () => {
  it('is refused on --include and on --exclude, naming the id', async () => {
    const home = makeHome()

    const excluded = await cli(home, ['backup', 'create', '--all', '--exclude', 'global:secret'])
    expect(excluded).toContain('global:secret')
    expect(excluded).toContain('not in this plan')

    const included = await cli(home, ['backup', 'create', '--include', 'workspace:ghost'])
    expect(included).toContain('workspace:ghost')
    expect(included).toContain('not in this plan')
  }, 60_000)
})
