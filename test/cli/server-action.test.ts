import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { cliPanelFixture } from '../support/cli-panel-fixture'

/** `spawn`, never `spawnSync`: the panel is a listener in this process, and a sync wait freezes its event loop. */

const { home, runCli, panel, writeRuntime, recycledPid } = await cliPanelFixture()

describe('restart, for one server or the panel', () => {
  it('sends a per-server restart over the local control channel', async () => {
    const created = await panel(200, JSON.stringify({ ok: true }))
    writeRuntime(created.url)

    const result = await runCli(['restart', 'web'])
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).toContain('restarted web')
    expect(created.seen.path).toBe('/_hh/servers/web/restart')
    expect(created.seen.token).toBe('local-token')
  })

  it('carries the workspace through', async () => {
    const created = await panel(200, JSON.stringify({ ok: true }))
    writeRuntime(created.url)

    const result = await runCli(['restart', 'web', '--workspace', 'staging'])
    expect(result.status, result.stderr).toBe(0)
    expect(created.seen.path).toBe('/_hh/servers/web/restart?workspace=staging')
    expect(result.stdout).toContain('restarted staging/web')
  })

  it('reports a refused restart as its reason, and exits 1', async () => {
    const created = await panel(409, JSON.stringify({ ok: false, error: 'server "web" is disabled' }))
    writeRuntime(created.url)

    const result = await runCli(['restart', 'web'])
    expect(result.status, result.stderr).toBe(1)
    expect(result.stderr).toContain('server "web" is disabled')
  })

  it('keeps bare `restart` meaning the panel, not a server', async () => {
    // `--print-config` returns from `up` before it detaches, so nothing starts.
    // No run.json: `down` would signal its pid, which is this test process.
    const result = await runCli(['restart', '--print-config'])

    expect(result.stdout).toContain('servers')
    expect(result.stderr).not.toContain('server id')
  })

  it('refuses `restart --workspace` when no server id is given', async () => {
    const result = await runCli(['restart', '--workspace', 'default', '--print-config'])

    expect(result.status, `the flag must be refused, not ignored\n${result.stderr}`).toBe(1)
    expect(result.stderr).toContain('restart --workspace needs a server id')
    expect(result.stderr).toContain('--workspace <id>')
  })

  it('refuses an empty id instead of restarting the whole panel', async () => {
    for (const id of ['', '  ']) {
      const created = await panel(200, JSON.stringify({ ok: true }))
      // The recycled pid keeps a `down` that did run away from this test process.
      writeRuntime(created.url, '0.9.9', await recycledPid())
      const result = await runCli(['restart', id, '--print-config'])
      expect(result.status, result.stderr).toBe(1)
      expect(result.stderr).toContain('the server id is empty')
      expect(created.seen.path).toBeUndefined()
    }
  })

  it('does not reach the control channel when no id is given', async () => {
    const created = await panel(200, JSON.stringify({ ok: true }))
    writeRuntime(created.url)

    // The run.json here names this very process as the panel, so `down` must not run.
    const result = await runCli(['restart', '--workspace', 'staging'])

    expect(result.status, result.stderr).toBe(1)
    expect(created.seen.path, 'the control channel must not be touched').toBeUndefined()
    expect(result.stderr).toContain('needs a server id')
  })

  it('refuses a panel-level flag on `restart <id>`, and names it', async () => {
    const cases = [
      ['--port', '5000'],
      ['--host', 'lan'],
      ['--no-autostart'],
      ['--open'],
      ['--foreground'],
      ['--print-config'],
    ] as const

    for (const extra of cases) {
      const created = await panel(200, JSON.stringify({ ok: true }))
      writeRuntime(created.url)

      const result = await runCli(['restart', 'web', ...extra])

      expect(result.status, extra.join(' ')).toBe(1)
      expect(result.stderr, extra.join(' ')).toContain('takes no panel option')
      expect(result.stderr, extra.join(' ')).toContain(extra[0])
      expect(created.seen.path, extra.join(' ')).toBeUndefined()
    }

    const created = await panel(200, JSON.stringify({ ok: true }))
    writeRuntime(created.url)
    const equals = await runCli(['restart', 'web', '--port=5000'])
    expect(equals.status, equals.stderr).toBe(1)
    expect(equals.stderr).toContain('takes no panel option')

    // No run.json: its pid is this process, and bare `restart` runs `down`, which would signal it.
    fs.rmSync(path.join(home, '.hh', 'run.json'), { force: true })
    const bare = await runCli(['restart', '--print-config'])
    expect(bare.status, `a bare restart still honours --print-config\n${bare.stderr}`).toBe(0)
    expect(bare.stdout).toContain('servers')
  })
})
