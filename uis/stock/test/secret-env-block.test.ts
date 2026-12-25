// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it, vi } from 'vitest'
import SecretEnvBlock from '../src/components/server/SecretEnvBlock.vue'

/**
 * `declared` is the form draft and `savedDeclared` the stored config; a name only in the first
 * is typed-but-unsaved, and its box is disabled.
 */
function mountBlock(setNames: string[], declared = ['DATABASE_URL', 'API_KEY'], savedDeclared = declared) {
  return mount(SecretEnvBlock, {
    props: { serverId: 'app', declared, savedDeclared, setNames, workspaceId: 'default' },
  })
}

describe('the secret environment block', () => {
  it('lists the declared names', () => {
    const wrapper = mountBlock([])
    expect(wrapper.text()).toContain('DATABASE_URL')
    expect(wrapper.text()).toContain('API_KEY')
    wrapper.unmount()
  })

  it('marks a set name without showing what it is set to', () => {
    const wrapper = mountBlock(['DATABASE_URL'])
    const text = wrapper.text()
    expect(text).toMatch(/set/)
    expect(text).toContain('not set')
    for (const input of wrapper.findAll('input')) {
      expect(input.attributes('type')).toBe('password')
      expect((input.element as HTMLInputElement).value).toBe('')
    }
    wrapper.unmount()
  })

  it('offers no box for a name the entry does not declare', () => {
    expect(mountBlock([]).findAll('input')).toHaveLength(2)
  })

  it('sends a value only when the person typed one', async () => {
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchSpy)
    try {
      const wrapper = mountBlock([])
      const save = wrapper.findAll('button').find(node => node.text().toLowerCase().includes('save'))!
      await save.trigger('click')
      await wrapper.vm.$nextTick()
      expect(fetchSpy, 'a blank box sends nothing').not.toHaveBeenCalled()
      wrapper.unmount()
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})

describe('a name typed into the form, not yet saved', () => {
  it('gets a box as soon as it is declared, with no save', () => {
    const wrapper = mountBlock([], ['DATABASE_URL', 'NEW_TOKEN'], ['DATABASE_URL'])
    const labels = wrapper.findAll('input').map(input => input.attributes('aria-label'))
    expect(labels).toEqual(['DATABASE_URL', 'NEW_TOKEN'])
    wrapper.unmount()
  })

  it('marks it as needing a save, and refuses to take a value yet', () => {
    const wrapper = mountBlock([], ['DATABASE_URL', 'NEW_TOKEN'], ['DATABASE_URL'])
    expect(wrapper.text()).toMatch(/needs saving/i)
    const unsavedBox = wrapper.findAll('input')[1]!
    expect(unsavedBox.attributes('disabled')).toBeDefined()
    expect(wrapper.text()).toMatch(/needs saving/i)
    wrapper.unmount()
  })

  it('loses a box when the name is removed from the form', () => {
    const wrapper = mountBlock([], ['DATABASE_URL'], ['DATABASE_URL'])
    return wrapper.setProps({ declared: [] }).then(() => {
      expect(wrapper.findAll('input')).toHaveLength(0)
      wrapper.unmount()
    })
  })
})

describe('a value changed while the server runs', () => {
  it.each([[4242, true], [null, false]])('with pid %s, the restart note shows: %s', async (pid, shown) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200, headers: { 'content-type': 'application/json' } })))
    try {
      const wrapper = mountBlock([], ['API_KEY'])
      await wrapper.setProps({ pid })
      expect(wrapper.text()).not.toContain('until you restart')
      await wrapper.find('input').setValue('v')
      await wrapper.find('input').trigger('keydown', { key: 'Enter' })
      await vi.waitFor(() => expect(wrapper.text()).toContain('API_KEY was stored'))
      expect(wrapper.text().includes('until you restart')).toBe(shown)
      // Another process has read the new value.
      await wrapper.setProps({ pid: 5151 })
      expect(wrapper.text()).not.toContain('until you restart')
      wrapper.unmount()
    }
    finally {
      vi.unstubAllGlobals()
    }
  })
})
