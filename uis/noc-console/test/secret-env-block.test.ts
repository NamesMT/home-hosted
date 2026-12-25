// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import SecretEnvBlock from '../src/components/SecretEnvBlock.vue'

afterEach(() => vi.unstubAllGlobals())

it('says that a running server keeps its old value, and stops saying it once another process runs', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })))
  const props = { serverId: 'app', workspaceId: 'default', declared: ['API_KEY'], savedDeclared: ['API_KEY'], setNames: [], pid: null as number | null }
  const wrapper = mount(SecretEnvBlock, { props })
  const store = async () => {
    await wrapper.find('input').setValue('v')
    await wrapper.find('input').trigger('keydown', { key: 'Enter' })
    await vi.waitFor(() => expect(wrapper.text()).toContain('API_KEY was stored'))
  }
  await store()
  expect(wrapper.text()).not.toContain('until you restart')
  await wrapper.setProps({ pid: 4242 })
  await store()
  await vi.waitFor(() => expect(wrapper.text()).toContain('until you restart'))
  await wrapper.setProps({ pid: 5151 })
  expect(wrapper.text()).not.toContain('until you restart')
  wrapper.unmount()
})
