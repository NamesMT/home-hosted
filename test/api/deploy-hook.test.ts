import type { Fixture } from './fixture'
import { createHmac } from 'node:crypto'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { makeFixture } from './fixture'

const fixtures: Fixture[] = []
afterEach(async () => {
  for (const created of fixtures.splice(0)) await created.cleanup()
})

const push = { ref: 'refs/heads/main', repository: { default_branch: 'main' } }

async function setup() {
  const created = await makeFixture({
    password: 'admin-password',
    servers: [{ id: 'web', command: 'node', deploy: { steps: [{ command: 'true' }] } }, { id: 'plain', command: 'node' }],
  })
  fixtures.push(created)
  const { secret: account } = created.globalSecrets.createAccount({ id: 'script', scopes: ['config'] })
  const manage = async (method: string, id = 'web') => {
    const answer = await created.app.request(`/api/servers/${id}/deploy-hook`, { method, headers: { authorization: `Bearer script:${account}` } })
    return { status: answer.status, body: await answer.json() as Record<string, string> }
  }
  const deploy = vi.spyOn(created.supervisor, 'deploy')
  const note = vi.spyOn(created.supervisor, 'noteRefusedHook')
  /** As a Git host sends it: no account, only the signature. */
  const deliver = async (secret: string, body: unknown = push, path = '/_hook/deploy/default/web', headers: Record<string, string> = {}) => {
    const text = JSON.stringify(body)
    const answer = await created.app.request(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-github-event': 'push', 'x-hub-signature-256': `sha256=${createHmac('sha256', secret).update(text).digest('hex')}`, ...headers },
      body: text,
    })
    return { status: answer.status, body: await answer.json() as Record<string, unknown> }
  }
  return { created, manage, deliver, deploy, note }
}

describe('a push webhook', () => {
  it('deploys on a signed push, and is recorded as one', async () => {
    const { created, manage, deliver, deploy } = await setup()
    const { status, body } = await manage('PUT')
    expect(status).toBe(200)
    expect(body.path).toBe('/_hook/deploy/default/web')
    expect(await deliver(body.secret!)).toEqual({ status: 202, body: { ok: true, queued: false } })
    expect(deploy).toHaveBeenCalledWith('web', { actor: 'agent', via: 'hook' })
    expect(JSON.stringify(created.store.getServer('web')), 'the secret is not in the config').not.toContain(body.secret)
  })

  it('refuses a wrong signature and an unknown server alike, and tells only the owner', async () => {
    const { manage, deliver, deploy, note } = await setup()
    await manage('PUT')
    const wrong = await deliver('guess')
    expect(wrong).toMatchObject({ status: 401, body: { code: 'HOOK_REFUSED' } })
    expect(note).toHaveBeenCalledWith('web')
    for (const path of ['/_hook/deploy/default/plain', '/_hook/deploy/default/none', '/_hook/deploy/nowhere/web', '/_hook/deploy/default/constructor'])
      expect(await deliver('guess', push, path), path).toEqual(wrong)
    expect(deploy).not.toHaveBeenCalled()
  })

  it('reads an oversized or broken-off delivery the same whether or not a webhook exists', async () => {
    const { created, manage } = await setup()
    await manage('PUT')
    const send = async (id: string, pull: (controller: ReadableStreamDefaultController<Uint8Array>) => void) => {
      const answer = await created.app.request(new Request(`http://localhost/_hook/deploy/default/${id}`, { method: 'POST', body: new ReadableStream({ pull }), duplex: 'half' } as RequestInit))
      return { status: answer.status, body: await answer.json() as Record<string, unknown> }
    }
    const oversized = (controller: ReadableStreamDefaultController<Uint8Array>): void => controller.enqueue(new Uint8Array(1024 * 1024))
    const broken = (controller: ReadableStreamDefaultController<Uint8Array>): void => controller.error(new Error('gone'))
    for (const id of ['web', 'none']) {
      expect(await send(id, oversized), id).toMatchObject({ status: 413, body: { code: 'PAYLOAD_TOO_LARGE' } })
      expect(await send(id, broken), id).toMatchObject({ status: 400, body: { code: 'BODY_INCOMPLETE' } })
    }
  })

  it('ends the old secret when it is replaced, and every one when it is switched off', async () => {
    const { manage, deliver } = await setup()
    const first = (await manage('PUT')).body.secret!
    const second = (await manage('PUT')).body.secret!
    expect((await deliver(first)).status).toBe(401)
    expect((await deliver(second)).status).toBe(202)
    expect((await manage('DELETE')).status).toBe(200)
    expect((await deliver(second)).status).toBe(401)
  })

  it('answers a ping and another branch without deploying, and follows hookBranch', async () => {
    const { created, manage, deliver, deploy } = await setup()
    const secret = (await manage('PUT')).body.secret!
    expect(await deliver(secret, {}, undefined, { 'x-github-event': 'ping' })).toEqual({ status: 200, body: { ok: true, ignored: 'ping' } })
    created.store.updateServer('web', { deploy: { steps: [{ command: 'true' }], hookBranch: 'release' } })
    expect((await deliver(secret)).status).toBe(200)
    expect(deploy).not.toHaveBeenCalled()
    // A client that predates the field keeps it; an empty one clears it.
    created.store.updateServer('web', { deploy: { steps: [{ command: 'true' }] } })
    expect((await deliver(secret, { ...push, ref: 'refs/heads/release' })).status).toBe(202)
    created.store.updateServer('web', { deploy: { steps: [{ command: 'true' }], hookBranch: '' } })
    expect((await deliver(secret)).status).toBe(202)
  })

  it('needs deploy steps, a known server and the config scope to be set up', async () => {
    const { created, manage } = await setup()
    expect(await manage('PUT', 'plain')).toMatchObject({ status: 400, body: { code: 'NO_DEPLOY' } })
    expect((await manage('PUT', 'none')).status).toBe(404)
    const { secret } = created.globalSecrets.createAccount({ id: 'operator', scopes: ['lifecycle'] })
    expect((await created.app.request('/api/servers/web/deploy-hook', { method: 'PUT', headers: { authorization: `Bearer operator:${secret}` } })).status).toBe(403)
  })

  it('refuses a delivery larger than a push can be', async () => {
    const { created, manage } = await setup()
    await manage('PUT')
    const answer = await created.app.request('/_hook/deploy/default/web', { method: 'POST', headers: { 'content-length': String(6 * 1024 * 1024) }, body: 'x' })
    expect(answer.status).toBe(413)
  })
})
