// @vitest-environment happy-dom
import type { ConfigChange } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import ConfigHistorySection from '@/components/settings/ConfigHistorySection.vue'

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.innerHTML = ''
})

const wait = (): Promise<void> => new Promise(resolve => setTimeout(resolve, 30))

function change(id: string, extra: Partial<ConfigChange> = {}): ConfigChange {
  return { id, at: 1_700_000_000_000, file: 'servers', actor: 'agent', via: 'mcp', account: 'agents', changes: [{ path: 'servers.web.port', before: 3000, after: 4000 }], changedSince: [], ...extra }
}

function panel(changes: ConfigChange[], undo: () => Response = () => Response.json({ ok: true, warnings: ['set KEY again'] })): string[] {
  const calls: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method ?? 'GET'} ${url}`)
    return init?.method === 'POST' ? undo() : Response.json({ changes })
  }))
  return calls
}

async function press(label: string): Promise<void> {
  [...document.querySelectorAll('button')].filter(node => node.textContent?.trim() === label).at(-1)!.click()
  await wait()
}

it('shows who changed what, and undoes one change after asking', async () => {
  const calls = panel([change('b'), change('a', { changedSince: ['servers.web.port'] })])
  const undone = vi.fn()
  const wrapper = mount(ConfigHistorySection, { props: { workspaceId: 'media', saving: false, undone }, attachTo: document.body })
  await wait()
  expect(wrapper.text()).toContain('agents')
  expect(wrapper.text()).toContain('servers.web.port')
  expect(wrapper.text()).toContain('3000 → 4000')
  expect(wrapper.findAll('button').filter(node => node.text() === 'Undo'), 'one that changed again cannot be undone').toHaveLength(1)

  await press('Undo')
  expect(calls, 'asked first').toEqual(['GET /api/config-history?workspace=media'])
  await press('Undo')
  expect(calls).toEqual(['GET /api/config-history?workspace=media', 'POST /api/config-history/b/undo?workspace=media', 'GET /api/config-history?workspace=media'])
  expect(undone).toHaveBeenCalledOnce()
  expect(wrapper.text()).toContain('set KEY again')
  wrapper.unmount()
})

it('reads the panel-wide history without a workspace, again after a save, and shows a refusal', async () => {
  const calls = panel([change('a', { file: 'panel' })], () => Response.json({ message: 'needs a session', code: 'SESSION_REQUIRED' }, { status: 403 }))
  const wrapper = mount(ConfigHistorySection, { props: { saving: true, undone: vi.fn() }, attachTo: document.body })
  await wait()
  await wrapper.setProps({ saving: false })
  await wait()
  expect(calls).toEqual(['GET /api/settings/history', 'GET /api/settings/history'])
  await press('Undo')
  await press('Undo')
  expect(wrapper.text()).toContain('needs a session')
  wrapper.unmount()
})
