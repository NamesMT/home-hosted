import fs from 'node:fs'
import path from 'node:path'
import { describe, expect } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { cliTest as it } from '../support/cli-case'

/** Every command that opens a workspace with no panel running refuses the same things in the same words. */

const PM2 = { apps: [{ name: 'one', script: 'one.js' }, { name: 'two', script: 'two.js' }] }

function commands(home: string): Record<string, string[]> {
  const file = path.join(home, 'ecosystem.json')
  fs.writeFileSync(file, JSON.stringify(PM2))
  return {
    'show': ['show', 'web'],
    'edit': ['edit', 'web', '--set', 'port=4001'],
    'deploy': ['deploy', 'web'],
    'secret ls': ['secret', 'ls', 'web'],
    'import': ['import', 'pm2', file, '--confirm'],
  }
}

function writeWorkspace(home: string, id: string, config: unknown): string {
  const dir = path.join(home, '.hh', id)
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'servers.config.json')
  fs.writeFileSync(file, typeof config === 'string' ? config : JSON.stringify(config))
  return file
}

function declared(marker?: string): unknown {
  return {
    meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
    servers: [{ id: 'web', command: 'node', ...(marker === undefined ? {} : { deploy: { steps: [{ command: process.execPath, args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(marker)}, "")`] }], restart: false } }) }],
  }
}

function registry(home: string, text = JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }, { id: 'media', label: 'Media' }] })): string {
  fs.mkdirSync(path.join(home, '.hh'), { recursive: true })
  const file = path.join(home, '.hh', 'workspaces.json')
  fs.writeFileSync(file, text)
  return file
}

function files(dir: string): string[] {
  return (fs.readdirSync(dir, { recursive: true }) as string[]).sort()
}

describe.concurrent('a workspace opened with no panel running', () => {
  it('is refused when the registry does not declare it, even with its files still on disk', async ({ home, runCli }) => {
    registry(home)
    const marker = path.join(home, 'deployed')
    writeWorkspace(home, 'default', declared())
    writeWorkspace(home, 'removed', declared(marker))
    const runs = await Promise.all(Object.entries(commands(home)).map(async ([name, argv]) => [name, await runCli([...argv, '-w', 'removed'])] as const))
    for (const [name, run] of runs) {
      expect(run.status, name).toBe(1)
      expect(run.output, name).toContain('unknown workspace "removed" (known: default, media)')
    }
    expect(fs.existsSync(marker), 'a removed workspace must not be deployed').toBe(false)
  })

  it('is refused in the same words when its config or the registry cannot be read', async ({ home, runCli }) => {
    registry(home)
    const config = writeWorkspace(home, 'default', '{ truncated')
    for (const [name, run] of await Promise.all(Object.entries(commands(home)).map(async ([name, argv]) => [name, await runCli(argv)] as const))) {
      expect(run.status, name).toBe(1)
      expect(run.output, name).toContain(`cannot use ${config}: `)
    }
    expect(fs.readFileSync(config, 'utf8')).toBe('{ truncated')

    writeWorkspace(home, 'default', declared())
    const list = registry(home, '{ truncated')
    for (const [name, run] of await Promise.all(Object.entries(commands(home)).map(async ([name, argv]) => [name, await runCli(argv)] as const))) {
      expect(run.status, name).toBe(1)
      expect(run.output, name).toContain(`cannot read ${list}: `)
    }
  })

  it('fails each entry of an import by itself', async ({ home, runCli }) => {
    registry(home)
    writeWorkspace(home, 'default', { meta: { writtenBy: 'test', schema: CONFIG_SCHEMA }, servers: [{ id: 'one', command: 'node' }] })
    const run = await runCli(commands(home).import!)
    expect(run.status).toBe(1)
    expect(run.stdout).toMatch(/added two/)
    expect(run.stdout).toMatch(/failed one: .*already exists/)

    const refused = await runCli([...commands(home).import!, '-w', 'typo'])
    expect(refused.stdout.match(/failed (?:one|two): unknown workspace "typo"/g)).toHaveLength(2)
  })

  it('is not written by a read', async ({ home, runCli }) => {
    registry(home)
    commands(home)
    const before = files(home)
    for (const argv of [['show', 'web'], ['deploy', 'web'], ['secret', 'ls', 'web']]) {
      const run = await runCli([...argv, '-w', 'media'])
      expect(run.output, argv.join(' ')).toContain('unknown server')
    }
    expect(files(home)).toEqual(before)
  })
})
