// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick } from 'vue'
import CopyButton from '../src/components/ui/CopyButton.vue'
import { useToasts } from '../src/composables/useToasts'
import { t } from '../src/i18n'
import { copyText } from '../src/lib/clipboard'

/** `navigator.clipboard` exists only in a secure context, so `copyText` falls back to `execCommand`. */

const writeText = vi.fn<(text: string) => Promise<void>>()
const execCommand = vi.fn<(command: string) => boolean>()

beforeEach(() => {
  writeText.mockReset()
  writeText.mockResolvedValue(undefined)
  execCommand.mockReset()
  execCommand.mockReturnValue(true)
  Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
  Object.defineProperty(document, 'execCommand', { value: execCommand, configurable: true })
})

afterEach(() => {
  expect(document.querySelectorAll('textarea')).toHaveLength(0)
})

describe('copyText', () => {
  it('uses the Clipboard API when the origin is secure', async () => {
    await expect(copyText('secret')).resolves.toBe(true)
    expect(writeText).toHaveBeenCalledWith('secret')
    expect(execCommand).not.toHaveBeenCalled()
  })

  it('falls back to execCommand when the Clipboard API is absent (a plain-http LAN origin)', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    await expect(copyText('/srv/logs')).resolves.toBe(true)
    expect(writeText).not.toHaveBeenCalled()
    expect(execCommand).toHaveBeenCalledWith('copy')
  })

  it('falls back when the Clipboard API exists but refuses', async () => {
    // An insecure context can still expose the object and reject every write.
    writeText.mockRejectedValue(new TypeError('not allowed'))
    await expect(copyText('x')).resolves.toBe(true)
    expect(execCommand).toHaveBeenCalledWith('copy')
  })

  it('says so when neither path can write', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    execCommand.mockReturnValue(false)
    await expect(copyText('x')).resolves.toBe(false)
  })

  it('says so when execCommand throws, and still removes its textarea', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    execCommand.mockImplementation(() => {
      throw new Error('denied')
    })
    await expect(copyText('x')).resolves.toBe(false)
  })
})

describe('copy button', () => {
  it('flashes "Copied" and writes the value on a secure origin', async () => {
    const wrapper = mount(CopyButton, { props: { value: 'panel-version-0.10.0', label: 'Copy the version' } })
    expect(wrapper.get('button').attributes('aria-label')).toBe('Copy the version')

    await wrapper.get('button').trigger('click')
    await flush()
    expect(writeText).toHaveBeenCalledWith('panel-version-0.10.0')
    expect(wrapper.get('button').attributes('aria-label')).toBe(t('common.copied'))

    // Wait out the reset so the button returns to its resting state.
    await new Promise(resolve => setTimeout(resolve, 1500))
    await flush()
    expect(wrapper.get('button').attributes('aria-label')).toBe('Copy the version')
    wrapper.unmount()
  })

  it('still copies on a plain-http origin, where navigator.clipboard does not exist', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    const wrapper = mount(CopyButton, { props: { value: '/home/you/.home-hosted/.hh/.logs', label: 'Copy the logs directory' } })

    await wrapper.get('button').trigger('click')
    await flush()
    expect(execCommand).toHaveBeenCalledWith('copy')
    expect(wrapper.get('button').attributes('aria-label')).toBe(t('common.copied'))
    wrapper.unmount()
  })

  it('shows a warning and a toast when the copy did not happen', async () => {
    Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true })
    execCommand.mockReturnValue(false)
    const toasts = useToasts()
    const before = toasts.toasts.value.length

    const wrapper = mount(CopyButton, { props: { value: 'x', label: 'Copy the fingerprint' } })
    await wrapper.get('button').trigger('click')
    await flush()

    expect(wrapper.get('button').attributes('aria-label')).toBe(t('common.copyFailed'))
    expect(wrapper.get('button').attributes('aria-label')).not.toBe(t('common.copied'))
    expect(toasts.toasts.value.length).toBe(before + 1)
    expect(toasts.toasts.value.at(-1)?.title).toBe(t('common.copyFailed'))
    wrapper.unmount()
  })
})

/** Two ticks: the click handler awaits `copyText`, which awaits before setting state. */
async function flush(): Promise<void> {
  await nextTick()
  await nextTick()
  await Promise.resolve()
}
