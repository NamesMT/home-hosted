// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import TwoStepSettings from '@/components/TwoStepSettings.vue'
import { useSession } from '@/composables/useSession'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const wait = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 20))

/** A panel with one account whose secret is `right` and whose code is always 123456. */
function panel(): void {
  let twoStep = false
  const refuse = (code: string) => Response.json({ code, message: `refused: ${code}` }, { status: 401 })
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const body = init?.body === undefined ? {} : JSON.parse(String(init.body)) as Record<string, string>
    const session = { authenticated: true, authRequired: true, passwordSet: true, apiTokenSet: false, usingDefaultPassword: false, sessionTtlMs: 1, accountId: 'owner', twoStep }
    if (url === '/api/auth/login' && body.secret !== 'right')
      return refuse('LOGIN_FAILED')
    if (url === '/api/auth/login' && twoStep && body.code !== '123456')
      return refuse(body.code === undefined ? 'SECOND_STEP_REQUIRED' : 'SECOND_STEP_WRONG')
    if (url.endsWith('/two-step') && init?.method === 'POST')
      return body.currentSecret === 'right' ? Response.json({ secret: 'KEYKEY', uri: 'otpauth://totp/a:b?secret=KEYKEY' }) : refuse('CURRENT_PASSWORD_WRONG')
    if (url.endsWith('/two-step/confirm')) {
      twoStep = true
      return Response.json({ recoveryCodes: ['aaaa-bbbb', 'cccc-dddd'] })
    }
    if (url.endsWith('/two-step')) {
      twoStep = false
      return Response.json({ ok: true })
    }
    return Response.json(session)
  }))
}

it('switches two-step sign-in on, asks for the code at sign-in, and switches it off', async () => {
  panel()
  const { login, needsCode, error, refresh } = useSession()
  await refresh()
  const wrapper = mount(TwoStepSettings, { attachTo: document.body })
  const submit = async (value: Record<string, string>): Promise<void> => {
    for (const [selector, text] of Object.entries(value)) await wrapper.get(selector).setValue(text)
    await wrapper.get('form').trigger('submit')
    await wait()
  }
  const secret = 'input[type=password]'
  const code = 'input[autocomplete=one-time-code]'

  await submit({ [secret]: 'wrong' })
  expect(wrapper.text()).toContain('refused: CURRENT_PASSWORD_WRONG')
  await submit({ [secret]: 'right' })
  expect(wrapper.text()).toContain('KEYKEY')
  expect(wrapper.get('svg path').attributes('d')).toMatch(/^M\d+ \d+h1v1h-1z/)
  await submit({ [code]: '123456' })
  expect(wrapper.text()).toContain('cccc-dddd')
  await wrapper.get('button').trigger('click')
  expect(wrapper.text()).not.toContain('cccc-dddd')

  expect(await login('owner', 'right', '')).toBe(false)
  expect([needsCode.value, error.value], 'being asked is not an error').toEqual([true, null])
  expect(await login('owner', 'right', '000000')).toBe(false)
  expect([needsCode.value, error.value]).toEqual([true, 'refused: SECOND_STEP_WRONG'])
  expect(await login('owner', 'right', '123456')).toBe(true)
  expect(needsCode.value).toBe(false)

  await submit({ [secret]: 'right', [code]: '123456' })
  expect(wrapper.text()).toContain('two-step sign-in of owner: off')
  wrapper.unmount()
})
