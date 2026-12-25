import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { afterEach, describe, expect, it } from 'vitest'
import { CONFIG_SCHEMA } from '#src/config/migrations'
import { runCli } from '../support/run-cli'

const dirs: string[] = []

afterEach(async () => {
  await Promise.all(dirs.splice(0).map(dir => fs.promises.rm(dir, { recursive: true, force: true })))
})

async function homeWith(entry: Record<string, unknown>): Promise<string> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-deploy-cli-'))
  dirs.push(dir)
  fs.mkdirSync(path.join(dir, '.hh', 'default'), { recursive: true })
  fs.writeFileSync(path.join(dir, '.hh', 'workspaces.json'), JSON.stringify({ workspaces: [{ id: 'default', label: 'Default' }] }))
  fs.writeFileSync(path.join(dir, '.hh', 'default', 'servers.config.json'), JSON.stringify({
    meta: { writtenBy: 'test', schema: CONFIG_SCHEMA },
    servers: [entry],
  }))
  return dir
}

describe('deploy offline', () => {
  it('runs the steps with the entry\'s tracked environment', async () => {
    const out = path.join(await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-deploy-out-')), 'env.txt')
    dirs.push(path.dirname(out))
    const home = await homeWith({
      id: 'app',
      command: process.execPath,
      env: { FROM_CONFIG: 'yes' },
      deploy: {
        steps: [{ command: process.execPath, args: ['-e', `require("node:fs").writeFileSync(${JSON.stringify(out)}, process.env.FROM_CONFIG ?? "")`] }],
        restart: false,
      },
    })

    const run = runCli(['deploy', 'app'], { home })
    expect(run.status, run.output).toBe(0)
    expect(fs.readFileSync(out, 'utf8'), 'the tracked env reached the step').toBe('yes')
  })

  it('masks the stored secrets in a failed step\'s lines', async () => {
    const home = await homeWith({ id: 'app', command: process.execPath, deploy: { steps: [{ command: process.execPath, args: ['-e', 'console.log("it is hidden-value"); process.exitCode = 1'] }] } })
    fs.writeFileSync(path.join(home, '.hh', 'default', '.secrets.json'), JSON.stringify({ serverEnv: { app: { KEY: 'hidden-value' } } }), { mode: 0o600 })
    const run = runCli(['deploy', 'app', '--json'], { home })
    expect(run.status).toBe(1)
    expect(JSON.parse(run.stdout).failure.output).toEqual(['it is ***'])
  })

  it('says what it cannot supply, rather than running without it silently', async () => {
    const home = await homeWith({
      id: 'app',
      command: process.execPath,
      envFile: '/somewhere/app.env',
      secretEnv: ['REGISTRY_TOKEN', 'APP_KEY'],
      deploy: { steps: [{ command: process.execPath, args: ['-e', 'console.log("key", process.env.APP_KEY)'] }], restart: false, secretEnv: ['REGISTRY_TOKEN'] },
    })

    const run = runCli(['deploy', 'app'], { home, env: { APP_KEY: 'from-the-shell' } })
    expect(run.output).toMatch(/without envFile/)
    expect(run.output, 'a withheld name is not taken from the shell either').toContain('key undefined')
    expect(run.output).toMatch(/secretEnv/)
    expect(run.output, 'and it names the fix').toMatch(/start the panel/)
  })

  it('prints one document with --json, and what the steps say on stderr', async () => {
    const home = await homeWith({ id: 'app', command: process.execPath, secretEnv: ['A_TOKEN'], deploy: { steps: [{ command: process.execPath, args: ['-e', 'console.log("built")'] }], restart: false } })
    const run = runCli(['deploy', 'app', '--json'], { home })
    expect(run.status, run.output).toBe(0)
    expect(JSON.parse(run.stdout)).toMatchObject({ server: 'app', ok: true })
    expect(run.stderr).toContain('built')
  })

  it('reports a failed step and exits 1', async () => {
    const home = await homeWith({
      id: 'app',
      command: process.execPath,
      deploy: { steps: [{ command: process.execPath, args: ['-e', 'console.log("the reason"); process.exitCode = 4'] }], restart: false },
    })
    const run = runCli(['deploy', 'app'], { home })
    expect(run.status).toBe(1)
    expect(run.stderr).toMatch(/failed at step 1 of 1: exited with code 4\n {2}command: .*\n {2}its last lines:\n {2}\| the reason\n/)
  })

  it('records the deploy in the audit log, failed or not, and never what a step printed', async () => {
    const { AuditLog } = await import('#src/services/audit-log')
    for (const [code, outcome] of [[0, 'ok'], [4, 'failed']] as const) {
      const home = await homeWith({
        id: 'app',
        command: process.execPath,
        deploy: { steps: [{ command: process.execPath, args: ['-e', `console.log("step-output"); process.exitCode = ${code}`] }], restart: false },
      })
      runCli(['deploy', 'app'], { home, env: { HHOSTED_CLIENT: 'cron' } })
      const file = path.join(home, '.hh', '.logs', 'audit.ndjson')
      expect(new AuditLog({ file }).recent(5)).toEqual([expect.objectContaining({ action: 'cli deploy', via: 'cli', client: 'cron', workspace: 'default', id: 'app', outcome })])
      expect(fs.readFileSync(file, 'utf8')).not.toContain('step-output')
    }
  })

  it('refuses an entry with no deploy steps', async () => {
    const home = await homeWith({ id: 'plain', command: process.execPath })
    const run = runCli(['deploy', 'plain'], { home })
    expect(run.status).toBe(1)
    expect(run.output).toMatch(/no deploy steps/)
  })
})
