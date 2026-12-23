// @vitest-environment happy-dom
import { flushPromises, mount } from '@vue/test-utils'
import { afterEach, describe, expect, it, vi } from 'vitest'
import ScheduleEncryption from '../src/components/settings/ScheduleEncryption.vue'

afterEach(() => vi.unstubAllGlobals())

describe('the encryption of automatic backups', () => {
  it('sends the password to its own route, then forgets it and asks the page to refresh', async () => {
    const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)
    const section = mount(ScheduleEncryption, { props: { passwordSet: false, encrypt: false } })
    expect(section.get('[role="switch"]').attributes('disabled'), 'nothing to encrypt with yet').toBeDefined()
    expect(section.text()).toContain('Keep this password somewhere else too')

    const input = section.get('input[type="password"]')
    await input.setValue(' hunter two ')
    await section.get('form').trigger('submit')
    await flushPromises()

    const [url, init] = fetchMock.mock.calls[0]!
    expect(url).toBe('/api/settings/backup-password')
    expect(init).toMatchObject({ method: 'PUT', body: JSON.stringify({ password: ' hunter two ' }) })
    expect((input.element as HTMLInputElement).value).toBe('')
    expect(section.emitted('changed')).toHaveLength(1)
  })
})
