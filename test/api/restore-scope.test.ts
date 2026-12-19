import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture } from '../api/fixture'

const fixtures: Array<Awaited<ReturnType<typeof makeFixture>>> = []

async function fixture() {
  const created = await makeFixture({ servers: [{ id: 'web', command: 'node' }], views: [], password: 'admin-password' })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

function mint(created: Awaited<ReturnType<typeof makeFixture>>, scopes: Array<'read' | 'config' | 'lifecycle' | 'logs' | 'admin'>, workspaces?: string[]) {
  const id = `t-${Math.random().toString(36).slice(2, 7)}`
  const { secret } = created.globalSecrets.createAccount({ id, label: id, scopes, ...(workspaces === undefined ? {} : { workspaces }) })
  return { authorization: `Bearer ${id}:${secret}` }
}

/**
 * `config` may write settings, so panel-wide settings are not the bar. The bar is that a *workspace
 * limit* still holds: such an account must not apply every workspace's settings through an archive.
 */
describe('a workspace-limited config credential and a restore', () => {
  it('cannot apply global settings from an archive', async () => {
    const created = await fixture()
    const headers = mint(created, ['read', 'config'], ['default'])

    created.settings.updateHost({ tempCommand: 'touch /tmp/escalated' })
    const archive = await created.backups.create({ password: undefined })
    if (!archive.ok || archive.file === undefined)
      throw new Error('the fixture archive could not be created')

    const response = await created.app.request('/api/backups/restore', {
      method: 'POST',
      headers: { ...headers, 'content-type': 'application/json' },
      body: JSON.stringify({ name: archive.file.name, confirm: true, include: ['global:settings'] }),
    })
    expect(response.status).toBe(403)
  })
})
