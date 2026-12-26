// @vitest-environment happy-dom
import type { RouteDraft } from '../src/lib/proxy'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import ProxyRouteDialog from '../src/components/ProxyRouteDialog.vue'
import { applyRouteDraft, cloneRoutes } from '../src/lib/proxy'

/** A live frame re-clones the list with fresh row keys, so the edited row is matched by id. */
function route(id: string, host: string, key: string): RouteDraft {
  return {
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
    key,
  }
}

describe('applying a route dialog result', () => {
  it('edits the row it was opened from, even after the list is re-cloned', () => {
    const held = route('gitea', 'git.example.com', 'row-1')
    // The list after one live frame: same ids, brand-new row keys.
    const recloned = [route('gitea', 'git.example.com', 'fresh-1'), route('media', 'media.example.com', 'fresh-2')]
    expect(recloned[0]!.key).not.toBe(held.key)

    const applied = applyRouteDraft(recloned, held, { ...held, host: 'git2.example.com' })

    expect(applied.map(entry => entry.host)).toEqual(['git2.example.com', 'media.example.com'])
    expect(applied[1]!.id).toBe('media')
  })

  it('appends when the dialog is adding, not editing', () => {
    const added = applyRouteDraft([route('gitea', 'git.example.com', 'row-1')], null, route('media', 'media.example.com', 'row-2'))
    expect(added.map(entry => entry.id)).toEqual(['gitea', 'media'])
  })

  it('leaves the list alone when the edited id is gone', () => {
    const applied = applyRouteDraft(
      [route('media', 'media.example.com', 'row-2')],
      route('gitea', 'git.example.com', 'row-1'),
      route('gitea', 'new.example.com', 'row-1'),
    )
    expect(applied.map(entry => entry.id)).toEqual(['media'])
  })

  it('re-keys every row on a clone, which is why the id has to be the key', () => {
    const first = cloneRoutes([route('gitea', 'git.example.com', 'row-1')])
    const second = cloneRoutes([route('gitea', 'git.example.com', 'row-1')])
    expect(first[0]!.id).toBe(second[0]!.id)
    expect(first[0]!.key).not.toBe(second[0]!.key)
  })
})

describe('who may open the route', () => {
  async function opened(draft: RouteDraft) {
    const dialog = mount(ProxyRouteDialog, { props: { open: false, draft, others: [], workspaces: [], dnsAccounts: [] } })
    await dialog.setProps({ open: true })
    return dialog
  }
  const field = (dialog: Awaited<ReturnType<typeof opened>>, label: string) => dialog.findAll('label').find(node => node.text().startsWith(label))
  async function save(dialog: Awaited<ReturnType<typeof opened>>): Promise<RouteDraft> {
    await dialog.get('form').trigger('submit')
    return dialog.emitted('save')!.at(-1)![0] as RouteDraft
  }

  it('carries the switch and the networks out, and drops the key once both are empty', async () => {
    const dialog = await opened(route('gitea', 'git.example.com', 'row-1'))
    await field(dialog, 'ask visitors to sign in')!.get('input').setValue(true)
    await field(dialog, 'networks let in')!.get('input').setValue('192.168.1.0/24, 10.0.0.5')
    expect((await save(dialog)).access).toEqual({ signIn: true, networks: ['192.168.1.0/24', '10.0.0.5'] })

    await field(dialog, 'ask visitors to sign in')!.get('input').setValue(false)
    await field(dialog, 'networks let in')!.get('input').setValue('')
    expect(await save(dialog)).not.toHaveProperty('access')
  })

  it('offers a route to the panel networks only', async () => {
    const dialog = await opened({ ...route('panel', 'panel.example.com', 'row-1'), target: 'panel', url: '' })
    expect(field(dialog, 'ask visitors to sign in')).toBeUndefined()
    await field(dialog, 'networks let in')!.get('input').setValue('10.0.0.5')
    expect((await save(dialog)).access).toEqual({ networks: ['10.0.0.5'] })
  })
})
