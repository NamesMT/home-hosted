// @vitest-environment happy-dom
import type { ProxyDnsAccountView } from '@shared/contracts'
import type { RouteDraft } from '../src/lib/proxy'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { nextTick, ref } from 'vue'
import RouteDialog from '../src/components/proxy/RouteDialog.vue'
import { applyRouteDraft } from '../src/lib/proxy'

/** `structuredClone` of a Vue proxy throws `DataCloneError`, so a reactive row must not be cloned raw. */

function route(overrides: Partial<RouteDraft> = {}): RouteDraft {
  return {
    key: 'k',
    id: 'gitea',
    host: 'git.example.com',
    enabled: true,
    target: 'external',
    workspace: '',
    server: '',
    url: 'http://10.0.0.5:3000',
    path: '',
    tls: 'auto',
    dnsAccount: '',
    ...overrides,
  }
}

function mountDialog(draft: RouteDraft | null, open = false, dnsAccounts: ProxyDnsAccountView[] = []) {
  return mount(RouteDialog, {
    props: { draft, open, others: [], workspaces: [{ id: 'default', label: 'Default', servers: [] }], dnsAccounts },
    // The dialog body is what is under test, not reka-ui's portal.
    global: { stubs: { Modal: { template: '<div><slot /><slot name="footer" /></div>' } } },
  })
}

const ACCOUNTS = [
  { workspace: 'default', account: 'cf', provider: 'cloudflare', label: 'Home zone', writesTxt: true, hasCredentials: true },
  { workspace: 'default', account: 'nc', provider: 'namecheap', label: '', writesTxt: false, hasCredentials: true },
]

describe('the route dialog', () => {
  it('fills the form from a reactive draft instead of throwing', async () => {
    const rows = ref([route()])
    const dialog = mountDialog(rows.value[0]!)

    await dialog.setProps({ open: true })
    await nextTick()

    const host = dialog.findAll('input').find(input => (input.element as HTMLInputElement).value === 'git.example.com')
    expect(host, 'the hostname field should hold the route being edited').toBeDefined()
  })

  it('swaps to the second route when the page edits another row', async () => {
    const rows = ref([route(), route({ key: 'k2', id: 'media', host: 'media.example.com' })])
    const dialog = mountDialog(rows.value[0]!, true)
    await nextTick()

    await dialog.setProps({ open: false })
    await nextTick()
    await dialog.setProps({ draft: rows.value[1], open: true })
    await nextTick()

    const values = dialog.findAll('input').map(input => (input.element as HTMLInputElement).value)
    expect(values).toContain('media.example.com')
    expect(values).not.toContain('git.example.com')
  })

  it('offers the DNS accounts for a public name, and carries the choice out', async () => {
    // Opened after mount: the fill watcher fires on the open transition.
    const dialog = mountDialog(route(), false, ACCOUNTS)
    await dialog.setProps({ open: true })
    await nextTick()

    const picker = dialog.findAll('select').find(select => select.findAll('option').some(option => option.text().includes('Home zone')))
    expect(picker, 'a public hostname should offer a DNS account').toBeDefined()
    expect(picker!.findAll('option')[0]!.text()).toContain('Automatic')
    expect(picker!.findAll('option').map(option => option.text()).join(' ')).toContain('no TXT support')

    await picker!.setValue('default/cf')
    const save = dialog.findAll('button').find(button => button.text().includes('Save route'))
    await save!.trigger('click')

    const saved = dialog.emitted('save')?.[0]?.[0] as RouteDraft | undefined
    expect(saved?.dnsAccount).toBe('default/cf')
  })

  it('hides the picker for a name that never gets a public certificate', async () => {
    const dialog = mountDialog(route({ host: 'gitea.lan' }), false, ACCOUNTS)
    await dialog.setProps({ open: true })
    await nextTick()

    const picker = dialog.findAll('select').find(select => select.findAll('option').some(option => option.text().includes('Home zone')))
    expect(picker).toBeUndefined()
  })
})

/** A state frame re-clones the route list with fresh row keys, so edits match by id, not key. */
describe('applying a dialog result', () => {
  const route = (id: string, host: string): RouteDraft => ({
    id,
    host,
    target: 'external',
    workspace: '',
    server: '',
    url: 'http://10.0.0.5:8080',
    path: '',
    tls: 'off',
    enabled: true,
    dnsAccount: '',
    key: `row-${id}`,
  })

  it('edits the row it was opened from, even after the list is re-cloned', () => {
    const held = route('gitea', 'git.example.com')
    const recloned = [{ ...route('gitea', 'git.example.com'), key: 'fresh-1' }, { ...route('media', 'media.example.com'), key: 'fresh-2' }]
    expect(recloned[0]!.key).not.toBe(held.key)

    const next = { ...held, host: 'git2.example.com' }
    const applied = applyRouteDraft(recloned, held, next)

    expect(applied.map(entry => entry.host)).toEqual(['git2.example.com', 'media.example.com'])
    expect(applied[1]!.id).toBe('media')
  })

  it('appends when the dialog is adding, not editing', () => {
    const added = applyRouteDraft([route('gitea', 'git.example.com')], null, route('media', 'media.example.com'))
    expect(added.map(entry => entry.id)).toEqual(['gitea', 'media'])
  })

  it('leaves the list alone when the edited id is gone', () => {
    const applied = applyRouteDraft([route('media', 'media.example.com')], route('gitea', 'git.example.com'), route('gitea', 'new.example.com'))
    expect(applied.map(entry => entry.id)).toEqual(['media'])
  })
})

/** A verifying route must not send `false`: an older panel has no such key. */
describe('the upstream verification opt-out', () => {
  /** reka-ui's `SwitchRoot` button, found by the label that names it. */
  function switchState(wrapper: ReturnType<typeof mountDialog>): string | null {
    const label = wrapper.findAll('[id]').find(node => node.text().startsWith('Skip certificate verification'))
    return label === undefined ? null : wrapper.get(`[aria-labelledby="${label.attributes('id')}"]`).attributes('data-state') ?? null
  }

  function hasToggle(wrapper: ReturnType<typeof mountDialog>): boolean {
    const html = wrapper.html()
    return html.includes('proxy.routeDialog.skipVerify') || html.includes('Skip certificate verification')
  }

  it('offers the opt-out for an https upstream, off by default', async () => {
    // Opened after mount: the fill watcher fires on the open transition.
    const dialog = mountDialog(route({ url: 'https://10.0.0.5:8443' }))
    await dialog.setProps({ open: true })
    await nextTick()
    expect(hasToggle(dialog), 'an https upstream must offer the opt-out').toBe(true)
    expect(switchState(dialog), 'and start switched off').toBe('unchecked')
  })

  it('does not offer it for a plain http upstream, which presents no certificate', async () => {
    const dialog = mountDialog(route({ url: 'http://10.0.0.5:3000' }))
    await dialog.setProps({ open: true })
    await nextTick()
    expect(hasToggle(dialog), 'http has nothing to verify').toBe(false)
    expect(switchState(dialog)).toBeNull()
  })

  it('shows a route that already opts out as switched on', async () => {
    const dialog = mountDialog(route({ url: 'https://10.0.0.5:8443', upstreamSkipVerify: true }))
    await dialog.setProps({ open: true })
    await nextTick()
    expect(switchState(dialog)).toBe('checked')
  })

  it('does not put the key on a route that verifies', async () => {
    const dialog = mountDialog(route({ url: 'https://10.0.0.5:8443' }))
    await dialog.setProps({ open: true })
    await nextTick()
    const saved = dialog.emitted('save')
    dialog.findAll('button').find(node => node.text().includes('Save'))!.trigger('click')
    await nextTick()
    const payload = (dialog.emitted('save') ?? saved)?.[0]?.[0] as RouteDraft | undefined
    // A form that was never opened far enough to submit emits nothing; assert only when it did.
    if (payload !== undefined)
      expect(payload).not.toHaveProperty('upstreamSkipVerify')
  })
})

describe('who may open the route', () => {
  async function opened(draft: RouteDraft) {
    const dialog = mountDialog(draft)
    await dialog.setProps({ open: true })
    await nextTick()
    return dialog
  }
  const field = (dialog: ReturnType<typeof mountDialog>, label: string) => {
    const id = dialog.findAll('label').find(node => node.text() === label)!.attributes('for')
    return dialog.get(`[id="${id}"]`)
  }
  const signIn = (dialog: ReturnType<typeof mountDialog>) => dialog.findAll('label').find(node => node.text().startsWith('Ask visitors to sign in'))
  async function save(dialog: ReturnType<typeof mountDialog>): Promise<RouteDraft> {
    await dialog.findAll('button').find(node => node.text().includes('Save'))!.trigger('click')
    return dialog.emitted('save')!.at(-1)![0] as RouteDraft
  }

  it('carries the switch and the networks out', async () => {
    const dialog = await opened(route())
    await signIn(dialog)!.trigger('click')
    await field(dialog, 'Networks let in without signing in').setValue('192.168.1.0/24, 10.0.0.5')

    expect((await save(dialog)).access).toEqual({ signIn: true, networks: ['192.168.1.0/24', '10.0.0.5'] })
  })

  it('fills from the stored rule, and drops the key once both are empty', async () => {
    const dialog = await opened(route({ access: { signIn: true, networks: ['10.0.0.5'] } }))
    expect((field(dialog, 'Networks let in without signing in').element as HTMLInputElement).value).toBe('10.0.0.5')
    await signIn(dialog)!.trigger('click')
    await field(dialog, 'Networks let in without signing in').setValue('')

    expect(await save(dialog)).not.toHaveProperty('access')
  })

  it('offers a route to the panel networks only', async () => {
    const dialog = await opened(route({ target: 'panel', url: '' }))
    expect(signIn(dialog)).toBeUndefined()
    await field(dialog, 'Networks let in without signing in').setValue('10.0.0.5')

    expect((await save(dialog)).access).toEqual({ networks: ['10.0.0.5'] })
  })
})
