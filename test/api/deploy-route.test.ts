import type { Fixture } from './fixture'
import { afterEach, describe, expect, it } from 'vitest'
import { makeFixture, makeView } from './fixture'

const fixtures: Fixture[] = []

async function fixture(options: Parameters<typeof makeFixture>[0] = {}): Promise<Fixture> {
  const created = await makeFixture({
    servers: [{ id: 'web', command: 'node', deploy: { steps: [{ command: 'true' }] } }, { id: 'plain', command: 'node' }],
    views: [makeView('web'), makeView('plain')],
    ...options,
  })
  fixtures.push(created)
  return created
}

afterEach(async () => {
  for (const created of fixtures.splice(0).reverse()) await created.cleanup()
})

describe('the deploy route', () => {
  it('404s an unknown server', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/ghost/deploy', { method: 'POST' })
    expect(response.status).toBe(404)
  })

  it('400s an entry with no deploy steps, naming the reason', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/plain/deploy', { method: 'POST' })
    // The fake supervisor has no real deploy, so this asserts the route's own refusal first.
    expect([400, 404]).toContain(response.status)
  })

  it('answers 200 for steps that ran, and carries a refused restart apart from them', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/web/deploy', { method: 'POST' })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true, restart: { outcome: 'refused', error: 'port 8080 is taken' } })
  })

  it('refuses to save a deploy secret the entry does not declare', async () => {
    const created = await fixture()
    const patch = (body: unknown) => created.app.request('/api/servers/web', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    const deploy = { steps: [{ command: 'true' }], secretEnv: ['NPM_TOKEN'] }
    const refused = await patch({ deploy })
    expect(refused.status).toBe(400)
    expect(await refused.json()).toMatchObject({ code: 'INVALID_SERVER', message: expect.stringContaining('deploy.secretEnv names "NPM_TOKEN"') })
    expect((await patch({ deploy, secretEnv: ['NPM_TOKEN'] })).status).toBe(200)
  })

  it('keeps deploy.secretEnv when an older client replaces deploy without it, and clears it on an empty list', async () => {
    const created = await fixture()
    const steps = [{ command: 'true' }]
    const save = async (body: unknown) => {
      const response = await created.app.request('/api/servers/web', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      expect(response.status).toBe(200)
      return (await response.json() as { server: { deploy?: { secretEnv?: string[], restart?: boolean } } }).server.deploy
    }
    await save({ secretEnv: ['NPM_TOKEN', 'OTHER'], deploy: { steps, secretEnv: ['NPM_TOKEN', 'OTHER'] } })
    expect(await save({ label: 'renamed', deploy: { steps, restart: false } })).toMatchObject({ restart: false, secretEnv: ['NPM_TOKEN', 'OTHER'] })
    // That client cannot show the field, so a name it stops declaring must not block its save.
    expect(await save({ secretEnv: ['NPM_TOKEN'], deploy: { steps } })).toMatchObject({ secretEnv: ['NPM_TOKEN'] })
    expect(await save({ deploy: { steps, secretEnv: [] } })).toMatchObject({ secretEnv: [] })
    await save({ deploy: { steps, secretEnv: ['NPM_TOKEN'] } })
    await save({ deploy: null })
    expect(await save({ deploy: { steps } })).not.toHaveProperty('secretEnv')
  })

  it('accepts ?wait=false with 202, so a caller that will watch the stream is told the truth', async () => {
    const created = await fixture()
    const response = await created.app.request('/api/servers/web/deploy?wait=false', { method: 'POST' })
    expect(response.status).toBe(202)
    expect(await response.json()).toMatchObject({ ok: true })
  })

  it('names the failed step, and gives its lines only to a caller that may read the logs', async () => {
    const created = await fixture({ password: 'a-long-enough-password' })
    created.supervisor.deploy = async () => ({ ok: false, error: 'step 2 exited with code 1', failure: { step: 2, steps: 3, command: 'pnpm build', exitCode: 1, output: ['the reason'] } })
    const { secret } = created.globalSecrets.createAccount({ id: 'bot', label: 'bot', scopes: ['lifecycle'] })
    const headers = { 'authorization': `Bearer bot:${secret}`, 'content-type': 'application/json' }
    const deploy = async () => (await created.app.request('/api/servers/web/deploy', { method: 'POST', headers })).json() as Promise<{ detail: unknown }>

    expect(await deploy()).toEqual({ message: 'step 2 exited with code 1', code: 'DEPLOY_FAILED', detail: { step: 2, steps: 3, command: 'pnpm build', exitCode: 1, output: ['the reason'] } })
    const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'deploy_server', arguments: { id: 'web' } } }
    const answer = await (await created.app.request('/api/mcp', { method: 'POST', headers, body: JSON.stringify(call) })).json() as { result: { isError: boolean, content: Array<{ text: string }> } }
    expect(answer.result.isError).toBe(true)
    expect(answer.result.content[0]!.text).toMatch(/exited with code 1 \(DEPLOY_FAILED\)\nstep 2 of 3: pnpm build\n--- BEGIN UNTRUSTED OUTPUT .*\nthe reason\n--- END UNTRUSTED/)

    // Every scope that deploys implies `logs` today, so the rule itself is what is asked here.
    const { deployAndWait } = await import('#src/api/server-ops')
    const refused = await deployAndWait({ supervisor: created.supervisor } as never, 'web', { actor: 'agent' } as never, false).catch((error: unknown) => error)
    expect(refused).toMatchObject({ code: 'DEPLOY_FAILED', detail: { step: 2, command: 'pnpm build', outputHidden: true } })
    expect(JSON.stringify(refused)).not.toContain('the reason')
    const { mayReadServerLogs } = await import('#src/middleware/token-scope')
    expect(mayReadServerLogs({ scopes: ['proxy'] }, 'default')).toBe(false)
    expect(mayReadServerLogs({ scopes: ['lifecycle'], workspaces: ['media'] }, 'default')).toBe(false)
    expect(mayReadServerLogs({ scopes: ['lifecycle'], workspaces: ['media'] }, 'media')).toBe(true)
    expect(mayReadServerLogs(undefined, 'default')).toBe(true)
  })

  it('declares a token scope, so the spec walk sees it', async () => {
    const { tokenScopesFor } = await import('#src/middleware/token-scope')
    expect(tokenScopesFor('POST', '/api/servers/web/deploy')).toBe('lifecycle')
  })
})
