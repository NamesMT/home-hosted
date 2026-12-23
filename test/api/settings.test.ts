import type { Fixture } from './fixture'
import fs from 'node:fs'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { settingsSavedSchema, settingsViewSchema, workspaceSettingsSavedSchema, workspaceSettingsViewSchema } from '#src/shared/contracts'
import { makeFixture } from './fixture'

/** The settings group the parser refuses, for a refusal no request body can cause. */
const refusal = vi.hoisted(() => ({ group: null as string | null }))
vi.mock('#src/config/parse', async (importOriginal) => {
  const real = await importOriginal<typeof import('#src/config/parse')>()
  return {
    ...real,
    parseTolerant: (...args: Parameters<typeof real.parseTolerant>) =>
      args[2] === refusal.group ? { value: null, error: 'refused for the test' } : real.parseTolerant(...args),
  }
})

const fixtures: Fixture[] = []

async function app(): Promise<Fixture> {
  const created = await makeFixture()
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

function patch(created: Fixture, body: Record<string, unknown>, url = '/api/settings'): Promise<Response> {
  return Promise.resolve(created.app.request(url, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

describe('the update check setting', () => {
  it('is off on a home that never chose, and is saved and read back', async () => {
    const created = await app()
    const read = async (): Promise<unknown> => ((await (await created.app.request('/api/settings')).json()) as { control: { updateCheck?: boolean } }).control.updateCheck
    expect(await read()).toBe(false)
    expect((await patch(created, { control: { updateCheck: true } })).status).toBe(200)
    expect(await read()).toBe(true)
    expect(JSON.parse(fs.readFileSync(created.settings.path, 'utf8')).control.updateCheck).toBe(true)
  })
})

describe('a save that races a hand edit', () => {
  it('answers 409 CONFIG_CHANGED_ON_DISK and leaves the edit on disk', async () => {
    const created = await app()

    const global = fs.readFileSync(created.settings.path, 'utf8').replace('"control": {', '"control": {\n    "label": "by hand",')
    fs.writeFileSync(created.settings.path, global)
    const response = await patch(created, { backups: { keep: 4 } })
    expect(response.status).toBe(409)
    expect(((await response.json()) as { code: string }).code).toBe('CONFIG_CHANGED_ON_DISK')
    expect(fs.readFileSync(created.settings.path, 'utf8')).toBe(global)

    const workspace = `${fs.readFileSync(created.store.settingsPath, 'utf8')}\n`
    fs.writeFileSync(created.store.settingsPath, workspace)
    const workspaceResponse = await patch(created, { logs: { keep: 2 } }, '/api/settings/workspace')
    expect(workspaceResponse.status).toBe(409)
    expect(fs.readFileSync(created.store.settingsPath, 'utf8')).toBe(workspace)

    const servers = `${fs.readFileSync(created.store.path, 'utf8')}\n`
    fs.writeFileSync(created.store.path, servers)
    const serverResponse = await created.app.request('/api/servers', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: 'web', command: 'node' }),
    })
    expect(serverResponse.status).toBe(409)
    expect(fs.readFileSync(created.store.path, 'utf8')).toBe(servers)
  })
})

describe('global settings route', () => {
  it('writes the panel-wide blocks a PATCH accepts', async () => {
    const created = await app()

    const response = await patch(created, {
      host: { diskUsedPercent: 42 },
      backups: { keep: 9 },
      control: { label: 'Homelab' },
    })

    expect(response.status).toBe(200)
    const written = JSON.parse(fs.readFileSync(created.settings.path, 'utf8')) as {
      host: { diskUsedPercent: number }
      backups: { keep: number }
      control: { label: string }
    }
    expect(written.host.diskUsedPercent).toBe(42)
    expect(written.backups.keep).toBe(9)
    expect(written.control.label).toBe('Homelab')
    expect(created.settings.host.diskUsedPercent).toBe(42)
    expect(created.settings.backups.keep).toBe(9)
    expect(created.settings.control.label).toBe('Homelab')
  })

  it('leaves the file alone when a block is rejected', async () => {
    const created = await app()
    const before = fs.readFileSync(created.settings.path, 'utf8')

    expect((await patch(created, { host: { diskUsedPercent: -1 } })).status).toBe(400)
    expect(fs.readFileSync(created.settings.path, 'utf8')).toBe(before)
  })

  it('refuses a block that belongs to a workspace', async () => {
    const created = await app()
    const before = fs.readFileSync(created.settings.path, 'utf8')

    expect((await patch(created, { logs: { keep: 7 } })).status).toBe(400)
    expect((await patch(created, { notifications: { telegram: { onHost: false } } })).status).toBe(400)
    expect((await patch(created, { ddns: { enabled: true } })).status).toBe(400)
    expect(fs.readFileSync(created.settings.path, 'utf8')).toBe(before)
  })

  it('refuses a schedule scope that names nothing this panel captures', async () => {
    const created = await app()
    const before = fs.readFileSync(created.settings.path, 'utf8')

    const good = await patch(created, { backups: { schedule: { scope: { mode: 'except', ids: ['global:secrets', 'workspace:default'] } } } })
    expect(good.status).toBe(200)
    expect(created.settings.backups.schedule.scope).toEqual({ mode: 'except', ids: ['global:secrets', 'workspace:default'] })

    const after = fs.readFileSync(created.settings.path, 'utf8')
    const bad = await patch(created, { backups: { schedule: { scope: { mode: 'except', ids: ['global:secret'] } } } })
    expect(bad.status).toBe(400)
    expect((await bad.json() as { message: string }).message).toContain('global:secret')
    expect(fs.readFileSync(created.settings.path, 'utf8'), 'nothing was written').toBe(after)
    expect(before, 'and the first save had something to change').not.toBe(after)
  })

  it('clears the scope with an explicit null, back to the whole default', async () => {
    const created = await app()
    expect((await patch(created, { backups: { schedule: { scope: { mode: 'only', ids: ['global:settings'] } } } })).status).toBe(200)
    expect(created.settings.backups.schedule.scope).toEqual({ mode: 'only', ids: ['global:settings'] })

    expect((await patch(created, { backups: { schedule: { scope: null } } })).status).toBe(200)
    expect(created.settings.backups.schedule.scope, 'the key is gone, not stored as null').toBeUndefined()
  })

  it('answers the shapes the OpenAPI document describes', async () => {
    const created = await app()

    const read = settingsViewSchema(await (await created.app.request('/api/settings')).json())
    expect(read instanceof type.errors ? read.summary : 'ok').toBe('ok')

    const saved = settingsSavedSchema(await (await patch(created, { backups: { keep: 7 } })).json())
    expect(saved instanceof type.errors ? saved.summary : 'ok').toBe('ok')
  })
})

describe('workspace settings route', () => {
  it('writes one workspace\'s own blocks, into that workspace\'s file', async () => {
    const created = await app()
    const globalBefore = fs.readFileSync(created.settings.path, 'utf8')

    const response = await patch(created, {
      logs: { keep: 7 },
      notifications: { defaults: { onHost: false } },
      defaults: { autostart: true },
    }, '/api/settings/workspace')

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      id: 'default',
      settingsPath: created.store.settingsPath,
      logs: { keep: 7 },
      defaults: { autostart: true },
    })

    const written = JSON.parse(fs.readFileSync(created.store.settingsPath, 'utf8')) as {
      logs: { keep: number }
      defaults: { autostart: boolean }
      notifications: { defaults: { onHost: boolean } }
    }
    expect(written.logs.keep).toBe(7)
    expect(written.defaults.autostart).toBe(true)
    expect(written.notifications.defaults.onHost).toBe(false)
    expect(created.store.logs.keep).toBe(7)
    expect(created.store.notifications.defaults.onHost).toBe(false)
    expect(fs.readFileSync(created.settings.path, 'utf8')).toBe(globalBefore)
  })

  it('leaves the workspace file alone when a block is rejected', async () => {
    const created = await app()
    const before = fs.readFileSync(created.store.settingsPath, 'utf8')

    expect((await patch(created, { logs: { keep: 99 } }, '/api/settings/workspace')).status).toBe(400)
    expect(fs.readFileSync(created.store.settingsPath, 'utf8')).toBe(before)
  })

  it('resolves the workspace it names, and 404s one that does not exist', async () => {
    const created = await makeFixture({ workspaces: [{ id: 'staging', label: 'Staging' }] })
    fixtures.push(created)

    const staging = await (await created.app.request('/api/settings/workspace?workspace=staging')).json() as { id: string }
    expect(staging.id).toBe('staging')

    const patched = await patch(created, { logs: { keep: 2 } }, '/api/settings/workspace?workspace=staging')
    expect(patched.status).toBe(200)
    expect(created.workspaces.get('staging')!.store.logs.keep).toBe(2)
    expect(created.store.logs.keep).toBe(3)

    const unknown = await created.app.request('/api/settings/workspace?workspace=ghost')
    expect(unknown.status).toBe(404)
    expect(await unknown.json()).toMatchObject({ code: 'UNKNOWN_WORKSPACE' })
  })

  it('answers the shapes the OpenAPI document describes', async () => {
    const created = await app()

    const read = workspaceSettingsViewSchema(await (await created.app.request('/api/settings/workspace')).json())
    expect(read instanceof type.errors ? read.summary : 'ok').toBe('ok')

    const saved = workspaceSettingsSavedSchema(await (await patch(created, { logs: { keep: 7 } }, '/api/settings/workspace')).json())
    expect(saved instanceof type.errors ? saved.summary : 'ok').toBe('ok')
  })
})

describe('a patch the store refuses part of', () => {
  it('writes no workspace group when a later one is refused', async () => {
    const created = await app()
    const before = created.store.logs.keep
    const response = await patch(created, {
      logs: { keep: before === 5 ? 6 : 5 },
      notifications: { destinations: [{ id: 'hook', kind: 'webhook', url: 'not a url', enabled: true }] },
    }, '/api/settings/workspace')
    expect(response.status).toBe(400)
    expect(created.store.logs.keep).toBe(before)
  })

  it('writes no panel group when a later one is refused', async () => {
    const created = await app()
    const before = created.settings.host.intervalMs
    refusal.group = 'control'
    const response = await patch(created, { host: { intervalMs: before + 5000 }, control: { label: 'x' } })
    refusal.group = null
    expect(await response.clone().json()).toMatchObject({ message: 'control: refused for the test' })
    expect(response.status).toBe(400)
    expect(created.settings.host.intervalMs).toBe(before)
  })
})
