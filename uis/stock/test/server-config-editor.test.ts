// @vitest-environment happy-dom
import type { ServerConfig } from '@shared/contracts'
import { serverSchema } from '@shared/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { type } from 'arktype'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ServerConfigEditor from '../src/components/server/ServerConfigEditor.vue'

const workspaceId = 'default'

/** A valid entry, as the panel serves it (http probing, so the field is visible). */
function demoConfig(): ServerConfig {
  const parsed = serverSchema({
    id: 'demo',
    label: 'demo',
    command: 'node',
    args: ['server.js'],
    port: 4000,
    health: { mode: 'http', http: { path: '/healthz' } },
  })
  if (parsed instanceof type.errors)
    throw new Error(parsed.summary)
  return parsed as ServerConfig
}

function inputFor(wrapper: ReturnType<typeof mount>, label: string) {
  const labelEl = wrapper.findAll('label').find(node => node.text().trim() === label)
  if (!labelEl)
    throw new Error(`no field labelled ${label}`)
  return wrapper.get(`#${labelEl.attributes('for')}`)
}

function valueOf(wrapper: ReturnType<typeof mount>, label: string): string {
  return (inputFor(wrapper, label).element as HTMLInputElement).value
}

describe('server config editor', () => {
  it('refuses a deploy step whose quote is never closed, and sends nothing', async () => {
    const sent = vi.fn()
    vi.stubGlobal('fetch', sent)
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config: demoConfig() } })
    await inputFor(wrapper, 'Steps, one per line').setValue('sh -c "make')
    await wrapper.get('form').trigger('submit')
    await flushPromises()
    expect(wrapper.text()).toContain('a " is never closed')
    expect(sent).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
  })

  it('never writes into the live config it was given', async () => {
    const config = demoConfig()
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config } })

    await inputFor(wrapper, 'Healthy below status').setValue('500')

    expect(config.health.http.expectStatusBelow).toBe(400)
    expect(config.label).toBe('demo')
  })

  it('keeps every edit when the same config is re-sent', async () => {
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config: demoConfig() } })

    await inputFor(wrapper, 'Healthy below status').setValue('500')
    await inputFor(wrapper, 'Label').setValue('renamed')

    await wrapper.setProps({ config: demoConfig() })

    expect(valueOf(wrapper, 'Healthy below status')).toBe('500')
    expect(valueOf(wrapper, 'Label')).toBe('renamed')
  })

  it('takes a real server-side change as one', async () => {
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config: demoConfig() } })

    await wrapper.setProps({ config: { ...demoConfig(), label: 'renamed-elsewhere' } })

    expect(valueOf(wrapper, 'Label')).toBe('renamed-elsewhere')
  })

  it('keeps typed edits when the entry changes elsewhere, and says so', async () => {
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config: demoConfig() } })

    await inputFor(wrapper, 'Label').setValue('mine')
    await wrapper.setProps({ config: { ...demoConfig(), command: 'bun' } })

    expect(valueOf(wrapper, 'Label')).toBe('mine')
    expect(wrapper.text()).toContain('changed elsewhere')
    expect(wrapper.text()).toMatch(/1\s*unsaved change/)
  })

  it('edits the hook timeouts in seconds', async () => {
    const config = { ...demoConfig(), bootstrap: { command: 'install.sh', args: [], env: {}, timeoutMs: 90_000, runOnce: true } }
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config } })
    expect(valueOf(wrapper, 'Timeout (s)')).toBe('90')
  })

  it('lists a health edit among what Save would write', async () => {
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config: demoConfig() } })

    await inputFor(wrapper, 'Healthy below status').setValue('500')

    const review = wrapper.findAll('button').find(button => button.text().includes('unsaved'))
    expect(review).toBeDefined()
    await review!.trigger('click')

    // The review dialog portals into the body.
    expect(document.body.textContent).toContain('health.http.expectStatusBelow')
    wrapper.unmount()
  })

  /** Displays fall back with `label ?? id`, and `??` does not fire on `''`. */
  it('omits an emptied label rather than storing a blank one', async () => {
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config: demoConfig() } })

    await inputFor(wrapper, 'Label').setValue('')

    const review = wrapper.findAll('button').find(button => button.text().includes('unsaved'))
    expect(review, 'clearing the label is a change worth reviewing').toBeDefined()
    await review!.trigger('click')

    expect(document.body.textContent).toContain('label')
    wrapper.unmount()
  })
})

/** A secret in the environment box: a warning that names it, and a move whose value survives Save. */
describe('a secret typed into plain env', () => {
  afterEach(() => vi.unstubAllGlobals())

  async function moveAndSave(secretsStatus: number, secretEnvSet: string[] = []) {
    const calls: Array<{ method: string, path: string, body: any }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const path = new URL(url, 'http://x').pathname
      calls.push({ method: init?.method ?? 'GET', path, body: init?.body === undefined ? undefined : JSON.parse(init.body as string) })
      const status = path.endsWith('/secrets') ? secretsStatus : 200
      return new Response(JSON.stringify(status === 200 ? { ok: true, server: {} } : { message: 'refused' }), { status, headers: { 'content-type': 'application/json' } })
    }))
    const config = { ...demoConfig(), env: { MODE: 'dev', BOT_TOKEN: 'hunter2' } }
    const wrapper = mount(ServerConfigEditor, { props: { serverId: 'demo', workspaceId, config, secretEnvSet } })
    expect(wrapper.get('[role="status"]').text()).toContain('BOT_TOKEN')
    expect(wrapper.get('[role="status"]').text()).not.toContain('hunter2')

    await wrapper.findAll('button').find(button => button.text() === 'Move BOT_TOKEN to secrets')!.trigger('click')
    await flushPromises()
    expect(valueOf(wrapper, 'Environment')).toBe('MODE=dev')
    expect(valueOf(wrapper, 'Secret environment names')).toBe('BOT_TOKEN')
    expect(wrapper.find('[role="status"]').exists()).toBe(false)

    await wrapper.find('form').trigger('submit')
    await flushPromises()
    return { wrapper, writes: calls.filter(call => call.method !== 'GET') }
  }

  it('declares the name first, then stores the value, then closes', async () => {
    const { wrapper, writes } = await moveAndSave(200)
    expect(writes).toEqual([
      { method: 'PATCH', path: '/api/servers/demo', body: { env: { MODE: 'dev' }, secretEnv: ['BOT_TOKEN'] } },
      { method: 'PUT', path: '/api/servers/demo/secrets', body: { set: { BOT_TOKEN: 'hunter2' } } },
    ])
    expect(wrapper.emitted('saved')).toHaveLength(1)
  })

  it('stays open with the value when it could not be stored', async () => {
    const { wrapper } = await moveAndSave(500)
    expect(wrapper.emitted('saved')).toBeUndefined()
    expect(wrapper.text()).toContain('the moved secret was not')
    expect((wrapper.get('input[aria-label="BOT_TOKEN"]').element as HTMLInputElement).value).toBe('hunter2')
  })

  it('keeps a value that is already stored, which is the one the server runs with', async () => {
    const { writes } = await moveAndSave(200, ['BOT_TOKEN'])
    expect(writes.map(call => call.method)).toEqual(['PATCH'])
  })
})
