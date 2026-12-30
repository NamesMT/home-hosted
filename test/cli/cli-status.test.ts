import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { renderAgentSkill } from '#src/helpers/agent-skill'
import { smokeHome, smokeRunner } from '../support/cli-smoke'
import { testPort } from '../support/ports'

/** Share the panel across cases. The last case switches off authentication. */
const home = smokeHome('hh-status-')
const runCli = smokeRunner(home)

describe('status with no running panel', () => {
  it('tells a never-initialised directory what to do next', () => {
    const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-fresh-'))
    try {
      const focused = runCli(['status', '--home', empty, '--attention'])
      expect(focused.status).toBe(1)
      expect(JSON.parse(focused.stdout)).toMatchObject({ home: empty, running: false, inventoryAvailable: false })
      const result = runCli(['status', '--home', empty])
      expect(result.status, result.stderr).toBe(1)
      expect(result.stdout).toContain('home-hosted is not running')
      // `init` specifically: the other branch also offers `up`, so matching either proved nothing.
      expect(result.stdout, 'a fresh home must name `init`, not just the running state').toContain('init')
      expect(result.stdout, 'the hint must be runnable, not the installed-bin spelling').not.toContain('`home-hosted init`')
    }
    finally {
      fs.rmSync(empty, { recursive: true, force: true })
    }
  })
})

describe('status against a running panel', () => {
  let upOutput = ''
  const logsDir = path.join(home, '.hh', 'default', '.logs')

  beforeAll(async () => {
    // One declared server, never started, so `status` has a server line to place.
    const added = runCli(['add', 'web', '--home', home, '--', 'node', '-e', 'setInterval(()=>{},1000)'])
    expect(added.status, added.stderr).toBe(0)
    const started = runCli(['up', '--home', home, '--port', String(await testPort()), '--no-autostart'])
    expect(started.status, started.stderr).toBe(0)
    upOutput = started.stdout
  })
  afterAll(() => {
    runCli(['down', '--home', home])
  })

  it('reads a live panel without loading the configuration validator', () => {
    const guard = `import { registerHooks } from 'node:module'
      registerHooks({ resolve(id, ctx, next) {
        if (id === 'arktype') throw new Error('read-only CLI loaded ArkType')
        return next(id, ctx)
      } })`
    for (const args of [['ls'], ['usage'], ['status'], ['show', 'web'], ['job', 'ls']]) {
      const result = spawnSync(process.execPath, [
        '--import',
        'tsx',
        '--import',
        `data:text/javascript,${encodeURIComponent(guard)}`,
        'src/cli.ts',
        ...args,
        '--json',
        '--home',
        home,
      ], { encoding: 'utf8', timeout: 20_000 })
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(0)
      expect(JSON.parse(result.stdout)).toBeTypeOf('object')
    }
  })

  it('lists the live workspace without exposing the runtime record', () => {
    const { token } = JSON.parse(fs.readFileSync(path.join(home, '.hh', 'run.json'), 'utf8')) as { token: string }
    const result = runCli(['ls', '--home', home, '--json'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout.includes(token)).toBe(false)
    expect(JSON.parse(result.stdout)).toMatchObject({ panelRunning: true, workspace: 'default', servers: [{ id: 'web' }] })
  })

  it('prints every path it documents, aligned', () => {
    const result = runCli(['status', '--home', home])
    expect(result.status, result.stderr).toBe(0)

    expect(result.stdout).toContain(logsDir)
    expect(result.stdout).toContain(path.join(home, '.hh', '.logs', 'home-hosted.log'))

    // eslint-disable-next-line no-control-regex
    const plain = result.stdout.replace(/\u001B\[[0-9;]*m/g, '')
    const valueColumns = plain
      .split('\n')
      .map(line => /^ {2}\S+ +/.exec(line)?.[0].length)
      .filter((column): column is number => column !== undefined)
    expect(valueColumns.length, 'no label rows parsed from status').toBeGreaterThan(5)
    expect(new Set(valueColumns).size, `values start at columns ${[...new Set(valueColumns)].join(', ')}`).toBe(1)
  })

  it('lists the servers under `servers`, names the first-run login, and says the version once', () => {
    const lines = runCli(['status', '--home', home]).stdout.split('\n')
    const servers = lines.findIndex(line => /^ {2}servers +/.test(line))
    expect(servers, 'a servers row').toBeGreaterThan(-1)
    expect(lines[servers + 1], 'the server line follows its row').toMatch(/^ +web +stopped$/)
    expect(lines.filter(line => line.includes('version')), 'the header already names the version').toEqual([])
    expect(lines.some(line => /^ {2}internal /.test(line)), 'no unexplained internal row').toBe(false)
    expect(lines.join('\n')).toMatch(/^ {2}login +default \/ \S+/m)
  })

  it('has `up` print the id and secret the sign-in form asks for', () => {
    expect(upOutput).toMatch(/^sign in as default \/ \S+$/m)
    expect(upOutput).toContain('Global settings → Accounts')
    expect(upOutput).not.toMatch(/password|Authentication/)
  })

  it('sends no exitedCleanly while the panel runs', () => {
    const parsed = JSON.parse(runCli(['status', '--home', home, '--json']).stdout) as { running: boolean, exitedCleanly?: boolean, authRequired?: boolean }
    expect(parsed.authRequired).toBe(true)
    expect(parsed).toMatchObject({ inventory: { api: '/api/state', cliAccess: 'owner' } })
    expect(parsed.running).toBe(true)
    expect('exitedCleanly' in parsed, 'nothing has exited').toBe(false)
  })

  it('names the per-server log directory in text and in JSON', () => {
    const text = runCli(['status', '--home', home])
    expect(text.stdout).toContain(logsDir)

    const parsed = JSON.parse(runCli(['status', '--home', home, '--json']).stdout) as { logsDir?: string, logFile?: string }
    expect(parsed.logsDir).toBe(logsDir)
    expect(parsed.logFile).not.toBe(parsed.logsDir)
    expect(text.stdout).toContain(parsed.logFile!)
  })

  it('says so when the first-run secret is in use but no longer recorded', () => {
    const secrets = path.join(home, '.hh', '.control-secrets.json')
    const original = fs.readFileSync(secrets, 'utf8')
    try {
      const parsed = JSON.parse(original) as { accounts: Array<{ id: string, isDefault?: boolean, initial?: string }> }
      const boot = parsed.accounts.find(account => account.isDefault === true)
      expect(boot, 'the smoke panel must be on its first-run secret').toBeDefined()
      delete boot!.initial
      fs.writeFileSync(secrets, JSON.stringify(parsed), { mode: 0o600 })

      const result = runCli(['status', '--home', home])
      expect(result.stdout).toMatch(/secret +the first-run secret is in use but no longer recorded — run `.+ account reset`/)
    }
    finally {
      fs.writeFileSync(secrets, original, { mode: 0o600 })
    }
  })

  it('reports the installed UI in both outputs, and never the run.json token', () => {
    const text = runCli(['status', '--home', home])
    expect(text.stdout, 'the text form has a ui row').toMatch(/^ {2}ui +stock$/m)

    const jsonOut = runCli(['status', '--home', home, '--json']).stdout
    const parsed = JSON.parse(jsonOut) as { ui?: { custom?: boolean, name?: string } }
    expect(parsed.ui, 'text prints a ui row, so JSON must carry it too').toBeDefined()
    expect(parsed.ui!.custom).toBe(false)
    expect(parsed.ui!.name).toBe('stock')

    const token = (JSON.parse(fs.readFileSync(path.join(home, '.hh', 'run.json'), 'utf8')) as { token?: string }).token
    expect(token, 'the running panel must have a token, or this proves nothing').toBeTruthy()
    expect(jsonOut, 'the status token must not be printed').not.toContain(token!)
  })

  it('explains the per-server filename only once there are server logs', () => {
    const before = runCli(['status', '--home', home])
    expect(before.stdout).toContain(logsDir)
    expect(before.stdout, 'no convention before any log exists').not.toContain('<id>.log')

    fs.mkdirSync(logsDir, { recursive: true })
    try {
      fs.writeFileSync(path.join(logsDir, 'api.log'), '')
      expect(runCli(['status', '--home', home]).stdout).toContain('<id>.log')
      expect(JSON.parse(runCli(['status', '--home', home, '--json']).stdout).logsDir).toBe(logsDir)
    }
    finally {
      fs.rmSync(logsDir, { recursive: true, force: true })
    }
  })

  it('explains anonymous loopback access beside the URL, in JSON and in the docs', async () => {
    const off = runCli(['account', 'disable-auth'])
    expect(off.status, off.stderr).toBe(0)
    // disable-auth writes settings.json. Wait for the live policy independently
    // of the CLI under test, including when ConfigWatch needs its 2s fallback poll.
    const { probeUrl } = JSON.parse(fs.readFileSync(path.join(home, '.hh', 'run.json'), 'utf8')) as { probeUrl: string }
    await expect.poll(async () => {
      const session = await fetch(new URL('/api/auth/session', probeUrl))
      return (await session.json() as { authRequired: boolean }).authRequired
    }, { timeout: 10_000 }).toBe(false)

    const json = JSON.parse(runCli(['status', '--json']).stdout)
    expect(json.authRequired).toBe(false)
    expect(json.inventory).toEqual({ api: '/api/state', spec: '/openapi/spec.json', index: '/openapi/index.json', cliAccess: 'owner' })
    const text = runCli(['status']).stdout
    expect(text).toContain(`GET ${json.inventory.api}`)
    expect(text).toContain(`GET ${json.inventory.spec}`)
    expect(text).toContain('owner')
    expect(text).toMatch(/url [^\n]+\n {2}access .*\/api.*no credential needed/)
    expect(text).not.toMatch(/^ {2}login /m)
    const access = /^ {2}access (.+)$/m.exec(text)![1]!.trim()
    const skill = renderAgentSkill({ home, command: 'hh', version: 'test', docs: '/opt/hh/docs' })
    const docs = fs.readFileSync(path.join(import.meta.dirname, '../../docs/CLI.md'), 'utf8')
    expect(docs).toContain(access)
    for (const doc of [docs, skill])
      expect(doc).toContain(`authRequired: ${String(json.authRequired)}`)
  })
})
