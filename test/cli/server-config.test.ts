import path from 'node:path'
import { describe, expect } from 'vitest'
import { ConfigChangeLog } from '#src/config/change-log'
import { cliTest as it } from '../support/cli-case'

/** `show`, `edit` and `rm` with no panel running: the workspace config, under the same schema. */
describe.concurrent('server declarations from the CLI, panel down', () => {
  it('guards the target and proposal while preserving unrelated nested edits offline', async ({ runCli }) => {
    for (const id of ['web', 'api'])
      expect((await runCli(['add', id, '--', 'node'])).status).toBe(0)
    const args = ['--set', 'restart.maxRetries=7', '--set', 'health.http.path=/ready']
    const { previewId } = JSON.parse((await runCli(['edit', 'web', ...args, '--dry-run'])).stdout)
    const guard = ['--if-preview', previewId]
    expect((await runCli(['edit', 'api', ...args, ...guard])).stderr).toContain('preview')
    expect((await runCli(['edit', 'web', '--unset', 'restart.maxRetries', ...guard])).stderr).toContain('preview')
    expect((await runCli(['edit', 'web', '--set', 'restart.baseDelayMs=2000', '--set', 'health.http.method=HEAD'])).status).toBe(0)
    const saved = await runCli(['edit', 'web', ...args, ...guard, '--json'])
    expect(saved.status, saved.output).toBe(0)
    expect(JSON.parse(saved.stdout).server).toMatchObject({ restart: { maxRetries: 7, baseDelayMs: 2000 }, health: { http: { path: '/ready', method: 'HEAD' } } })
  })

  it('returns only the history id written by this offline edit', async ({ home, runCli }) => {
    expect((await runCli(['add', 'web', '--', 'node'])).status).toBe(0)
    const args = ['edit', 'web', '--set', 'label=updated', '--json']
    const saved = await runCli(args)
    expect(saved.status, saved.stderr).toBe(0)
    const { changeId } = JSON.parse(saved.stdout)
    expect(changeId).toEqual(expect.any(String))
    const log = ConfigChangeLog.beside(path.join(home, '.hh', 'default', 'servers.json'))
    expect(log.all().at(-1)).toMatchObject({ id: changeId, diffs: [{ path: ['servers', 'web', 'label'] }] })
    expect(JSON.parse((await runCli(args)).stdout)).not.toHaveProperty('changeId')
    expect(log.all().at(-1)?.id).toBe(changeId)
  })

  it('summarizes an offline proposal without echoing saved or proposed environment values', async ({ runCli }) => {
    expect((await runCli(['add', 'web', '--port', '6831', '--set', 'env.MODE=old-private', '--', 'node'])).status).toBe(0)
    const change = ['edit', 'web', '--set', 'env.EXTRA=new-private', '--set', 'port=6832', '--summary']
    const dry = await runCli([...change, '--dry-run'])
    expect(dry.status, dry.output).toBe(0)
    expect(dry.output).not.toContain('private')
    expect(JSON.parse(dry.stdout)).toEqual({
      id: 'web',
      workspace: 'default',
      previewId: expect.stringMatching(/^[a-f0-9]{64}$/),
      liveBefore: null,
      changedFields: ['env', 'port'],
      nextStartFields: ['env', 'port'],
      values: [{ key: 'port', before: 6831, after: 6832 }],
    })
    expect((await runCli(change)).status).not.toBe(0)
    for (const input of ['malformed-private', 'port=invalid-private']) {
      const invalid = await runCli(['edit', 'web', '--dry-run', '--summary', '--set', input])
      expect(invalid.status).not.toBe(0)
      expect(invalid.stdout + invalid.stderr).not.toContain('private')
    }
    const config = JSON.parse((await runCli(['show', 'web', '--json'])).stdout).server.config
    expect(config.port).toBe(6831)
    expect(config.env).toEqual({ MODE: 'old-private' })
  })

  it('previews resets against effective defaults without saving', async ({ runCli }) => {
    expect((await runCli(['add', 'web', '--', 'node'])).status).toBe(0)
    const reset = ['edit', 'web', '--unset', 'port', '--unset', 'stop.graceMs']
    const dry = await runCli([...reset, '--dry-run'])
    expect(dry.status, dry.output).toBe(0)
    expect(JSON.parse(dry.stdout)).toMatchObject({ changedFields: [], nextStartFields: [] })
    expect((await runCli(['edit', 'web', '--set', 'port=6831'])).status).toBe(0)
    const stale = await runCli([...reset, '--if-preview', JSON.parse(dry.stdout).previewId])
    expect(stale.status).toBe(1)
    expect(stale.stderr).toContain('preview')
  })

  it('adds with any field, edits one key without losing its siblings, and removes', async ({ runCli }) => {
    const config = async () => {
      const shown = await runCli(['show', 'web', '--json'])
      expect(shown.status, shown.output).toBe(0)
      return JSON.parse(shown.stdout).server.config
    }
    const added = await runCli(['add', 'web', '--port', '6831', '--set', 'env.PORT=6831', '--set', 'env.MODE=dev', '--set', 'restart.maxRetries=7', '--', 'node', 'server.js'])
    expect(added.status, added.output).toBe(0)
    expect(await config()).toMatchObject({ port: 6831, env: { PORT: '6831', MODE: 'dev' }, restart: { maxRetries: 7 } })

    const edited = await runCli(['edit', 'web', '--set', 'env.PORT=6832', '--unset', 'env.MODE', '--set', 'health.http.path=/healthz', '--set', 'label=Web'])
    expect(edited.status, edited.output).toBe(0)
    const updated = await config()
    expect(updated).toMatchObject({ env: { PORT: '6832' }, health: { http: { path: '/healthz' } }, label: 'Web' })
    expect(updated.env).not.toHaveProperty('MODE')

    // One key of a merged group clears, and the rest of the group stays.
    expect((await runCli(['edit', 'web', '--set', 'health.http.expectBody=ok'])).status).toBe(0)
    const cleared = await runCli(['edit', 'web', '--unset', 'health.http.path', '--unset', 'restart.maxRetries'])
    expect(cleared.status, cleared.output).toBe(0)
    const defaults = await config()
    expect(defaults.health.http.path).toBe('/')
    expect(defaults.health.http.expectBody).toBe('ok')
    expect(defaults.restart.maxRetries).toBe(3)

    const dry = await runCli(['edit', 'web', '--set', 'port=1', '--set', 'label=Web', '--set', 'health.http.path=/ready', '--dry-run'])
    expect(JSON.parse(dry.stdout)).toMatchObject({ patch: { port: 1 }, changedFields: ['port', 'health'], nextStartFields: ['port'] })
    expect((await config()).port).toBe(6831)

    expect((await runCli(['rm', 'web'])).status).toBe(1)
    expect((await runCli(['rm', 'web', '--yes'])).status).toBe(0)
    expect((await runCli(['show', 'web'])).stderr).toContain('unknown server "web"')
  })

  it('declares deploy steps on add and replaces them on edit, and refuses a deploy secret the entry does not declare', async ({ runCli }) => {
    const deploy = async () => JSON.parse((await runCli(['show', 'web', '--json'])).stdout).server.config.deploy
    const added = await runCli(['add', 'web', '--secret-env', 'NPM_TOKEN', '--deploy-step', 'git pull', '--deploy-step=pnpm install', '--set', 'deploy.secretEnv=["NPM_TOKEN"]', '--', 'node', 'server.js'])
    expect(added.status, added.output).toBe(0)
    expect(await deploy()).toMatchObject({ steps: [{ command: 'git', args: ['pull'] }, { command: 'pnpm', args: ['install'] }], restart: true, secretEnv: ['NPM_TOKEN'] })

    const edited = await runCli(['edit', 'web', '--deploy-step', 'make'])
    expect(edited.status, edited.output).toBe(0)
    expect(await deploy()).toMatchObject({ steps: [{ command: 'make', args: [] }], secretEnv: ['NPM_TOKEN'] })

    const refused = await runCli(['edit', 'web', '--set', 'deploy.secretEnv=["OTHER"]'])
    expect(refused).toMatchObject({ status: 1, stdout: '' })
    expect(refused.stderr).toContain('deploy.secretEnv names "OTHER"')
    expect((await runCli(['edit', 'web', '--deploy-step'])).status).toBe(1)

    await runCli(['edit', 'web', '--set', 'deploy.undo=[{"command":"git","args":["reset","--hard"]}]'])
    const undo = await runCli(['edit', 'web', '--unset', 'deploy.undo', '--json'])
    expect(undo.status, undo.stderr).toBe(0)
    expect(undo.stdout).not.toContain('--hard')
    const cleared = await runCli(['edit', 'web', '--unset', 'deploy.secretEnv'])
    expect(cleared.status, cleared.output).toBe(0)
    expect(await deploy()).toMatchObject({ steps: [{ command: 'make', args: [] }], secretEnv: [] })
  })

  it('warns about a secret in plain env without printing it, and prints commands that move it', async ({ runCli }) => {
    const added = await runCli(['add', 'bot', '--secret-env', 'OTHER', '--set', 'env.BOT_TOKEN=hunter2', '--', 'node', 'bot.js'])
    expect(added.status, added.output).toBe(0)
    expect(added.stderr).toContain('BOT_TOKEN looks like a secret')
    expect(added.stderr).toContain('edit bot --unset env.BOT_TOKEN --set')
    expect(added.stderr).toContain('secret set bot BOT_TOKEN')
    expect(added.output).not.toContain('hunter2')

    // An edit speaks about what it changed, and `--json` keeps stdout to its one document.
    expect((await runCli(['edit', 'bot', '--set', 'env.MODE=dev'])).stderr).not.toContain('BOT_TOKEN')
    const edited = await runCli(['edit', 'bot', '--set', 'env.API_KEY=hunter3', '--json'])
    expect(edited.stderr).toMatch(/API_KEY looks like a secret/)
    expect(edited.stderr).not.toContain('hunter3')
    expect(JSON.parse(edited.stdout).server.env.API_KEY).toBe('hunter3')

    const moved = await runCli(['edit', 'bot', '--unset', 'env.BOT_TOKEN', '--set', 'secretEnv=["OTHER","BOT_TOKEN"]'])
    expect(moved.status, moved.output).toBe(0)
    expect((await runCli(['secret', 'set', 'bot', 'BOT_TOKEN', '--stdin'], 'hunter2\n')).status).toBe(0)
  })

  it('refuses an empty edit, a value the schema rejects, a rename, and a persistent entry it cannot see stopped', async ({ runCli }) => {
    const added = await runCli(['add', 'db', '--persistent', '--', 'node', 'db.js'])
    expect(added.status, added.output).toBe(0)
    expect((await runCli(['edit', 'db'])).stderr).toContain('nothing to change')
    expect((await runCli(['edit', 'db', '--set', 'port=web'])).stderr).toContain('invalid change')
    expect((await runCli(['edit', 'db', '--set', 'id=other'])).stderr).toContain('cannot be renamed')
    expect((await runCli(['rm', 'db', '--yes'])).stderr).toContain('persistent')
  })

  it('refuses a job add whose --set or --patch would name another id, before it needs a panel', async ({ runCli }) => {
    const result = await runCli(['job', 'add', 'j1', '--schedule', '0 3 * * *', '--set', 'id=j2', '--', 'node', 'x.js'])
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('cannot change it')
  })
})
