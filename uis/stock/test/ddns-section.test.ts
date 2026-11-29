// @vitest-environment happy-dom
import type { DdnsView } from '@shared/contracts'
import type { DraftConfig } from '@shared/ddns-form'
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import { reactive, ref } from 'vue'
import DdnsSection from '../src/components/settings/DdnsSection.vue'

const VIEW: DdnsView = {
  config: {
    enabled: true,
    intervalMs: 300_000,
    ttl: 1,
    ipv4: { enabled: true, url: '' },
    ipv6: { enabled: true, url: '' },
    accounts: [{ id: 'main', provider: 'cloudflare', label: '' }],
    domains: [
      { host: 'one.example.com', account: 'main', types: ['A'], proxied: false, enabled: true },
      { host: 'two.example.com', account: 'main', types: ['A'], proxied: false, enabled: true },
    ],
  },
  status: { enabled: true, running: false, lastRunAt: null, lastResult: null, ipv4: null, ipv6: null, records: [] },
  providers: [{
    id: 'cloudflare',
    label: 'Cloudflare',
    docsUrl: 'https://example.com',
    families: ['A', 'AAAA'],
    fields: [{ key: 'apiToken', label: 'API token', hint: '', optional: false }],
    ttl: true,
    proxied: true,
    txt: false,
  }],
  credentials: [],
}

vi.mock('@/lib/api', async importOriginal => ({
  ...(await importOriginal<typeof import('@/lib/api')>()),
  fetchDdns: async () => VIEW,
}))

vi.mock('@/composables/useWorkspaces', () => ({
  useWorkspaces: () => ({
    activeId: ref('default'),
    selected: ref({ ddns: VIEW.status }),
  }),
}))

function mountSection() {
  const patch = ref<PendingConfig>(null)
  const baseline = ref<DraftConfig | null>(null)
  const host = reactive({ patch, baseline })
  const wrapper = mount({
    components: { DdnsSection },
    setup: () => ({ host }),
    template: '<DdnsSection v-model:patch="host.patch" v-model:baseline="host.baseline" />',
  }, {
    global: { stubs: { Modal: { template: '<div><slot /><slot name="footer" /></div>' } } },
  })
  return { wrapper, patch, baseline }
}

type PendingConfig = DdnsView['config'] | null

async function settle(): Promise<void> {
  await Promise.resolve()
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
}

describe('the DDNS section after a hostname is removed', () => {
  it('still publishes a patch for the next edit', async () => {
    const { wrapper, patch } = mountSection()
    await settle()

    const hostValues = (): string[] => wrapper.findAll('input').map(input => (input.element as HTMLInputElement).value)
    expect(hostValues()).toContain('one.example.com')

    // Scoped to the row: the accounts list has a disabled Remove of its own.
    const row = wrapper.findAll('li').find(node => node.findAll('input').some(input => (input.element as HTMLInputElement).value === 'one.example.com'))
    expect(row, 'the section rendered no row for the first hostname').toBeDefined()
    const remove = row!.findAll('button').find(button => button.text() === 'Remove')
    expect(remove, 'the hostname row has no Remove button').toBeDefined()
    await remove!.trigger('click')
    await settle()

    expect(hostValues(), 'the removed hostname is still on the page').not.toContain('one.example.com')
    expect(patch.value, 'the removal never reached the patch').not.toBeNull()
    expect(patch.value?.domains).toHaveLength(1)

    const ipv6 = wrapper.findAll('label').find(node => node.text().startsWith('Detect IPv6'))
    expect(ipv6, 'no "Detect IPv6" label').toBeDefined()
    await ipv6!.trigger('click')
    await settle()

    expect(patch.value, 'the section stopped publishing after a removal').not.toBeNull()
    expect(patch.value?.ipv6.enabled, 'the toggle after a removal never reached the patch').toBe(false)

    wrapper.unmount()
  })
})
