// @vitest-environment happy-dom
import type { ListenerDraft } from '../src/lib/proxy'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick, reactive } from 'vue'
import ListenerPanel from '../src/components/proxy/ListenerPanel.vue'
import { UNPRIVILEGED_HTTP_PORT, UNPRIVILEGED_HTTPS_PORT } from '../src/lib/proxy'

/** A nested `v-model` on a model ref silently writes nowhere, so the switch and presets must land on the draft. */

function draft(overrides: Partial<ListenerDraft> = {}): ListenerDraft {
  return { enabled: false, httpPort: 80, httpsPort: 443, email: '', staging: false, dns01: false, resolvers: '', ...overrides }
}

function mountPanel(form: ListenerDraft, emailHost: string | null = null) {
  return mount(ListenerPanel, {
    props: { form, enginePath: '/home/u/.hh/.proxy/bin/hh-caddy', emailHost, dnsAccounts: [] },
  })
}

describe('the listener panel', () => {
  it('writes the run switch back to the page’s draft', async () => {
    const form = reactive(draft())
    const wrapper = mountPanel(form)

    await wrapper.get('[role="switch"]').trigger('click')
    expect(form.enabled).toBe(true)
  })

  it('offers the unprivileged pair, and 80/443 again', async () => {
    const form = reactive(draft())
    const wrapper = mountPanel(form)
    const button = (label: string) => wrapper.findAll('button').find(node => node.text().includes(label))!

    await button(`Use ${UNPRIVILEGED_HTTP_PORT} / ${UNPRIVILEGED_HTTPS_PORT}`).trigger('click')
    expect(form.httpPort).toBe(UNPRIVILEGED_HTTP_PORT)
    expect(form.httpsPort).toBe(UNPRIVILEGED_HTTPS_PORT)

    await button('Use 80 / 443').trigger('click')
    expect(form.httpPort).toBe(80)
    expect(form.httpsPort).toBe(443)
  })

  it('explains the privileged bind, with the exact command', () => {
    const wrapper = mountPanel(draft())

    expect(wrapper.text()).toContain('needs a privileged bind')
    expect(wrapper.text()).toContain('sudo setcap \'cap_net_bind_service=+ep\' /home/u/.hh/.proxy/bin/hh-caddy')
  })

  it('asks for the ACME e-mail only when a public hostname needs one', () => {
    expect(mountPanel(draft({ email: '' }), 'gitea.example.com').text()).toContain('An e-mail is needed')
    expect(mountPanel(draft({ email: 'me@example.com' }), null).text()).not.toContain('An e-mail is needed')
  })
})

/** The ports are required, so a cleared box (`NaN`) keeps the last valid value. */
describe('clearing a port', () => {
  it('does not write NaN into the draft', async () => {
    const form = reactive(draft())
    const wrapper = mountPanel(form)
    await nextTick()

    const portInput = wrapper.findAll('input[type="number"]')[0]!
    expect((portInput.element as HTMLInputElement).value).toBe('80')
    await portInput.setValue('')
    await nextTick()

    expect(Number.isNaN(form.httpPort as number)).toBe(false)
    expect(form.httpPort).toBe(80)

    wrapper.unmount()
  })

  it('accepts a new valid port', async () => {
    const form = reactive(draft())
    const wrapper = mountPanel(form)
    await nextTick()

    await wrapper.findAll('input[type="number"]')[0]!.setValue('8080')
    await nextTick()
    expect(form.httpPort).toBe(8080)

    wrapper.unmount()
  })
})
