import type { AddressInfo } from 'node:net'
import type { RestorePlan } from '#src/shared/contracts'
import type { Fixture } from './fixture'
import { Buffer } from 'node:buffer'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { generateAccountSecret, SecretsStore } from '#src/config/secrets'
import { missingServer } from '#src/helpers/action-result'
import { logger } from '#src/helpers/logger'
import { listZip } from '#src/providers/archive'
import { hasOpenssl } from '../support/capabilities'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []

async function fixture(options?: Parameters<typeof makeFixture>[0]): Promise<Fixture> {
  const created = await makeFixture(options)
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

function setApiToken(created: Fixture, token: string, id = 'script'): string {
  new SecretsStore(path.join(created.dir, '.hh', '.control-secrets.json'), undefined, 'global')
    .createAccount({ id, label: id, scopes: ['read', 'lifecycle', 'config', 'admin'], secret: token })
  return `${id}:${token}`
}

async function signIn(created: Fixture, password: string): Promise<string> {
  const response = await request(created.app, '/api/auth/login', 'POST', { id: 'default', secret: password })
  expect(response.status).toBe(200)
  const setCookie = response.headers.get('set-cookie')
  expect(setCookie).toContain('hh_session=')
  return setCookie!.split(';')[0]!
}

async function request(app: Fixture['app'], url: string, method = 'GET', body?: unknown): Promise<Response> {
  return await app.request(url, {
    method,
    ...(body === undefined
      ? {}
      : {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
  })
}

function plan(overrides: Partial<RestorePlan> = {}): RestorePlan {
  return {
    dryRun: false,
    encrypted: false,
    needsPassword: false,
    items: [],
    applied: [],
    skipped: [],
    restartRequired: false,
    reloaded: false,
    ...overrides,
  }
}

async function makeZip(file: string, entries: Record<string, string>): Promise<string> {
  const writer = new ZipWriter(new Uint8ArrayWriter())
  for (const [name, content] of Object.entries(entries))
    await writer.add(name, new Uint8ArrayReader(Buffer.from(content)))
  fs.writeFileSync(file, await writer.close())
  return file
}

async function withServer(options?: Parameters<typeof makeFixture>[0]): Promise<Fixture> {
  return fixture({ servers: [{ id: 'web', command: 'node', autostart: true }], ...options })
}

describe('servers route', () => {
  it('lists what the supervisor knows', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const body = await (await request(created.app, '/api/servers')).json() as { servers: Array<{ id: string }> }

    expect(body.servers.map(entry => entry.id)).toEqual(['web'])
  })

  it('creates a server and persists it', async () => {
    const created = await fixture()
    const response = await request(created.app, '/api/servers', 'POST', { id: 'web', command: 'node' })

    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ server: { id: 'web' } })
    expect(created.store.getServer('web')).toBeDefined()
    expect(fs.readFileSync(created.store.path, 'utf8')).toContain('"web"')
  })

  it('rejects a create body that breaks the schema, and a duplicate id', async () => {
    const created = await withServer()

    expect((await request(created.app, '/api/servers', 'POST', { id: 'Bad Id', command: 'node' })).status).toBe(400)
    expect((await request(created.app, '/api/servers', 'POST', { id: 'web' })).status).toBe(400)

    const duplicate = await request(created.app, '/api/servers', 'POST', { id: 'web', command: 'node' })
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toMatchObject({ code: 'SERVER_EXISTS' })
  })

  it('answers 404 for an unknown id and 200 for a known one', async () => {
    const created = await fixture({ views: [makeView('web')] })

    expect((await request(created.app, '/api/servers/ghost')).status).toBe(404)
    const known = await request(created.app, '/api/servers/web')
    expect(known.status).toBe(200)
    expect(await known.json()).toMatchObject({ server: { id: 'web' } })
  })

  it('maps a start result onto 200, 404 and 409', async () => {
    const created = await withServer()

    expect((await request(created.app, '/api/servers/web/start', 'POST')).status).toBe(200)

    created.supervisor.start = async () => (missingServer('web'))
    expect((await request(created.app, '/api/servers/web/start', 'POST')).status).toBe(404)

    created.supervisor.start = async () => ({ ok: false, error: 'port 3999 is already in use' })
    const conflict = await request(created.app, '/api/servers/web/start', 'POST')
    expect(conflict.status).toBe(409)
    expect(await conflict.json()).toMatchObject({ error: 'port 3999 is already in use' })
  })

  it('creates or replaces one entry, and says which it did', async () => {
    const created = await withServer()
    const body = { id: 'api', command: 'node', args: ['server.js'], port: 4100 }

    const first = await request(created.app, '/api/servers/api', 'PUT', body)
    expect(first.status).toBe(201)
    expect((await first.json() as { server: { port: number } }).server.port).toBe(4100)

    const again = await request(created.app, '/api/servers/api', 'PUT', body)
    expect(again.status).toBe(200)
    expect(created.store.servers.filter(server => server.id === 'api')).toHaveLength(1)

    const order = created.store.servers.map(server => server.id)
    const changed = await request(created.app, '/api/servers/api', 'PUT', { ...body, port: 4200 })
    expect(changed.status).toBe(200)
    expect((await changed.json() as { server: { port: number } }).server.port).toBe(4200)
    expect(created.store.servers.map(server => server.id)).toEqual(order)
  })

  it('stops an orphan, and separates "none" from "would not die"', async () => {
    const created = await withServer()

    created.supervisor.orphans = () => [{ serverId: 'stray', pid: 4242, startedAt: Date.now() }]
    created.supervisor.stopOrphan = async () => ({ ok: true })
    expect((await request(created.app, '/api/servers/orphans/stray/stop', 'POST')).status).toBe(200)

    created.supervisor.stopOrphan = async () => ({ ok: false, error: 'no orphaned process is running as "stray"', reason: 'gone' })
    expect((await request(created.app, '/api/servers/orphans/stray/stop', 'POST')).status).toBe(404)

    created.supervisor.stopOrphan = async () => ({ ok: false, error: 'pid 4242 survived the stop — kill it from a shell, its record is kept', reason: 'survivor' })
    const survived = await request(created.app, '/api/servers/orphans/stray/stop', 'POST')
    expect(survived.status).toBe(409)
    expect(await survived.json()).toMatchObject({ code: 'ORPHAN_SURVIVED' })
  })

  it('refuses an entry whose body id disagrees with the path', async () => {
    const created = await withServer()
    const response = await request(created.app, '/api/servers/api', 'PUT', { id: 'other', command: 'node' })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'ID_MISMATCH' })
  })

  it('separates a missing id from a refusal on every lifecycle route', async () => {
    const created = await withServer()

    for (const action of ['start', 'stop', 'restart'] as const) {
      created.supervisor[action] = async () => ({ ok: false, error: 'not running' })
      expect(
        (await request(created.app, `/api/servers/web/${action}`, 'POST')).status,
        `${action} on an entry that refuses is a conflict`,
      ).toBe(409)

      created.supervisor[action] = async () => missingServer('web')
      expect(
        (await request(created.app, `/api/servers/web/${action}`, 'POST')).status,
        `${action} on a missing id is not found`,
      ).toBe(404)
    }
  })

  it.each([
    ['disabled', 'SERVER_DISABLED'],
    ['busy', 'SERVER_BUSY'],
    ['port-in-use', 'PORT_IN_USE'],
    ['dependency-failed', 'DEPENDENCY_FAILED'],
  ] as const)('names the reason a lifecycle action was refused: %s', async (reason, code) => {
    const created = await withServer()
    const error = `a refusal whose reason is ${reason}`
    created.supervisor.start = async () => ({ ok: false, error, reason })

    const response = await request(created.app, '/api/servers/web/start', 'POST')
    expect(response.status, 'a refusal is still a conflict').toBe(409)
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({ ok: false, error, code })
    expect(body).not.toHaveProperty('reason')
  })

  it('answers a failure it cannot classify with ACTION_FAILED, and a missing id with UNKNOWN_SERVER', async () => {
    const created = await withServer()

    created.supervisor.start = async () => ({ ok: false, error: 'something nobody predicted' })
    expect(await (await request(created.app, '/api/servers/web/start', 'POST')).json())
      .toMatchObject({ ok: false, code: 'ACTION_FAILED' })

    created.supervisor.start = async () => missingServer('web')
    expect(await (await request(created.app, '/api/servers/web/start', 'POST')).json())
      .toMatchObject({ ok: false, code: 'UNKNOWN_SERVER' })
  })

  it('carries no failure code on a success', async () => {
    const created = await withServer()
    created.supervisor.start = async () => ({ ok: true })

    const body = await (await request(created.app, '/api/servers/web/start', 'POST')).json() as { ok: boolean, code?: string }
    expect(body.ok).toBe(true)
    expect(body).not.toHaveProperty('code')
  })

  it('parses the buffered log limit as a bounded whole number', async () => {
    const created = await withServer()
    const seen: Array<number | undefined> = []
    created.supervisor.logLines = (_id, limit) => {
      seen.push(limit)
      return []
    }

    expect((await request(created.app, '/api/servers/web/logs')).status).toBe(200)
    expect((await request(created.app, '/api/servers/web/logs?limit=1')).status).toBe(200)
    expect((await request(created.app, '/api/servers/web/logs?limit=100000')).status).toBe(200)

    for (const limit of ['-1', '1.5', 'abc', '0', '100001', '1e3', '']) {
      const response = await request(created.app, `/api/servers/web/logs?limit=${limit}`)
      expect(response.status, `limit=${limit}`).toBe(400)
      expect(await response.json(), `limit=${limit}`).toMatchObject({ code: 'INVALID_INPUT' })
    }

    expect(seen).toEqual([undefined, 1, 100_000])
  })

  it('404s the buffered logs of a server the config does not know', async () => {
    const created = await fixture()
    expect((await request(created.app, '/api/servers/ghost/logs')).status).toBe(404)
  })

  it('clears buffered logs and reports nothing to say', async () => {
    const created = await withServer()
    const cleared: string[] = []
    created.supervisor.clearLogs = id => cleared.push(id)

    expect(await (await request(created.app, '/api/servers/web/clear-logs', 'POST')).json()).toEqual({ ok: true })
    expect(cleared).toEqual(['web'])
  })

  it('reports what free-port did, and refuses with the right status when it could not', async () => {
    const created = await withServer()

    created.supervisor.freePort = async () => ({ ok: true, port: 4321, terminated: [99], forced: [], skipped: [], free: true })
    const ok = await request(created.app, '/api/servers/web/free-port', 'POST')
    expect(ok.status).toBe(200)
    expect(await ok.json()).toMatchObject({ port: 4321, terminated: [99] })

    created.supervisor.freePort = async () => ({ ok: false, port: 4321, terminated: [], forced: [], skipped: [1], free: false, error: 'the holder is supervised by this panel' })
    const refused = await request(created.app, '/api/servers/web/free-port', 'POST')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ code: 'FREE_PORT_FAILED' })

    created.supervisor.freePort = async () => ({ port: null, terminated: [], forced: [], skipped: [], free: true, ...missingServer('web') })
    expect((await request(created.app, '/api/servers/web/free-port', 'POST')).status).toBe(404)
  })

  it('patches a server, 404s an unknown one and 400s a bad field', async () => {
    const created = await withServer()

    const patched = await request(created.app, '/api/servers/web', 'PATCH', { label: 'Web' })
    expect(patched.status).toBe(200)
    expect(created.store.getServer('web')!.label).toBe('Web')

    expect((await request(created.app, '/api/servers/ghost', 'PATCH', { label: 'x' })).status).toBe(404)
    expect((await request(created.app, '/api/servers/web', 'PATCH', { port: 700_000 })).status).toBe(400)
  })

  it('removes a server, and 404s one that was never there', async () => {
    const created = await withServer()

    const removed = await request(created.app, '/api/servers/web', 'DELETE')
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ ok: true })
    expect(created.store.getServer('web')).toBeUndefined()

    expect((await request(created.app, '/api/servers/web', 'DELETE')).status).toBe(404)
  })

  it('404s a test to a destination that does not exist', async () => {
    const created = await withServer()
    const response = await request(created.app, '/api/notifications/destinations/ghost/test', 'POST', {})
    expect(response.status).toBe(404)
    expect(await response.json()).toMatchObject({ code: 'UNKNOWN_DESTINATION' })
  })

  it('refuses a restore body that is not JSON, and asks for a name when it is empty', async () => {
    const created = await withServer()
    const malformed = await created.app.request('/api/backups/restore', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{nope' })
    expect(malformed.status).toBe(400)
    expect(await malformed.json()).toMatchObject({ code: 'INVALID_INPUT' })
    const empty = await created.app.request('/api/backups/restore', { method: 'POST' })
    expect(await empty.json()).toMatchObject({ code: 'MISSING_ARCHIVE' })
  })

  it('refuses an oversized declared upload at the body ceiling, before the handler reads it', async () => {
    const created = await withServer()
    for (const url of ['/api/backups/restore', '/api/settings/ui']) {
      const response = await created.app.request(url, {
        method: 'POST',
        headers: { 'content-type': 'multipart/form-data; boundary=x', 'content-length': String(1024 * 1024 * 1024) },
        body: '--x--',
      })
      expect(response.status, url).toBe(413)
      expect(await response.json(), url).toMatchObject({ code: 'UPLOAD_TOO_LARGE' })
    }
  })

  it('keeps the entry when its stop fails, so no process is left unowned', async () => {
    const created = await withServer()
    created.supervisor.stop = async () => ({ ok: false, error: 'the process survived the stop', reason: 'busy' })

    const refused = await request(created.app, '/api/servers/web', 'DELETE')
    expect(refused.status).toBe(409)
    expect(await refused.json()).toMatchObject({ ok: false, code: 'SERVER_BUSY', message: 'the process survived the stop' })
    expect(created.store.getServer('web'), 'the entry still owns its process').toBeDefined()
  })

  it('stops a removed entry as the caller, not as the panel', async () => {
    const created = await withServer()
    const actors: unknown[] = []
    created.supervisor.stop = async (_id, options) => {
      actors.push(options?.actor)
      return { ok: true }
    }
    expect((await request(created.app, '/api/servers/web', 'DELETE')).status).toBe(200)
    expect(actors).toEqual(['user'])
  })

  it('resolves a server id within the workspace the request names', async () => {
    const created = await fixture({
      views: [makeView('web')],
      workspaces: [{ id: 'staging', servers: [{ id: 'api', command: 'node' }] }],
      workspaceViews: { staging: [makeView('api')] },
    })

    expect((await request(created.app, '/api/servers/web?workspace=staging')).status).toBe(404)
    const scoped = await request(created.app, '/api/servers/api?workspace=staging')
    expect(scoped.status).toBe(200)
    expect(await scoped.json()).toMatchObject({ server: { id: 'api' } })

    expect((await request(created.app, '/api/servers/api')).status).toBe(404)
  })

  /** Walked over every workspace-scoped route: a route added later must be listed here to be guarded. */
  it('refuses a misspelt workspace on every workspace-scoped route', async () => {
    const created = await fixture({
      views: [makeView('web')],
      workspaces: [{ id: 'staging', label: 'Staging', servers: [{ id: 'api', command: 'node' }] }],
      workspaceViews: { staging: [makeView('api')] },
    })

    const ROUTES: Array<[method: string, path: string]> = [
      ['GET', '/api/servers'],
      ['POST', '/api/servers/start-all'],
      ['POST', '/api/servers/stop-all'],
      ['GET', '/api/servers/web'],
      ['GET', '/api/servers/web/logs'],
      ['POST', '/api/servers/web/start'],
      ['POST', '/api/servers/web/stop'],
      ['POST', '/api/servers/web/restart'],
      ['POST', '/api/servers/web/free-port'],
      ['POST', '/api/servers/web/clear-logs'],
      ['GET', '/api/logs'],
      ['GET', '/api/logs/web'],
      ['GET', '/api/logs/web/download'],
      ['GET', '/api/settings/workspace'],
      ['PATCH', '/api/settings/workspace'],
      ['GET', '/api/ddns'],
      ['POST', '/api/ddns/check'],
      ['PUT', '/api/notifications/destinations/tg/token'],
      ['POST', '/api/notifications/destinations/tg/test'],
      ['POST', '/api/notifications/test-webhook'],
    ]

    const accepted: string[] = []
    for (const [method, path] of ROUTES) {
      const separator = path.includes('?') ? '&' : '?'
      const response = await request(created.app, `${path}${separator}worspace=staging`, method)
      if (response.status !== 400)
        accepted.push(`${method} ${path} → ${response.status}`)
    }
    expect(accepted, 'a typo\'d workspace key was accepted on these routes').toEqual([])

    // The correctly spelt key still resolves the named workspace, so strictness did not break scoping.
    const correct = await request(created.app, '/api/servers/api?workspace=staging')
    expect(correct.status).toBe(200)
    expect(await correct.json()).toMatchObject({ server: { id: 'api' } })
  })

  it('refuses an extra key that is not a typo, not only a misspelt workspace', async () => {
    const created = await fixture({ views: [makeView('web')] })

    for (const extra of ['_=1730000000', 'v=2', 'withPersistant=true']) {
      const separator = '?'
      const response = await request(created.app, `/api/servers${separator}${extra}`, 'GET')
      expect(response.status, `an extra \`${extra}\` must be refused`).toBe(400)
    }

    const declared = await request(created.app, '/api/servers?workspace=default', 'GET')
    expect(declared.status).toBe(200)
  })

  it('names the misspelt workspace key it refuses', async () => {
    const created = await fixture({ views: [makeView('web')] })
    const response = await request(created.app, '/api/servers?worspace=staging')

    expect(response.status).toBe(400)
    const body = await response.json() as { code?: string, detail?: Array<{ path?: string }> }
    expect(body.code).toBe('INVALID_INPUT')
    expect(body.detail?.map(issue => issue.path)).toContain('worspace')
  })

  it('refuses an undeclared query key on the panel-wide reads too', async () => {
    const created = await fixture({ views: [makeView('web')] })

    const ROUTES = ['/api/state', '/api/metrics']
    const accepted: string[] = []
    for (const path of ROUTES) {
      for (const extra of ['worspace=staging', 'cb=1730000000', 'workspace=default']) {
        const response = await request(created.app, `${path}?${extra}`, 'GET')
        if (response.status !== 400) {
          accepted.push(`${path}?${extra} → ${response.status}`)
          continue
        }
        const body = await response.json() as { code?: string, detail?: Array<{ path?: string }> }
        expect(body.code, `${path}?${extra}`).toBe('INVALID_INPUT')
        expect(body.detail?.map(issue => issue.path), `${path}?${extra}`).toContain(extra.split('=')[0])
      }
      expect((await request(created.app, path, 'GET')).status, path).toBe(200)
    }
    expect(accepted, 'an undeclared query key was accepted on these routes').toEqual([])
  })

  it('still accepts `withPersistent` on stop-all, and refuses a misspelling of it', async () => {
    const created = await withServer({ views: [makeView('web')] })
    const seen: Array<{ withPersistent?: boolean } | undefined> = []
    created.supervisor.stopAll = async (options?: { withPersistent?: boolean }) => {
      seen.push(options)
    }

    for (const spelling of ['true', '1']) {
      const response = await request(created.app, `/api/servers/stop-all?withPersistent=${spelling}`, 'POST')
      expect(response.status, `withPersistent=${spelling}`).toBe(200)
      expect(seen.at(-1), `withPersistent=${spelling}`).toMatchObject({ withPersistent: true })
    }
    for (const spelling of ['false', '0']) {
      const response = await request(created.app, `/api/servers/stop-all?withPersistent=${spelling}`, 'POST')
      expect(response.status, `withPersistent=${spelling}`).toBe(200)
      expect(seen.at(-1), `withPersistent=${spelling}`).toMatchObject({ withPersistent: false })
    }
    for (const spelling of ['yes', 'no', 'on', 'off', 'TRUE', '']) {
      const response = await request(created.app, `/api/servers/stop-all?withPersistent=${spelling}`, 'POST')
      expect(response.status, `withPersistent=${spelling}`).toBe(400)
      expect(await response.json(), `withPersistent=${spelling}`).toMatchObject({ code: 'INVALID_INPUT' })
    }

    expect((await request(created.app, '/api/servers/stop-all?withPersistant=true', 'POST')).status).toBe(400)
    expect(seen).toHaveLength(4)
  })
})

describe('workspaces route', () => {
  it('lists, creates, renames and removes a workspace through the registry', async () => {
    const created = await fixture()

    const initial = await (await request(created.app, '/api/workspaces')).json() as { workspaces: Array<{ id: string, label: string }> }
    expect(initial.workspaces.map(workspace => ({ id: workspace.id, label: workspace.label }))).toEqual([{ id: 'default', label: 'Default' }])

    const createdResponse = await request(created.app, '/api/workspaces', 'POST', { id: 'staging', label: 'Staging' })
    expect(createdResponse.status).toBe(201)
    expect(await createdResponse.json()).toMatchObject({ workspace: { id: 'staging', label: 'Staging' } })
    expect(created.registry.has('staging')).toBe(true)

    const renamed = await request(created.app, '/api/workspaces/staging', 'PATCH', { label: 'Stage' })
    expect(renamed.status).toBe(200)
    expect(await renamed.json()).toMatchObject({ workspace: { id: 'staging', label: 'Stage' } })

    const removed = await request(created.app, '/api/workspaces/staging', 'DELETE')
    expect(removed.status).toBe(200)
    expect(await removed.json()).toEqual({ ok: true, removed: { id: 'staging', label: 'Stage' } })
    expect(created.registry.has('staging')).toBe(false)
  })

  it('409s a duplicate id and 400s one that is not a valid slug', async () => {
    const created = await fixture()

    const duplicate = await request(created.app, '/api/workspaces', 'POST', { id: 'default', label: 'Default' })
    expect(duplicate.status).toBe(409)
    expect(await duplicate.json()).toMatchObject({ code: 'WORKSPACE_EXISTS' })

    expect((await request(created.app, '/api/workspaces', 'POST', { id: 'Bad Id' })).status).toBe(400)
  })

  it('refuses to remove the last workspace, and 404s an unknown one', async () => {
    const created = await fixture()

    const last = await request(created.app, '/api/workspaces/default', 'DELETE')
    expect(last.status).toBe(400)
    expect(await last.json()).toMatchObject({ code: 'INVALID_WORKSPACE' })

    expect((await request(created.app, '/api/workspaces/ghost', 'DELETE')).status).toBe(404)
    expect((await request(created.app, '/api/workspaces/ghost', 'PATCH', { label: 'x' })).status).toBe(404)
  })
})

describe('logs route', () => {
  function seedLogs(created: Fixture, count: number): void {
    for (let index = 0; index < count; index++)
      created.logFiles.append('web', { ts: index, stream: index % 2 === 0 ? 'stdout' : 'stderr', text: `line-${index}` })
    // `append` is buffered, so flush before reading the file back.
    created.logFiles.flush()
  }

  it('lists every server with its on-disk files', async () => {
    const created = await withServer({ views: [makeView('web')] })
    seedLogs(created, 1)

    const body = await (await request(created.app, '/api/logs')).json() as { servers: Array<{ serverId: string, files: unknown[] }> }
    expect(body.servers[0]!.serverId).toBe('web')
    expect(body.servers[0]!.files.length).toBeGreaterThan(0)
  })

  it('reads a tail and refuses an unknown server', async () => {
    const created = await withServer()
    seedLogs(created, 60)

    expect((await request(created.app, '/api/logs/ghost')).status).toBe(404)

    const body = await (await request(created.app, '/api/logs/web?tail=50')).json() as { lines: unknown[], searched: number | null }
    expect(body.lines).toHaveLength(50)
    expect(body.searched).toBeNull()
  })

  it('refuses a tail that is not a whole number inside the range', async () => {
    const created = await withServer()
    seedLogs(created, 60)

    for (const tail of ['49', '3', '5001', '-1', '1.5', 'abc', '1e3']) {
      const response = await request(created.app, `/api/logs/web?tail=${tail}`)
      expect(response.status, `tail=${tail}`).toBe(400)
      expect(await response.json(), `tail=${tail}`).toMatchObject({ code: 'INVALID_INPUT' })
    }

    for (const tail of ['50', '5000']) {
      const response = await request(created.app, `/api/logs/web?tail=${tail}`)
      expect(response.status, `tail=${tail}`).toBe(200)
    }
  })

  it('matches a search regardless of case', async () => {
    const created = await withServer()
    created.logFiles.append('web', { ts: 1, stream: 'stdout', text: 'ERROR: Disk Full' })
    created.logFiles.flush()

    for (const needle of ['error', 'ERROR', 'ErRoR', 'disk full', 'DISK FULL']) {
      const body = await (await request(created.app, `/api/logs/web?search=${encodeURIComponent(needle)}`)).json() as { lines: Array<{ text: string }> }
      expect(body.lines.map(line => line.text), needle).toEqual(['ERROR: Disk Full'])
    }

    const missed = await (await request(created.app, '/api/logs/web?search=nothing-matches-this')).json() as { lines: unknown[] }
    expect(missed.lines).toEqual([])
  })

  it('filters by stream and reports the window it searched', async () => {
    const created = await withServer()
    seedLogs(created, 60)

    const stderr = await (await request(created.app, '/api/logs/web?stream=stderr')).json() as { lines: Array<{ stream: string }> }
    expect(stderr.lines.length).toBeGreaterThan(0)
    expect(stderr.lines.every(line => line.stream === 'stderr')).toBe(true)

    const searched = await (await request(created.app, '/api/logs/web?search=line-1&tail=50')).json() as { lines: Array<{ text: string }>, searched: number }
    // Search widens its window but reports the lines it actually read; this log holds 60.
    expect(searched.searched).toBe(60)
    expect(searched.lines.every(line => line.text.includes('line-1'))).toBe(true)
  })

  it('widens the window for a stream filter, so the tail is really that stream', async () => {
    const created = await withServer()
    seedLogs(created, 4000)

    const asked = await (await request(created.app, '/api/logs/web?stream=stderr&tail=500')).json() as { lines: Array<{ stream: string, ts: number }> }
    expect(asked.lines).toHaveLength(500)
    expect(asked.lines.every(line => line.stream === 'stderr')).toBe(true)
    expect(asked.lines.at(-1)!.ts).toBe(3999)
    expect(asked.lines[0]!.ts).toBe(3999 - 2 * 499)
  })

  it('still returns an honest short answer when the log holds fewer than asked', async () => {
    const created = await withServer()
    seedLogs(created, 40)

    const asked = await (await request(created.app, '/api/logs/web?stream=stderr&tail=500')).json() as { lines: Array<{ stream: string }> }
    expect(asked.lines).toHaveLength(20)
    expect(asked.lines.every(line => line.stream === 'stderr')).toBe(true)
  })

  it('applies a stream filter and a search together', async () => {
    const created = await withServer()
    seedLogs(created, 400)

    const body = await (await request(created.app, '/api/logs/web?stream=stderr&search=line-1&tail=50')).json() as { lines: Array<{ stream: string, text: string }>, searched: number }
    expect(body.searched).toBe(200)
    expect(body.lines.length).toBeGreaterThan(0)
    expect(body.lines.every(line => line.stream === 'stderr')).toBe(true)
    expect(body.lines.every(line => line.text.includes('line-1'))).toBe(true)
  })

  it('never reports searching more lines than the log holds', async () => {
    const created = await withServer()
    seedLogs(created, 100)

    expect((await request(created.app, '/api/logs/web?search=line-1&tail=10')).status).toBe(400)
    for (const lines of [50, 500, 5000]) {
      const body = await (await request(created.app, `/api/logs/web?search=line-1&tail=${lines}`)).json() as { searched: number }
      expect(body.searched, `tail=${lines}`).toBeLessThanOrEqual(100)
      expect(body.searched, `tail=${lines}`).toBeGreaterThan(0)
    }
  })

  it('downloads a known rotated file and refuses a name outside the rotation set', async () => {
    const created = await withServer()
    seedLogs(created, 3)

    const known = await request(created.app, '/api/logs/web/download?file=web.log')
    expect(known.status).toBe(200)
    expect(known.headers.get('content-type')).toContain('application/x-ndjson')
    expect(known.headers.get('content-disposition')).toContain('web.log')
    expect(await known.text()).toContain('line-2')

    const refused = await request(created.app, `/api/logs/web/download?file=${encodeURIComponent('../secrets.json')}`)
    expect(refused.status).toBe(404)
    expect(await refused.json()).toMatchObject({ code: 'UNKNOWN_LOG_FILE' })
  })

  it('streams a log download instead of buffering the rotation', async () => {
    const created = await withServer()
    // Written real, not sparse: the route must actually read the bytes.
    const size = 8 * 1024 * 1024
    const logPath = path.join(created.logFiles.directory, 'web.log.1')
    fs.mkdirSync(created.logFiles.directory, { recursive: true })
    fs.writeFileSync(logPath, Buffer.alloc(size, 0x41))

    const download = await request(created.app, '/api/logs/web/download?file=web.log.1')
    expect(download.status).toBe(200)
    expect(download.headers.get('content-disposition')).toContain('web.log.1')
    expect(download.headers.get('content-length')).toBe(String(size))

    // A `createReadStream` body yields ~64 KiB first; a buffered read hands back all 8 MiB at once.
    const reader = download.body!.getReader()
    const first = await reader.read()
    await reader.cancel()
    expect(first.value!.byteLength, 'the whole rotation arrived in one chunk, so it was buffered').toBeLessThan(size)
  })

  it('clears persisted logs and 404s an unknown server', async () => {
    const created = await withServer()
    seedLogs(created, 3)

    expect(await (await request(created.app, '/api/logs/web', 'DELETE')).json()).toEqual({ ok: true })
    expect((await request(created.app, '/api/logs/ghost', 'DELETE')).status).toBe(404)
  })
})

describe('backups route', () => {
  it('answers the selection model, not the policy', async () => {
    const created = await fixture()
    const response = await request(created.app, '/api/backups')

    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body).toMatchObject({ dir: expect.any(String), entries: expect.any(Array), files: expect.any(Array) })
    expect(body.entries).toEqual(expect.arrayContaining([expect.objectContaining({ id: 'global:settings' })]))
    expect(body).not.toHaveProperty('enabled')
  })

  it('turns a failed create into a 400 rather than a server fault', async () => {
    const created = await fixture()
    created.backups.create = async () => ({ ok: false, error: 'nothing to capture' })

    const response = await request(created.app, '/api/backups', 'POST', {})
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'BACKUP_FAILED', message: 'nothing to capture' })
  })

  it('404s a download and a delete for an archive that is not there, with the one code', async () => {
    const created = await fixture()

    expect((await request(created.app, '/api/backups/ghost.zip/download')).status).toBe(404)
    const removed = await request(created.app, '/api/backups/ghost.zip', 'DELETE')
    expect(removed.status).toBe(404)
    expect(await removed.json()).toMatchObject({ code: 'BACKUP_NOT_FOUND' })
  })

  it('validates the restore query: a typo is refused, and `confirm` is in the spec', async () => {
    const created = await fixture()
    created.backups.resolve = () => '/tmp/whatever.zip'
    let confirmed: boolean | undefined
    created.backups.restore = async (_archive, options) => {
      confirmed = options?.confirm
      return plan({ dryRun: !options?.confirm })
    }

    for (const url of ['/api/backups/restore?confirm=yes', '/api/backups/restore?confrim=true']) {
      const refused = await request(created.app, url, 'POST', { name: 'x.zip' })
      expect(refused.status, url).toBe(400)
      expect(await refused.json()).toMatchObject({ code: 'INVALID_INPUT' })
    }
    expect(confirmed).toBeUndefined()

    expect((await request(created.app, '/api/backups/restore?confirm=true', 'POST', { name: 'x.zip', exclude: ['global:secrets'] })).status).toBe(200)
    expect(confirmed).toBe(true)

    const spec = await (await created.app.request('/openapi/spec.json')).json() as { paths: Record<string, Record<string, { parameters?: Array<{ name: string, in: string }> }>> }
    expect(spec.paths['/api/backups/restore']!.post!.parameters).toEqual(expect.arrayContaining([expect.objectContaining({ name: 'confirm', in: 'query' })]))
  })

  it('plans a restore without confirming, and demands an archive to restore from', async () => {
    const created = await fixture()

    const missing = await request(created.app, '/api/backups/restore', 'POST', {})
    expect(missing.status).toBe(400)
    expect(await missing.json()).toMatchObject({ code: 'MISSING_ARCHIVE' })

    const unknown = await request(created.app, '/api/backups/restore', 'POST', { name: 'ghost.zip' })
    expect(unknown.status).toBe(404)

    created.backups.restore = async () => plan({ needsPassword: true, dryRun: true })
    created.backups.resolve = () => '/tmp/whatever.zip'
    const prompt = await request(created.app, '/api/backups/restore', 'POST', { name: 'ghost.zip' })
    expect(prompt.status).toBe(200)
    expect(await prompt.json()).toMatchObject({ needsPassword: true })

    created.backups.restore = async () => plan({ error: 'the archive is not a zip' })
    const failed = await request(created.app, '/api/backups/restore', 'POST', { name: 'ghost.zip' })
    expect(failed.status).toBe(400)
    expect(await failed.json()).toMatchObject({ code: 'RESTORE_FAILED' })
  })

  it('carries an exclude through a restore the way the CLI does', async () => {
    const created = await fixture()
    const seen: unknown[] = []
    created.backups.resolve = () => '/tmp/whatever.zip'
    created.backups.restore = async (_archive, options) => {
      seen.push(options)
      return plan({ applied: ['config'] })
    }

    const response = await request(created.app, '/api/backups/restore', 'POST', {
      name: 'x.zip',
      include: ['workspace:default'],
      exclude: ['workspace:default:secrets'],
    })
    expect(response.status).toBe(200)
    expect(seen[0]).toMatchObject({ include: ['workspace:default'], exclude: ['workspace:default:secrets'] })
  })

  it('refuses an empty restore exclude rather than reading it as no exclusion', async () => {
    const created = await fixture()
    const response = await request(created.app, '/api/backups/restore', 'POST', { name: 'x.zip', exclude: [] })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INPUT' })
  })

  it('carries an exclude through an uploaded restore', async () => {
    const created = await fixture()
    const zip = await makeZip(path.join(created.dir, 'upload.zip'), { 'manifest.json': '{}' })
    const seen: unknown[] = []
    created.backups.restore = async (_archive, options) => {
      seen.push(options)
      return plan({ applied: ['config'] })
    }

    const form = new FormData()
    form.append('file', new File([fs.readFileSync(zip)], 'b.zip', { type: 'application/zip' }))
    form.append('exclude', JSON.stringify(['global:secrets']))

    const response = await created.app.request('/api/backups/restore', { method: 'POST', body: form })
    expect(response.status).toBe(200)
    expect(seen[0]).toMatchObject({ exclude: ['global:secrets'] })
  })
})

describe('notifications route', () => {
  it('verifies a token before storing it, and stores it only then', async () => {
    const created = await fixture()

    created.notifications.verifyToken = async () => ({ ok: false, error: 'Unauthorized' })
    const rejected = await request(created.app, '/api/notifications/destinations/tg/token', 'PUT', { botToken: 'bad' })
    expect(rejected.status).toBe(400)
    expect(await rejected.json()).toMatchObject({ code: 'TELEGRAM_TOKEN_REJECTED' })
    expect(created.secrets.telegramTokenSet('tg')).toBe(false)

    created.notifications.verifyToken = async () => ({ ok: true, username: 'hh_bot' })
    const accepted = await request(created.app, '/api/notifications/destinations/tg/token', 'PUT', { botToken: 'good-token' })
    expect(accepted.status).toBe(200)
    expect(await accepted.json()).toEqual({ ok: true, username: 'hh_bot' })
    expect(created.secrets.telegramToken('tg')).toBe('good-token')

    await request(created.app, '/api/notifications/destinations/other/token', 'PUT', { botToken: 'second-token' })
    expect(created.secrets.telegramToken('tg')).toBe('good-token')
    expect(created.secrets.telegramToken('other')).toBe('second-token')
  })

  it('forgets the token on delete, for that destination only', async () => {
    const created = await fixture()
    created.secrets.setTelegramToken('tg', 'something')
    created.secrets.setTelegramToken('other', 'keep-me')

    expect(await (await request(created.app, '/api/notifications/destinations/tg/token', 'DELETE')).json()).toEqual({ ok: true })
    expect(created.secrets.telegramTokenSet('tg')).toBe(false)
    expect(created.secrets.telegramToken('other')).toBe('keep-me')
  })

  it('reports a refused test message and a refused chat listing as 400s', async () => {
    const created = await fixture()
    created.notifications.destinations = () => [{ id: 'tg', kind: 'telegram' }] as never

    created.notifications.sendTest = async () => ({ ok: false, error: 'no chat id configured' })
    const test = await request(created.app, '/api/notifications/destinations/tg/test', 'POST', {})
    expect(test.status).toBe(400)
    expect(await test.json()).toMatchObject({ code: 'TELEGRAM_SEND_FAILED' })

    created.notifications.sendTest = async () => ({ ok: true })
    expect((await request(created.app, '/api/notifications/destinations/tg/test', 'POST', {})).status).toBe(200)

    created.notifications.detectChats = async () => ({ ok: false, chats: [], error: 'no bot token configured' })
    const detect = await request(created.app, '/api/notifications/destinations/tg/detect-chats', 'POST', {})
    expect(detect.status).toBe(400)
    expect(await detect.json()).toMatchObject({ code: 'TELEGRAM_LIST_FAILED' })

    created.notifications.detectChats = async () => ({ ok: true, chats: [{ id: 42, title: 'Group' }] })
    const chats = await request(created.app, '/api/notifications/destinations/tg/detect-chats', 'POST', {})
    expect(chats.status).toBe(200)
    expect(await chats.json()).toEqual({ chats: [{ id: 42, title: 'Group' }] })
  })

  it('names the transport that failed, not always Telegram', async () => {
    const created = await fixture()
    const hook = { id: 'hook', kind: 'webhook', url: 'http://127.0.0.1:9/x', enabled: true }
    vi.spyOn(created.notifications, 'destinations').mockReturnValue([hook as never])
    created.notifications.sendTest = async () => ({ ok: false, error: 'fetch failed' })

    const webhook = await request(created.app, '/api/notifications/destinations/hook/test', 'POST', {})
    expect(webhook.status).toBe(400)
    expect(await webhook.json()).toMatchObject({ code: 'WEBHOOK_SEND_FAILED', message: 'fetch failed' })

    const tg = { ...hook, id: 'tg', kind: 'telegram' }
    vi.spyOn(created.notifications, 'destinations').mockReturnValue([tg as never])
    const telegram = await request(created.app, '/api/notifications/destinations/tg/test', 'POST', {})
    expect(await telegram.json()).toMatchObject({ code: 'TELEGRAM_SEND_FAILED' })
  })
})

describe('tls route', () => {
  let cert = ''
  let key = ''

  /** Detected at module load: `it.runIf` is evaluated at collection, before any hook runs. */

  beforeAll(async () => {
    if (!hasOpenssl)
      return
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-api-tls-'))
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-keyout', path.join(dir, 'key.pem'), '-out', path.join(dir, 'cert.pem'), '-days', '3', '-subj', '/CN=hh.test'], { stdio: 'ignore' })
      cert = await fs.promises.readFile(path.join(dir, 'cert.pem'), 'utf8')
      key = await fs.promises.readFile(path.join(dir, 'key.pem'), 'utf8')
    }
    finally {
      await fs.promises.rm(dir, { recursive: true, force: true })
    }
  })

  it('refuses a pair it cannot parse', async () => {
    const created = await fixture()
    const response = await request(created.app, '/api/settings/tls', 'POST', {
      certificate: 'not a certificate',
      privateKey: 'not a key',
    })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_CERTIFICATE' })
  })

  it.runIf(hasOpenssl)('stores a real pair and clears it again', async () => {
    const created = await fixture()
    const saved = await request(created.app, '/api/settings/tls', 'POST', { certificate: cert, privateKey: key })
    expect(saved.status).toBe(200)
    expect(created.tls.present).toBe(true)

    const cleared = await request(created.app, '/api/settings/tls', 'DELETE')
    expect(cleared.status).toBe(200)
    expect(created.tls.present).toBe(false)
  })

  it.runIf(hasOpenssl)('rebuilds the listener after uploading while https is already on', async () => {
    const created = await fixture()
    created.settings.updateControl({ tls: { enabled: true } })
    let restarts = 0
    created.controlServer.restart = async () => {
      restarts += 1
      return { ok: true }
    }

    expect((await request(created.app, '/api/settings/tls', 'POST', { certificate: cert, privateKey: key })).status).toBe(200)
    // Deferred: rebuilding the listener kills the connection answering this request.
    expect(restarts).toBe(0)
    await new Promise(resolve => setImmediate(() => setImmediate(resolve)))
    expect(restarts).toBe(1)
  })

  it.runIf(hasOpenssl)('names the address the listener will answer at, not the one it answers at now', async () => {
    const created = await fixture()
    const target = async (path: string, method: string, body?: unknown): Promise<string | null> => {
      const response = await request(created.app, path, method, body)
      expect(response.status).toBe(200)
      return (await response.json() as { targetUrl: string | null }).targetUrl
    }
    const at = (protocol: string) => created.controlServer.endpoint.url.replace(/^https?/, protocol)
    const pair = { certificate: cert, privateKey: key }

    expect(await target('/api/settings/tls', 'POST', pair), 'https is off: nothing moves').toBe(at('http'))
    expect(await target('/api/settings', 'PATCH', { control: { tls: { enabled: true } } })).toBe(at('https'))
    expect(await target('/api/settings/tls', 'DELETE'), 'without a pair the listener falls back to http').toBe(at('http'))
    expect(await target('/api/settings/tls', 'POST', pair), 'the first pair moves it to https').toBe(at('https'))

    await target('/api/settings', 'PATCH', { control: { tls: { enabled: false } } })
    created.tls.clear()
    expect(await target('/api/settings', 'PATCH', { control: { tls: { enabled: true } } }), 'no pair to serve').toBe(at('http'))
  })

  /** `restart()` closes the listener before re-binding, so a failed bind leaves the panel listening nowhere. */
  it.runIf(hasOpenssl)('rebuilds the listener after clearing, and reports a failed rebuild', async () => {
    const created = await fixture()
    created.settings.updateControl({ tls: { enabled: true } })
    let restarts = 0
    created.controlServer.restart = async () => {
      restarts += 1
      return { ok: false, error: 'bind refused' }
    }

    const errors: string[] = []
    const realError = logger.error
    logger.error = ((...args: unknown[]) => { errors.push(args.map(String).join(' ')) }) as typeof logger.error
    try {
      expect((await request(created.app, '/api/settings/tls', 'DELETE')).status).toBe(200)
      expect(restarts).toBe(0)
      await new Promise(resolve => setImmediate(() => setImmediate(resolve)))
      expect(restarts).toBe(1)
    }
    finally { logger.error = realError }

    // The log is the only observable proof that the failed rebuild was not swallowed.
    expect(errors.join('\n'), 'a failed rebuild must be logged').toContain('could not reload TLS')
  })
})

describe('settings route: listener and UI upload', () => {
  it('refuses a port something else holds, before anything is saved', async () => {
    const created = await fixture()
    const holder = http.createServer()
    await new Promise<void>(resolve => holder.listen(0, '127.0.0.1', resolve))
    const { port } = holder.address() as AddressInfo
    try {
      const response = await request(created.app, '/api/settings', 'PATCH', { control: { port } })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ code: 'PORT_IN_USE' })
      expect(created.settings.control.port).not.toBe(port)
    }
    finally {
      holder.close()
    }
  })

  it('reports where the panel is about to be and moves it after the response', async () => {
    const created = await fixture()
    const moves: Array<{ host: string, port: number }> = []
    created.controlServer.rebind = async (next) => {
      moves.push(next)
      return { ok: true }
    }

    const response = await request(created.app, '/api/settings', 'PATCH', { control: { port: 4123 } })
    expect(response.status).toBe(200)

    const body = await response.json() as { rebinding: boolean, targetUrl: string | null }
    expect(body.rebinding).toBe(true)
    expect(body.targetUrl).toBe('http://127.0.0.1:4123')
    expect(moves).toHaveLength(0)

    await new Promise(resolve => setImmediate(() => setImmediate(resolve)))
    expect(moves).toEqual([{ host: 'local', port: 4123 }])
  })

  it('refuses to move the panel beyond loopback without a password', async () => {
    const created = await fixture()
    created.settings.updateControl({ auth: { enabled: false } })

    const response = await request(created.app, '/api/settings', 'PATCH', { control: { host: 'lan' } })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'EXPOSURE_BLOCKED' })
    expect(created.settings.control.host).toBe('local')
  })

  /** The proxy guard runs when a route is written, so it cannot see a later settings write. */
  it('refuses to disable authentication while a proxy route serves the panel', async () => {
    // A password, so the second half can sign in: switching auth off needs a session.
    const created = await fixture({ password: 'correct horse' })
    created.settings.updateProxy({
      enabled: true,
      routes: [{ id: 'panel', host: 'panel.lan', target: 'panel', tls: 'auto' }],
    })

    const cookie = await signIn(created, 'correct horse')
    const response = await created.app.request('/api/settings', {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ control: { auth: { enabled: false } } }),
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'PROXY_EXPOSURE_BLOCKED' })
    expect(created.settings.control.auth.enabled).toBe(true)

    // The sign-in makes the two refusals distinguishable: the exposure guard, then the session bar.
    created.settings.updateProxy({ routes: [{ id: 'site', host: 'site.lan', target: 'external', url: 'http://10.0.0.5:8080' }] })
    const allowed = await created.app.request('/api/settings', {
      method: 'PATCH',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ control: { auth: { enabled: false } } }),
    })
    expect(allowed.status).toBe(200)
  })

  it('refuses a token-only attempt to switch authentication off, and allows one that turns it on', async () => {
    const created = await fixture({ password: 'correct horse' })
    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)

    const off = await created.app.request('/api/settings', {
      method: 'PATCH',
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ control: { auth: { enabled: false } } }),
    })
    expect(off.status).toBe(403)
    expect(await off.json()).toMatchObject({ code: 'SESSION_REQUIRED' })
    expect(created.settings.control.auth.enabled).toBe(true)

    const on = await created.app.request('/api/settings', {
      method: 'PATCH',
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ control: { auth: { enabled: true } } }),
    })
    expect(on.status).toBe(200)
  })

  it('refuses a UI upload made with a bearer credential, before reading it', async () => {
    const created = await fixture()
    const token = generateAccountSecret()
    const bearer = setApiToken(created, token)
    const form = new FormData()
    form.append('file', new File([new Uint8Array([1, 2, 3])], 'ui.zip'))

    const response = await created.app.request('/api/settings/ui', { method: 'POST', body: form, headers: { authorization: `Bearer ${bearer}` } })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'SESSION_REQUIRED' })
  })

  it('rejects a UI upload with no file field', async () => {
    const created = await fixture()
    const form = new FormData()
    form.append('notAFile', 'x')

    const response = await created.app.request('/api/settings/ui', { method: 'POST', body: form })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'MISSING_FILE' })
  })

  it('rejects an upload that is not a zip archive', async () => {
    const created = await fixture()
    const form = new FormData()
    form.append('file', new File(['not a zip'], 'ui.zip', { type: 'application/zip' }))

    const response = await created.app.request('/api/settings/ui', { method: 'POST', body: form })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_UI' })
  })

  it('installs a real archive and reverts back to the stock UI', async () => {
    const created = await fixture()
    const zip = await makeZip(path.join(created.dir, 'ui.zip'), {
      'index.html': '<!doctype html><title>mine</title>',
      'ui.json': JSON.stringify({ name: 'my-panel', version: '2.0.0' }),
    })

    const form = new FormData()
    form.append('file', new File([fs.readFileSync(zip)], 'my-panel.zip', { type: 'application/zip' }))
    const response = await created.app.request('/api/settings/ui', { method: 'POST', body: form })

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ ok: true, meta: { name: 'my-panel' } })
    expect(created.ui.custom).toBe(true)
    expect(fs.readdirSync(created.dir).filter(name => name.startsWith('.ui-upload-'))).toEqual([])

    const reverted = await created.app.request('/api/settings/ui', { method: 'DELETE' })
    expect(reverted.status).toBe(200)
    expect(await reverted.json()).toMatchObject({ ok: true, removed: true })
    expect(created.ui.custom).toBe(false)
  })

  it('refuses an upload that declares an impossible size', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/settings/ui', {
      method: 'POST',
      headers: { 'content-length': String(200 * 1024 * 1024) },
      body: 'ignored',
    })

    expect(response.status).toBe(413)
    expect(await response.json()).toMatchObject({ code: 'UPLOAD_TOO_LARGE' })
  })
})

describe('lifecycle routes', () => {
  it('starts and stops everything', async () => {
    const created = await withServer({ views: [makeView('web')] })
    const calls: string[] = []
    created.supervisor.startAll = async () => {
      calls.push('start')
    }
    created.supervisor.stopAll = async () => {
      calls.push('stop')
    }

    expect((await request(created.app, '/api/servers/start-all', 'POST')).status).toBe(200)
    expect((await request(created.app, '/api/servers/stop-all', 'POST')).status).toBe(200)
    expect(calls).toEqual(['start', 'stop'])
  })

  /** `actor: 'boot'` gates the "crashed while away" report, so a person's start-all must not claim it. */
  it('records who asked for start-all, keeping boot for the boot path', async () => {
    const created = await withServer({ views: [makeView('web')] })
    const seen: Array<{ actor?: string }> = []
    created.supervisor.startAll = async (options?: { actor?: string }) => {
      seen.push(options ?? {})
    }

    await request(created.app, '/api/servers/start-all', 'POST')
    expect(seen.at(-1), 'a route call is not boot').not.toEqual({ actor: 'boot' })

    expect(seen.at(-1)).toEqual({ actor: 'user', via: 'open' })
  })

  it('passes withPersistent to stop-all only when it is asked for', async () => {
    const created = await withServer({ views: [makeView('web')] })
    const seen: Array<{ withPersistent?: boolean } | undefined> = []
    created.supervisor.stopAll = async (options?: { withPersistent?: boolean }) => {
      seen.push(options)
    }

    const bare = await request(created.app, '/api/servers/stop-all', 'POST')
    expect(bare.status).toBe(200)

    const asked = await request(created.app, '/api/servers/stop-all?withPersistent=true', 'POST')
    expect(asked.status).toBe(200)

    expect(seen).toMatchObject([{ withPersistent: false, actor: 'user' }, { withPersistent: true, actor: 'user' }])
  })
})

describe('an unmatched api path', () => {
  it('answers the JSON envelope with a 404, never the UI', async () => {
    const created = await fixture()

    // The fixture has a real stock UI dir, so without the guard this is a 200 HTML page.
    const response = await request(created.app, '/api/servres')
    expect(response.status).toBe(404)
    expect(response.headers.get('content-type')).toContain('application/json')
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' })
  })

  it('keeps serving the UI for a real client-side route', async () => {
    const created = await fixture()

    const response = await request(created.app, '/global/settings')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/html')
    expect(await response.text()).toContain('stock')
  })
})

describe('server event stream', () => {
  it('404s an unknown server, and streams the snapshot plus the buffered lines', async () => {
    const created = await withServer({ views: [makeView('web')] })
    for (let index = 0; index < 3; index++)
      created.logFiles.append('web', { ts: index, stream: 'stdout', text: `line-${index}` })
    created.logFiles.flush()
    const persisted = await created.logFiles.readTail('web', 200)
    created.supervisor.logLines = id => (id === 'web' ? persisted : [])

    expect((await request(created.app, '/api/servers/ghost/stream')).status).toBe(404)

    const response = await created.app.request('/api/servers/web/stream')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toContain('text/event-stream')

    const reader = response.body!.getReader()
    const decoder = new TextDecoder()
    let text = ''
    const deadline = Date.now() + 2000
    while (Date.now() < deadline && !text.includes('event: log')) {
      const chunk = await Promise.race([
        reader.read(),
        new Promise<null>(resolve => setTimeout(resolve, Math.max(1, deadline - Date.now()), null)),
      ])
      if (chunk === null || chunk.done)
        break
      text += decoder.decode(chunk.value, { stream: true })
    }
    await reader.cancel().catch(() => {})

    expect(text).toContain('event: server')
    expect(text).toContain('event: log')
    expect(text).toContain('line-2')
  })
})

describe('backups route: archives', () => {
  it('reports a created archive and the list it belongs to', async () => {
    const created = await fixture()
    const seen: unknown[] = []
    created.backups.create = async (options) => {
      seen.push(options)
      return { ok: true, file: { name: 'x.zip', sizeBytes: 12, createdAt: 1, encrypted: false } }
    }

    const response = await request(created.app, '/api/backups', 'POST', {})
    expect(response.status).toBe(201)
    expect(await response.json()).toMatchObject({ file: { name: 'x.zip' } })

    const selected = await request(created.app, '/api/backups', 'POST', { include: ['config', 'data:/srv/a'] })
    expect(selected.status).toBe(201)
    expect(seen.at(-1)).toMatchObject({ include: ['config', 'data:/srv/a'] })
  })

  /** Asserted on the archive bytes: a stubbed `create` would pass with the ids in the wrong field. */
  it('leaves an excluded item out of the archive a POST creates', async () => {
    const created = await fixture()

    const response = await request(created.app, '/api/backups', 'POST', { exclude: ['workspace:default:servers'] })
    expect(response.status).toBe(201)
    const body = await response.json() as { file: { name: string } }

    const names = (await listZip(path.join(created.backups.directory, body.file.name))).map(entry => entry.name)
    expect(names, 'the excluded file must not be in the archive').not.toContain('workspaces/default/servers.config.json')
    expect(names, 'its siblings are still captured').toContain('workspaces/default/settings.json')
    expect(names).toContain('global/settings.json')
  })

  it('applies an exclusion after an include, the way the CLI does', async () => {
    const created = await fixture()

    const response = await request(created.app, '/api/backups', 'POST', {
      include: ['global:settings', 'global:secrets'],
      exclude: ['global:secrets'],
    })
    expect(response.status).toBe(201)
    const body = await response.json() as { file: { name: string } }

    const names = (await listZip(path.join(created.backups.directory, body.file.name))).map(entry => entry.name)
    expect(names).toContain('global/settings.json')
    expect(names, 'the exclusion applies after the include').not.toContain('global/secrets.json')
  })

  /** Asserted on the first chunk rather than timing: an archive has no size ceiling, so it must stream. */
  it('streams a backup download instead of buffering it', async () => {
    const created = await fixture()
    fs.mkdirSync(created.backups.directory, { recursive: true })
    const archive = path.join(created.backups.directory, 'big.zip')
    await fs.promises.writeFile(archive, Buffer.alloc(4 * 1024 * 1024, 0x41))

    const download = await request(created.app, '/api/backups/big.zip/download')
    expect(download.status).toBe(200)
    expect(download.headers.get('content-disposition')).toContain('big.zip')
    expect(download.headers.get('content-length')).toBe(String(4 * 1024 * 1024))

    // A `createReadStream` body yields a 64 KiB first chunk; a buffered one arrives as one 4 MiB chunk.
    // Both are `ReadableStream`s, so only the chunk size tells them apart.
    const reader = download.body!.getReader()
    const first = await reader.read()
    await reader.cancel()
    expect(first.value!.byteLength, 'the whole archive arrived in one chunk, so it was buffered').toBeLessThan(4 * 1024 * 1024)
  })

  it('downloads and deletes a real archive on disk', async () => {
    const created = await fixture()
    fs.mkdirSync(created.backups.directory, { recursive: true })
    const archive = path.join(created.backups.directory, 'x.zip')
    fs.writeFileSync(archive, 'zipbytes')

    const download = await request(created.app, '/api/backups/x.zip/download')
    expect(download.status).toBe(200)
    expect(download.headers.get('content-type')).toBe('application/zip')
    expect(download.headers.get('content-disposition')).toContain('x.zip')
    expect(await download.text()).toBe('zipbytes')

    const removed = await request(created.app, '/api/backups/x.zip', 'DELETE')
    expect(removed.status).toBe(200)
    expect(fs.existsSync(archive)).toBe(false)
  })

  it('restores from an uploaded archive with a JSON include selection', async () => {
    const created = await fixture()
    const zip = await makeZip(path.join(created.dir, 'upload.zip'), { 'manifest.json': '{}' })
    const seen: unknown[] = []
    created.backups.restore = async (_archive, options) => {
      seen.push(options)
      return plan({ applied: ['config'], reloaded: true })
    }

    const form = new FormData()
    form.append('file', new File([fs.readFileSync(zip)], 'b.zip', { type: 'application/zip' }))
    form.append('include', JSON.stringify(['config']))

    const response = await created.app.request('/api/backups/restore', { method: 'POST', body: form })
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ applied: ['config'] })
    expect(seen[0]).toMatchObject({ include: ['config'], confirm: false })

    expect(fs.readdirSync(path.join(created.backups.directory, 'uploads'))).toEqual([])
  })

  it('refuses a multipart include that is not a JSON array', async () => {
    const created = await fixture()
    const zip = await makeZip(path.join(created.dir, 'upload.zip'), { 'manifest.json': '{}' })
    const form = new FormData()
    form.append('file', new File([fs.readFileSync(zip)], 'b.zip', { type: 'application/zip' }))
    form.append('include', 'not json')

    const response = await created.app.request('/api/backups/restore', { method: 'POST', body: form })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'INVALID_INCLUDE' })
  })
})

afterAll(async () => {
})

describe('accounts, from the panel', () => {
  it('creates a working account for a signed-in session, and revokes it', async () => {
    const created = await fixture({ password: 'a-good-password' })
    const cookie = await signIn(created, 'a-good-password')

    const minted = await created.app.request('/api/auth/accounts', {
      method: 'POST',
      headers: { cookie, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'deploybot', scopes: ['read', 'lifecycle'] }),
    })
    expect(minted.status).toBe(201)
    const { account, secret } = await minted.json() as { account: { id: string, scopes: string[] }, secret: string }
    expect(account.id).toBe('deploybot')
    expect(secret).toMatch(/^hh_/)

    const bearer = `deploybot:${secret}`
    const used = await created.app.request('/api/state', { headers: { authorization: `Bearer ${bearer}` } })
    expect(used.status, 'the new account authenticates the API').toBe(200)

    const revoked = await created.app.request('/api/auth/accounts/deploybot', { method: 'DELETE', headers: { cookie } })
    expect(revoked.status).toBe(200)
    const after = await created.app.request('/api/state', { headers: { authorization: `Bearer ${bearer}` } })
    expect(after.status, 'a revoked account stops working at once').toBe(401)
  })

  it('refuses to let a bearer credential create an account', async () => {
    const created = await fixture({ password: 'a-good-password' })
    const bearer = setApiToken(created, generateAccountSecret())
    const response = await created.app.request('/api/auth/accounts', {
      method: 'POST',
      headers: { 'authorization': `Bearer ${bearer}`, 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'escalated', scopes: ['admin'] }),
    })
    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ code: 'SESSION_REQUIRED' })
  })

  it('refuses a bearer credential revoking an account, and an anonymous caller revoking anything', async () => {
    const created = await fixture({ password: 'a-good-password' })
    const bearer = setApiToken(created, generateAccountSecret())

    const byCredential = await created.app.request('/api/auth/accounts/default', { method: 'DELETE', headers: { authorization: `Bearer ${bearer}` } })
    expect(byCredential.status, 'a credential may not revoke an account').toBe(403)
    expect(await byCredential.json()).toMatchObject({ code: 'SESSION_REQUIRED' })

    const anonymous = await created.app.request('/api/auth/accounts/default', { method: 'DELETE' })
    expect(anonymous.status, 'and neither may nobody').toBe(401)

    const stillWorks = await created.app.request('/api/state', { headers: { authorization: `Bearer ${bearer}` } })
    expect(stillWorks.status).toBe(200)
  })
})

/**
 * The probe spawns a shell per call, so concurrent readers share one in-flight probe and a short cache.
 * The command appends to a file, so this counts actual spawns rather than timing anything.
 */
describe('the temperature probe shares one spawn between concurrent readers', () => {
  it('shares one probe between concurrent readers, and reuses it briefly', async () => {
    const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'hh-temp-probe-'))
    const counter = path.join(dir, 'count.txt')
    const created = await fixture({ password: 'a-good-password' })
    const bearer = setApiToken(created, generateAccountSecret(), 'monitor')
    new SecretsStore(path.join(created.dir, '.hh', '.control-secrets.json'), undefined, 'global')
      .updateAccount('monitor', { scopes: ['read'] })

    const command = process.platform === 'win32'
      ? `cmd /c echo x>>"${counter}" & echo 42`
      : `echo x >> '${counter}'; echo 42`
    created.settings.updateHost({ tempCommand: command, tempCommandTimeoutMs: 5000 })
    fs.writeFileSync(counter, '')

    const spawns = (): number => fs.readFileSync(counter, 'utf8').split('\n').filter(line => line.length > 0).length

    const answers = await Promise.all(Array.from({ length: 20 }, () =>
      created.app.request('/api/host/temperature', { headers: { authorization: `Bearer ${bearer}` } })))
    for (const answer of answers) expect(answer.status).toBe(200)
    expect(spawns(), 'concurrent readers must share one probe, not spawn per request').toBe(1)

    expect((await created.app.request('/api/host/temperature', { headers: { authorization: `Bearer ${bearer}` } })).status).toBe(200)
    expect(spawns(), 'a repeat inside the window must not spawn').toBe(1)

    await fs.promises.rm(dir, { recursive: true, force: true })
  })
})
