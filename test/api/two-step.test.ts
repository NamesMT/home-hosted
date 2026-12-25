import type { Fixture } from './fixture'
import fs from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { totpCode } from '../support/totp'
import { makeFixture } from './fixture'

const SECRET = 'correct-horse'
let panel: Fixture

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 0, 1) })
  panel = await makeFixture({ password: SECRET })
})

afterEach(async () => {
  vi.useRealTimers()
  await panel.cleanup()
})

const later = (ms: number): void => void vi.setSystemTime(Date.now() + ms)

async function send(method: string, url: string, body: unknown, headers: Record<string, string> = {}) {
  const response = await panel.app.request(url, { method, headers: { 'content-type': 'application/json', ...headers }, ...(method === 'GET' ? {} : { body: JSON.stringify(body) }) })
  return { status: response.status, body: await response.json() as Record<string, any>, retryAfter: response.headers.get('retry-after'), cookie: response.headers.get('set-cookie')?.split(';')[0] ?? '' }
}

const signIn = async (code?: string, secret = SECRET) => await send('POST', '/api/auth/login', { id: 'default', secret, ...(code === undefined ? {} : { code }) })
const bearer = async () => (await send('GET', '/api/state', null, { authorization: `Bearer default:${SECRET}` })).status

/** Signs in and switches it on; answers what the person keeps. */
async function switchOn() {
  const { cookie } = await signIn()
  const setup = await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: SECRET }, { cookie })
  expect(setup.status).toBe(200)
  const on = await send('POST', '/api/auth/accounts/me/two-step/confirm', { code: totpCode(setup.body.secret) }, { cookie })
  expect(on.status).toBe(200)
  return { cookie, key: setup.body.secret as string, recoveryCodes: on.body.recoveryCodes as string[] }
}

describe('two-step sign-in', () => {
  it('is on only after a code made with the new secret, and only with the current one proven', async () => {
    const { cookie } = await signIn()
    expect(await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: 'wrong' }, { cookie })).toMatchObject({ status: 401, body: { code: 'CURRENT_PASSWORD_WRONG' } })
    const setup = await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: SECRET }, { cookie })
    expect(setup.body.uri).toContain(`secret=${setup.body.secret}`)
    expect(await send('POST', '/api/auth/accounts/me/two-step/confirm', { code: '000000' }, { cookie })).toMatchObject({ status: 401, body: { code: 'SECOND_STEP_WRONG' } })
    for (let index = 0; index < 4; index++) await send('POST', '/api/auth/accounts/me/two-step/confirm', { code: '000000' }, { cookie })
    expect((await send('POST', '/api/auth/accounts/me/two-step/confirm', { code: totpCode(setup.body.secret) }, { cookie })).status, 'dropped after five wrong codes').toBe(401)
    const again = await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: SECRET }, { cookie })
    setup.body = again.body
    later(11 * 60_000)
    expect((await send('POST', '/api/auth/accounts/me/two-step/confirm', { code: totpCode(setup.body.secret) }, { cookie })).status, 'too old').toBe(401)
    expect((await signIn()).status).toBe(200)
  })

  it('asks for the code after the secret alone, takes each code once, and says who is signed in', async () => {
    const other = await signIn()
    const { cookie, key } = await switchOn()
    expect((await send('GET', '/api/auth/session', null, { cookie })).body).toMatchObject({ authenticated: true, accountId: 'default', twoStep: true })
    expect((await send('GET', '/api/auth/session', null, { cookie: other.cookie })).body.authenticated, 'its other sessions ended').toBe(false)

    expect(await signIn()).toMatchObject({ status: 401, cookie: '', body: { code: 'SECOND_STEP_REQUIRED' } })
    expect(await signIn(undefined, 'wrong')).toMatchObject({ status: 401, body: { code: 'LOGIN_FAILED' } })
    expect(await signIn(totpCode(key)), 'the code that switched it on').toMatchObject({ status: 401, body: { code: 'SECOND_STEP_WRONG' } })
    later(30_000)
    const code = totpCode(key)
    expect(await signIn(code, 'wrong')).toMatchObject({ body: { code: 'LOGIN_FAILED' } })
    expect((await signIn(` ${code.slice(0, 3)} ${code.slice(3)}`)).status).toBe(200)
    expect((await signIn(code)).status).toBe(401)
  })

  it('refuses the bearer credential without locking its address out', async () => {
    expect(await bearer()).toBe(200)
    const { key } = await switchOn()
    for (let index = 0; index < 30; index++) expect(await bearer()).toBe(401)
    later(30_000)
    expect((await signIn(totpCode(key))).status).toBe(200)
  })

  it('takes each recovery code once, stores only hashes, and tells the owner', async () => {
    const notices: string[] = []
    panel.auth.onNotice = line => void notices.push(line)
    const { recoveryCodes } = await switchOn()
    expect(recoveryCodes).toHaveLength(10)
    const stored = fs.readFileSync(panel.globalSecrets.path, 'utf8')
    for (const code of recoveryCodes) expect(stored).not.toContain(code)
    expect((await signIn(recoveryCodes[3]!.toUpperCase())).status).toBe(200)
    expect((await signIn(recoveryCodes[3])).status).toBe(401)
    expect(notices).toEqual(['account "default" used a recovery code; 9 left'])
  })

  it('pauses the second step after five wrong codes, whatever the address, and longer each time', async () => {
    const notices: string[] = []
    panel.auth.onNotice = line => void notices.push(line)
    const { cookie, key } = await switchOn()
    let address = 0
    const guess = (code: string) => panel.auth.login('default', SECRET, `203.0.113.${address++}`, code)
    for (let index = 0; index < 5; index++) expect(guess('000000')).toMatchObject({ code: 'SECOND_STEP_WRONG' })
    later(30_000)
    expect(guess(totpCode(key)), 'a right one too').toMatchObject({ status: 429, code: 'LOGIN_THROTTLED' })
    expect(notices).toEqual([expect.stringContaining('someone with the secret of account "default" entered 5 wrong codes')])
    later(31_000)
    for (let index = 0; index < 5; index++) guess('000000')
    later(61_000)
    expect(guess(totpCode(key))).toMatchObject({ status: 429 })
    expect(await send('DELETE', '/api/auth/accounts/me/two-step', { currentSecret: SECRET, code: totpCode(key) }, { cookie })).toMatchObject({ status: 429, retryAfter: '59' })
    later(60_000)
    expect(guess(totpCode(key))).toMatchObject({ ok: true })

    for (let index = 0; index < 5; index++) guess('000000')
    later(30_000)
    for (let index = 0; index < 30; index++) expect(panel.auth.login('default', SECRET, '198.51.100.1', totpCode(key))).toMatchObject({ status: 429 })
    panel.auth.setAccountSecret('default', 'another-one')
    expect(panel.auth.login('default', 'another-one', '198.51.100.1', totpCode(key)), 'a new secret starts over, and the pause locked no address out').toMatchObject({ ok: true })
  })

  it('needs the secret and a code to go off, and never answers its own secret again', async () => {
    const { cookie, key } = await switchOn()
    expect(await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: SECRET }, { cookie })).toMatchObject({ status: 409, body: { code: 'TWO_STEP_ON' } })
    const list = await send('GET', '/api/auth/accounts', null, { cookie })
    expect(list.body.accounts[0].twoStep).toBe(true)
    expect(JSON.stringify(list.body)).not.toContain(key)
    later(30_000)
    expect((await send('DELETE', '/api/auth/accounts/me/two-step', { currentSecret: 'wrong', code: totpCode(key) }, { cookie })).status).toBe(401)
    expect((await send('DELETE', '/api/auth/accounts/me/two-step', { currentSecret: SECRET, code: '000000' }, { cookie })).status).toBe(401)
    expect((await send('DELETE', '/api/auth/accounts/me/two-step', { currentSecret: SECRET, code: totpCode(key) }, { cookie })).status).toBe(200)
    expect((await send('GET', '/api/auth/session', null, { cookie })).body).toMatchObject({ authenticated: true, twoStep: false })
    expect((await signIn()).status).toBe(200)
    expect(await bearer()).toBe(200)
  })

  it('stays on when the account gets a new secret, and when its record is damaged', async () => {
    const { cookie } = await switchOn()
    expect((await send('POST', '/api/auth/accounts/me/secret', { currentSecret: SECRET, newSecret: 'battery staple' }, { cookie })).status).toBe(200)
    expect((await signIn(undefined, 'battery staple')).body.code).toBe('SECOND_STEP_REQUIRED')

    const file = panel.globalSecrets.path
    for (const damaged of [null, true, { secret: 5, recovery: 'x' }]) {
      const stored = JSON.parse(fs.readFileSync(file, 'utf8'))
      stored.accounts[0].twoStep = damaged
      fs.writeFileSync(file, JSON.stringify(stored))
      panel.globalSecrets.load()
      expect((await signIn(undefined, 'battery staple')).body.code).toBe('SECOND_STEP_REQUIRED')
      expect((await signIn(totpCode('AAAAAAAA'), 'battery staple')).status).not.toBe(200)
    }
  })

  it('refuses a request whose session ended while its body was on the way', async () => {
    const { cookie } = await signIn()
    const setup = await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: SECRET }, { cookie })
    const slow = async (url: string, body: unknown) => {
      let release = (): void => {}
      const stream = new ReadableStream({
        start(controller) {
          release = () => {
            controller.enqueue(new TextEncoder().encode(JSON.stringify(body)))
            controller.close()
          }
        },
      })
      const answer = panel.app.request(url, { method: 'POST', headers: { 'content-type': 'application/json', cookie }, body: stream, duplex: 'half' } as RequestInit)
      await new Promise(resolve => setTimeout(resolve, 20))
      return { release, answer }
    }
    const held = [await slow('/api/auth/accounts/me/two-step/confirm', { code: totpCode(setup.body.secret) }), await slow('/api/auth/accounts', { id: 'keeps-access', scopes: ['admin'] })]
    panel.auth.setAccountSecret('default', 'rotated-secret')
    for (const { release, answer } of held) {
      release()
      expect((await answer).status).toBe(401)
    }
    expect(panel.globalSecrets.account('default')?.twoStep).toBeUndefined()
    expect(panel.globalSecrets.account('keeps-access')).toBeNull()
  })

  it('is refused for the account programs share', async () => {
    panel.globalSecrets.createAccount({ id: 'agents', scopes: ['read'], secret: SECRET })
    const { cookie } = await send('POST', '/api/auth/login', { id: 'agents', secret: SECRET })
    expect(await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: SECRET }, { cookie })).toMatchObject({ status: 409, body: { code: 'PROGRAM_ACCOUNT' } })
  })

  it('is for a signed-in session, not for a bearer credential', async () => {
    const answer = await send('POST', '/api/auth/accounts/me/two-step', { currentSecret: SECRET }, { authorization: `Bearer default:${SECRET}` })
    expect(answer).toMatchObject({ status: 403, body: { code: 'SESSION_REQUIRED' } })
  })
})
