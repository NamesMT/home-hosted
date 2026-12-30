import fs from 'node:fs'
import path from 'node:path'
import { expect } from 'vitest'
import { cliTest as it } from '../support/cli-case'
import { testPort } from '../support/ports'

it('rechecks a stale proposal and undoes only the saved edit in its workspace', async ({ home, runCli }) => {
  const ok = async (args: string[], input?: string) => {
    const result = await runCli(args, input)
    expect(result.status, result.output).toBe(0)
    return result.stdout
  }
  await ok(['add', 'web', '--port', '6831', '--', 'node'])
  await ok(['up', '--port', String(await testPort()), '--no-autostart'])
  try {
    await ok(['workspace', 'add', 'media'])
    const target = ['web', '-w', 'media']
    await ok(['add', ...target, '--port', '6831', '--secret-env', 'KEY', '--', 'node'])
    await ok(['secret', 'set', 'web', 'KEY', '-w', 'media', '--stdin'], 'fixture-value\n')
    const secrets = path.join(home, '.hh', 'media', '.secrets.json')
    const before = fs.readFileSync(secrets)
    const edit = ['edit', ...target, '--set', 'port=6832']
    const preview = async () => JSON.parse(await ok([...edit, '--dry-run', '--summary']))
    const first = await preview()
    expect(first).toMatchObject({ workspace: 'media', liveBefore: { status: 'stopped' }, values: [{ key: 'port', before: 6831, after: 6832 }] })
    const other = await runCli(['edit', 'web', '-w', 'default', '--set', 'port=6832', '--if-preview', first.previewId])
    expect(other.status).toBe(1)
    expect(other.stderr).toContain('preview')
    await ok(['edit', ...target, '--set', 'port=6833'])
    expect(first.previewId).toMatch(/^[a-f0-9]{64}$/)
    const stale = await runCli([...edit, '--if-preview', first.previewId])
    expect(stale.status).toBe(1)
    expect(stale.stderr).toContain('preview')
    const refreshed = await preview()
    expect(refreshed).toMatchObject({ values: [{ key: 'port', before: 6833, after: 6832 }] })
    await ok(['edit', ...target, '--set', 'label=keep'])
    const { changeId, server } = JSON.parse(await ok([...edit, '--if-preview', refreshed.previewId, '--json']))
    expect(changeId).toEqual(expect.any(String))
    expect(server).toMatchObject({ port: 6832, label: 'keep' })
    await ok(['edit', ...target, '--set', 'label=later'])
    await ok(['history', 'undo', changeId, '-w', 'media', '--yes'])
    const show = async (workspace: string) => JSON.parse(await ok(['show', 'web', '-w', workspace, '--json'])).server.config
    expect(await show('media')).toMatchObject({ label: 'later', port: 6833, secretEnv: ['KEY'] })
    expect(await show('default')).toMatchObject({ port: 6831 })
    const staleUndo = await runCli(['history', 'undo', changeId, '-w', 'media', '--yes'])
    expect(staleUndo.status).toBe(1)
    expect(staleUndo.stderr).toContain('changed again since')
    expect(fs.readFileSync(secrets)).toEqual(before)

    // Guarded bulk edit rejects intervening drift and succeeds once refreshed.
    await ok(['add', 'api', '-w', 'media', '--port', '6834', '--', 'node'])
    const bulkPreview = JSON.parse(await ok(['bulk', 'edit', 'web,api', '-w', 'media', '--set', 'autostart=true']))
    expect(bulkPreview.previewId).toMatch(/^web=[a-f0-9]{64},api=[a-f0-9]{64}$/)
    await ok(['edit', 'api', '-w', 'media', '--set', 'autostart=true'])
    const staleBulk = await runCli(['bulk', 'edit', 'web,api', '-w', 'media', '--set', 'autostart=true', '--if-preview', bulkPreview.previewId, '--apply'])
    expect(staleBulk.status).toBe(1)
    const staleBulkBody = JSON.parse(staleBulk.stdout)
    expect(staleBulkBody.entries[1]).toMatchObject({ id: 'api', result: 'failed' })
    const freshBulk = JSON.parse(await ok(['bulk', 'edit', 'web,api', '-w', 'media', '--set', 'autostart=false']))
    const appliedBulk = JSON.parse(await ok(['bulk', 'edit', 'web,api', '-w', 'media', '--set', 'autostart=false', '--if-preview', freshBulk.previewId, '--apply']))
    expect(appliedBulk.entries.every((entry: { result: string }) => entry.result === 'completed')).toBe(true)
    expect((await show('media')).autostart).toBe(false)
  }
  finally {
    await ok(['down'])
  }
}, 60_000)
