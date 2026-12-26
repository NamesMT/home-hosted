// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import DeployHookBlock from '../src/components/server/DeployHookBlock.vue'

afterEach(() => vi.unstubAllGlobals())

it('shows the address and the secret once it was set up, and needs deploy steps first', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ path: '/_hook/deploy/default/app', secret: 'hhk_x' }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', fetch)
  const wrapper = mount(DeployHookBlock, { props: { serverId: 'app', workspaceId: 'default', active: false, deployable: false } })
  expect(wrapper.find('button').exists()).toBe(false)
  await wrapper.setProps({ deployable: true })
  await wrapper.find('button').trigger('click')
  await flushPromises()
  expect(fetch.mock.calls[0]).toEqual(['/api/servers/app/deploy-hook?workspace=default', expect.objectContaining({ method: 'PUT' })])
  expect(wrapper.text()).toContain('hhk_x')
  expect(wrapper.text()).toContain(new URL('/_hook/deploy/default/app', window.location.origin).href)
  expect(wrapper.emitted('changed')).toHaveLength(1)
  wrapper.unmount()
})
