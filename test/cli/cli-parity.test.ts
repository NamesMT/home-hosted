import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { makeFixture, makeView } from '../api/fixture'
import { hasOpenssl } from '../support/capabilities'
import { cliPanelFixture } from '../support/cli-panel-fixture'
import { serveApp } from '../support/serve-app'

const { runCliWithInput, servers, writeRuntime } = await cliPanelFixture()

function makeSelfSignedPem(host: string): { certPath: string, keyPath: string, cleanup: () => void } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hh-cli-pem-'))
  const certPath = path.join(dir, 'cert.pem')
  const keyPath = path.join(dir, 'key.pem')
  execFileSync('openssl', [
    'req',
    '-x509',
    '-newkey',
    'rsa:2048',
    '-keyout',
    keyPath,
    '-out',
    certPath,
    '-days',
    '2',
    '-nodes',
    '-subj',
    `/CN=${host}`,
    '-addext',
    `subjectAltName=DNS:${host}`,
  ], { stdio: 'ignore' })
  return { certPath, keyPath, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) }
}

it('manages panel settings, workspace settings, workspace start-all/stop-all and panel TLS', async () => {
  const fixture = await makeFixture({ workspaces: [{ id: 'media' }] })
  try {
    writeRuntime(await serveApp(fixture.app, servers))
    const ok = async (args: string[], input?: string) => {
      const result = await runCliWithInput(args, input)
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(0)
      return JSON.parse(result.stdout)
    }

    // Panel-wide settings: repeatable --set, --unset and patch via stdin.
    const multi = await ok(['settings', 'set', '--set', 'host.diskUsedPercent=88', '--set', 'host.tempCelsius=82', '--json'])
    expect(multi.host).toMatchObject({ diskUsedPercent: 88, tempCelsius: 82 })
    const unsetOffsite = await ok(['settings', 'set', '--unset', 'backups.offsite', '--json'])
    expect(unsetOffsite.backups.offsite).toBeUndefined()
    const patched = await ok(['settings', 'patch', '--file', '-', '--json'], '{"host":{"memoryUsedPercent":91}}')
    expect(patched.host.memoryUsedPercent).toBe(91)
    expect((await runCliWithInput(['settings', 'constructor'])).status).toBe(1)

    // Workspace settings: show, set (--unset too) and patch scoped by -w.
    const wsBefore = await ok(['workspace', 'settings', 'show', '-w', 'media', '--json'])
    expect(wsBefore.id).toBe('media')
    const wsAfter = await ok(['workspace', 'settings', 'set', 'defaults.autostart=true', '--set', 'logs.keep=5', '-w', 'media', '--json'])
    expect(wsAfter.defaults.autostart).toBe(true)
    expect(wsAfter.logs.keep).toBe(5)
    const wsUnset = await ok(['workspace', 'settings', 'set', '--unset', 'notifications.quietHours', '-w', 'media', '--json'])
    expect(wsUnset.notifications.quietHours).toBeUndefined()
    const wsPatched = await ok(['workspace', 'settings', 'patch', '--file', '-', '-w', 'media', '--json'], '{"logs":{"persist":false}}')
    expect(wsPatched.logs.persist).toBe(false)

    // Workspace start-all and stop-all.
    const started = await ok(['workspace', 'start-all', '-w', 'media', '--json'])
    expect(Array.isArray(started.servers)).toBe(true)
    expect((await runCliWithInput(['workspace', 'stop-all', '-w', 'media'])).status).toBe(1)
    const stopped = await ok(['workspace', 'stop-all', '-w', 'media', '--with-persistent', '--yes', '--json'])
    expect(Array.isArray(stopped.servers)).toBe(true)

    if (hasOpenssl) {
      const pem = makeSelfSignedPem('panel.local')
      try {
        const uploaded = await ok(['settings', 'tls', 'set', '--cert', pem.certPath, '--key', pem.keyPath, '--json'])
        expect(uploaded.control.tls.certPresent).toBe(true)
        const cleared = await ok(['settings', 'tls', 'clear', '--yes', '--json'])
        expect(cleared.control.tls.certPresent).toBe(false)
      }
      finally {
        pem.cleanup()
      }
    }
  }
  finally {
    await fixture.cleanup()
  }
}, 30_000)

it('manages workspace notifications and replaces notification-preview with notify preview', async () => {
  const fixture = await makeFixture({ workspaces: [{ id: 'ops' }] })
  try {
    writeRuntime(await serveApp(fixture.app, servers))
    const run = (args: string[], input?: string) => runCliWithInput(args, input)
    const ok = async (args: string[], input?: string) => {
      const result = await run(args, input)
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(0)
      return JSON.parse(result.stdout)
    }

    // Old ad-hoc command and prototype keys are refused.
    expect((await run(['notification-preview'])).status).toBe(1)
    expect((await run(['notify', 'toString'])).status).toBe(1)

    await ok(['notify', 'add', 'hook', '--kind', 'webhook', '--url', 'https://example.invalid/hook', '--format', 'text', '--headers-stdin', '-w', 'ops', '--json'], 'Authorization: Bearer secret-webhook-token\n')
    const afterAdd = await ok(['notify', 'ls', '-w', 'ops', '--json'])
    expect(JSON.stringify(afterAdd)).not.toContain('secret-webhook-token')
    expect(afterAdd.notifications.destinations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'hook', headers: 'Authorization: [redacted]' }),
    ]))

    // Workspace settings CLI also redacts webhook authorization headers.
    const wsShown = await ok(['workspace', 'settings', 'show', '-w', 'ops', '--json'])
    expect(JSON.stringify(wsShown)).not.toContain('secret-webhook-token')
    expect(wsShown.notifications.destinations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'hook', headers: 'Authorization: [redacted]' }),
    ]))

    // Empty --headers-stdin is refused rather than silently wiping headers.
    expect((await run(['notify', 'edit', 'hook', '--headers-stdin', '-w', 'ops'], '')).status).toBe(1)

    // Stale ifDestinations precondition refuses concurrent overwrite.
    const stale = await fixture.app.request('/api/settings/workspace?workspace=ops&ifDestinations=stale-tag', {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ notifications: { destinations: [] } }),
    })
    expect(stale.status).toBe(409)

    await ok(['notify', 'add', 'tg', '--kind', 'telegram', '--chat-id', '12345', '-w', 'ops', '--json'])
    await ok(['notify', 'edit', 'hook', '--enabled', 'off', '--clear-headers', '--set', 'onRecovered=true', '-w', 'ops', '--json'])
    await ok(['notify', 'defaults', '--quiet-hours', '23:00-07:00', '--set', 'onHost=false', '-w', 'ops', '--json'])

    const listed = await ok(['notify', 'ls', '-w', 'ops', '--json'])
    expect(listed.workspaceId).toBe('ops')
    expect(listed.notifications.quietHours).toEqual({ from: '23:00', to: '07:00' })
    expect(listed.notifications.defaults.onHost).toBe(false)
    expect(listed.notifications.destinations).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'hook', kind: 'webhook', enabled: false, headers: '', onRecovered: true }),
      expect.objectContaining({ id: 'tg', kind: 'telegram', chatId: '12345' }),
    ]))

    // Clear quiet hours and remove destinations.
    const noQuiet = await ok(['notify', 'defaults', '--quiet-hours', 'off', '-w', 'ops', '--json'])
    expect(noQuiet.notifications.quietHours).toBeUndefined()
    const clearedToken = await ok(['notify', 'token', 'tg', '--clear', '--yes', '-w', 'ops', '--json'])
    expect(clearedToken.ok).toBe(true)

    // Preview works without sending (uses the CLI's home config).
    const preview = await ok(['notify', 'preview', '--json'])
    expect(Array.isArray(preview.destinations)).toBe(true)

    // Removing a destination requires confirmation unless --yes.
    expect((await run(['notify', 'rm', 'hook', '-w', 'ops'])).status).toBe(1)
    const removed = await ok(['notify', 'rm', 'hook', '--yes', '-w', 'ops', '--json'])
    expect(removed).toMatchObject({ ok: true, id: 'hook' })
  }
  finally {
    await fixture.cleanup()
  }
}, 30_000)

it('exposes proxy settings, DNS-01/upstream-skip-verify flags, manual certs, apply/revert and retry-cert', async () => {
  const fixture = await makeFixture()
  try {
    writeRuntime(await serveApp(fixture.app, servers))
    const ok = async (args: string[]) => {
      const result = await runCliWithInput(args)
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(0)
      return JSON.parse(result.stdout)
    }

    const updatedSettings = await ok(['proxy', 'settings', '--staging', 'on', '--dns01', 'on', '--dns01-resolvers', '1.1.1.1,8.8.8.8', '--json'])
    expect(updatedSettings).toMatchObject({ staging: true, dns01: { enabled: true, resolvers: ['1.1.1.1', '8.8.8.8'] } })

    const added = await ok(['proxy', 'add', 'ext', '--host', 'ext.example.com', '--url', 'https://10.0.0.5:8443', '--upstream-skip-verify', '--json'])
    expect(added.route.route.upstreamSkipVerify).toBe(true)

    const clearedVerify = await ok(['proxy', 'edit', 'ext', '--no-upstream-skip-verify', '--json'])
    expect(clearedVerify.route.route.upstreamSkipVerify).toBeUndefined()

    const applied = await ok(['proxy', 'apply', '--json'])
    expect(applied.enabled).toBe(false)

    // Revert with no previous applied config fails with a clear refusal.
    const revertFailed = await runCliWithInput(['proxy', 'revert', '--yes'])
    expect(revertFailed.status).toBe(1)
    expect(revertFailed.stderr).toContain('no earlier')

    if (hasOpenssl) {
      const pem = makeSelfSignedPem('manual.example.com')
      try {
        const setCert = await ok(['proxy', 'cert', 'set', 'manual-cert', '--cert', pem.certPath, '--key', pem.keyPath, '--label', 'Manual', '--json'])
        expect(setCert.certificates).toEqual([expect.objectContaining({ id: 'manual-cert', label: 'Manual', present: true })])
        const lsCert = await ok(['proxy', 'cert', 'ls', '--json'])
        expect(lsCert.certificates).toHaveLength(1)
        const rmCert = await ok(['proxy', 'cert', 'rm', 'manual-cert', '--yes', '--json'])
        expect(rmCert).toMatchObject({ ok: true, id: 'manual-cert', certificates: [] })
      }
      finally {
        pem.cleanup()
      }
    }
  }
  finally {
    await fixture.cleanup()
  }
}, 30_000)

it('supports host vitals/metrics, log files/clear, backup ls/rm and stop --orphan', async () => {
  const fixture = await makeFixture({
    servers: [{ id: 'web', command: process.execPath, args: ['-e', 'setInterval(() => {}, 1000)'], port: null }],
    views: [makeView('web')],
  })
  try {
    fixture.logFiles.append('web', { ts: Date.now(), stream: 'stdout', text: 'hello from log rotation' })
    fixture.logFiles.flush()
    writeRuntime(await serveApp(fixture.app, servers))
    const ok = async (args: string[]) => {
      const result = await runCliWithInput(args)
      expect(result.status, `${args.join(' ')}: ${result.stderr}`).toBe(0)
      return JSON.parse(result.stdout)
    }

    // Host vitals + Prometheus metrics.
    const host = await ok(['host', '--json'])
    expect(typeof host.cpus).toBe('number')
    const metrics = await runCliWithInput(['host', '--metrics'])
    expect(metrics.status, metrics.stderr).toBe(0)
    expect(metrics.stdout).toContain('# HELP')

    // Logs: --files, --file download and --clear (--persisted).
    const logFiles = await ok(['logs', '--files', '--json'])
    expect(logFiles.servers).toEqual([expect.objectContaining({ serverId: 'web', files: [expect.objectContaining({ name: 'web.log' })] })])
    const downloaded = await runCliWithInput(['logs', 'web', '--file', 'web.log'])
    expect(downloaded.status, downloaded.stderr).toBe(0)
    expect(downloaded.stdout).toContain('hello from log rotation')
    const downloadedJson = await ok(['logs', 'web', '--file', 'web.log', '--json'])
    expect(downloadedJson).toMatchObject({ id: 'web', file: 'web.log', content: expect.stringContaining('hello from log rotation') })
    expect((await runCliWithInput(['logs', 'web', '--file', 'web.log', '--lines', '1'])).status).toBe(1)
    const cleared = await ok(['logs', 'web', '--clear', '--persisted', '--yes', '--json'])
    expect(cleared).toMatchObject({ ok: true, id: 'web', clearedBuffer: true, clearedPersisted: true })

    // Backups: ls alias + create + rm.
    const created = await ok(['backup', 'create', '--include', 'global:settings', '--confirm', '--json'])
    const archiveName = created.file.name as string
    const listed = await ok(['backup', 'ls', '--json'])
    expect(listed.files.some((file: { name: string }) => file.name === archiveName)).toBe(true)
    const deleted = await ok(['backup', 'rm', archiveName, '--yes', '--json'])
    expect(deleted).toMatchObject({ ok: true, name: archiveName })
    expect(deleted.files.some((file: { name: string }) => file.name === archiveName)).toBe(false)

    // Stop orphan: succeeds when supervisor stops it, and returns UNKNOWN_ORPHAN refusal when absent.
    const orphanOk = await ok(['stop', 'ghost', '--orphan', '--json'])
    expect(orphanOk).toMatchObject({ ok: true, id: 'ghost', orphan: true })
    fixture.supervisor.stopOrphan = async () => ({ ok: false, error: 'no orphaned process is running under "ghost"', reason: 'gone' })
    const orphanMissing = await runCliWithInput(['stop', 'ghost', '--orphan', '--json'])
    expect(orphanMissing.status).toBe(1)
    expect(JSON.parse(orphanMissing.stdout)).toMatchObject({ ok: false, id: 'ghost', code: 'UNKNOWN_ORPHAN' })
  }
  finally {
    await fixture.cleanup()
  }
}, 30_000)
