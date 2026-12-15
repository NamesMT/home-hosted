import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { runCli } from '../support/run-cli'

/** `show`, `edit` and `rm` with no panel running: the workspace config, under the same schema. */
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-edit-'))
afterAll(() => fs.rmSync(home, { recursive: true, force: true }))

const config = (): Record<string, any> => JSON.parse(runCli(['show', 'web', '--json'], { home }).stdout).server.config

describe('server declarations from the CLI, panel down', () => {
  it('adds with any field, edits one key without losing its siblings, and removes', () => {
    const added = runCli(['add', 'web', '--port', '6831', '--set', 'env.PORT=6831', '--set', 'env.MODE=dev', '--set', 'restart.maxRetries=7', '--', 'node', 'server.js'], { home })
    expect(added.status, added.output).toBe(0)
    expect(config()).toMatchObject({ port: 6831, env: { PORT: '6831', MODE: 'dev' }, restart: { maxRetries: 7 } })

    const edited = runCli(['edit', 'web', '--set', 'env.PORT=6832', '--unset', 'env.MODE', '--set', 'health.http.path=/healthz', '--set', 'label=Web'], { home })
    expect(edited.status, edited.output).toBe(0)
    expect(config()).toMatchObject({ env: { PORT: '6832' }, health: { http: { path: '/healthz' } }, label: 'Web' })
    expect(config().env).not.toHaveProperty('MODE')

    // One key of a merged group clears, and the rest of the group stays.
    expect(runCli(['edit', 'web', '--set', 'health.http.expectBody=ok'], { home }).status).toBe(0)
    const cleared = runCli(['edit', 'web', '--unset', 'health.http.path', '--unset', 'restart.maxRetries'], { home })
    expect(cleared.status, cleared.output).toBe(0)
    expect(config().health.http.path).toBe('/')
    expect(config().health.http.expectBody).toBe('ok')
    expect(config().restart.maxRetries).toBe(3)

    const dry = runCli(['edit', 'web', '--set', 'port=1', '--dry-run'], { home })
    expect(JSON.parse(dry.stdout)).toMatchObject({ patch: { port: 1 } })
    expect(config().port).toBe(6831)

    expect(runCli(['rm', 'web'], { home }).status).toBe(1)
    expect(runCli(['rm', 'web', '--yes'], { home }).status).toBe(0)
    expect(runCli(['show', 'web'], { home }).stderr).toContain('unknown server "web"')
  })

  it('refuses an empty edit, a value the schema rejects, a rename, and a persistent entry it cannot see stopped', () => {
    runCli(['add', 'db', '--persistent', '--', 'node', 'db.js'], { home })
    expect(runCli(['edit', 'db'], { home }).stderr).toContain('nothing to change')
    expect(runCli(['edit', 'db', '--set', 'port=web'], { home }).stderr).toContain('invalid change')
    expect(runCli(['edit', 'db', '--set', 'id=other'], { home }).stderr).toContain('cannot be renamed')
    expect(runCli(['rm', 'db', '--yes'], { home }).stderr).toContain('persistent')
  })

  it('refuses a job add whose --set or --patch would name another id, before it needs a panel', () => {
    const result = runCli(['job', 'add', 'j1', '--schedule', '0 3 * * *', '--set', 'id=j2', '--', 'node', 'x.js'], { home })
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('cannot change it')
  })
})
