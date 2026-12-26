// @vitest-environment happy-dom
import type { ServerUsage, ServerView } from '@shared/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UsageHistory from '../src/components/UsageHistory.vue'

const panel = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/api')>(), fetchServerUsage: panel.fetch }))

const BUCKET = 300_000
const MB = 1024 * 1024
const NOW = Date.UTC(2026, 0, 10, 12, 0)

/** Two readings, a gap, one more; a crash in between. */
const recorded: ServerUsage = {
  bucketMs: BUCKET,
  from: NOW - 20 * BUCKET,
  to: NOW,
  points: [
    { at: NOW - 20 * BUCKET, cpuAvg: 10, cpuMax: 20, rssMax: 100 * MB },
    { at: NOW - 19 * BUCKET, cpuAvg: 12, cpuMax: 22, rssMax: 200 * MB },
    { at: NOW - 2 * BUCKET, cpuAvg: 16, cpuMax: 40, rssMax: 120 * MB },
  ],
  events: [{ ts: NOW - 18 * BUCKET, type: 'crash' }],
}

const server = { id: 'web', status: 'running', history: { events: [] } } as unknown as ServerView

async function show() {
  const wrapper = mount(UsageHistory, { props: { server, workspaceId: 'media' } })
  await flushPromises()
  return wrapper
}

beforeEach(() => {
  panel.fetch.mockReset()
  panel.fetch.mockResolvedValue(recorded)
})

describe('the usage history pane', () => {
  it('draws the gap as a gap, marks the crash, and reads values from the keys without them reaching the console', async () => {
    const wrapper = await show()

    expect(panel.fetch).toHaveBeenLastCalledWith('web', 24, 'media')
    const [, memory] = wrapper.findAll('.usage__plot')
    expect(memory!.findAll('path[data-line]')).toHaveLength(1)
    expect(memory!.findAll('[data-dot]'), 'the lone reading past the gap is lost').toHaveLength(1)
    expect(memory!.findAll('[data-marker="crash"]')).toHaveLength(1)
    expect(wrapper.get('[data-readout]').text()).toContain('cpu avg 13%, peak 40% · rss 100M to 200M · crashes 1 · starts 0')

    const heard: string[] = []
    const listener = (event: KeyboardEvent): void => void heard.push(event.key)
    window.addEventListener('keydown', listener)
    document.body.append(wrapper.element)
    const plots = wrapper.get('[role="group"][tabindex="0"]')
    for (let press = 0; press < 3; press += 1) await plots.trigger('keydown', { key: 'ArrowLeft' })
    expect(wrapper.get('[data-readout]').text()).toContain('rss 120M')
    expect(heard).toEqual([])
    window.removeEventListener('keydown', listener)
    wrapper.unmount()
  })

  it('switches range, and says when there is nothing yet', async () => {
    const wrapper = await show()
    panel.fetch.mockResolvedValue({ ...recorded, points: [], events: [] })
    await wrapper.findAll('button').find(button => button.text() === '7d')!.trigger('click')
    await flushPromises()
    expect(panel.fetch).toHaveBeenLastCalledWith('web', 168, 'media')
    expect(wrapper.get('[data-empty]').text()).toContain('no history yet')
    wrapper.unmount()
  })

  it('stays quiet with a panel that does not record it', async () => {
    panel.fetch.mockResolvedValue(null)
    const wrapper = await show()
    expect(wrapper.text()).toContain('does not record usage history')
    expect(wrapper.find('.note--error').exists()).toBe(false)
    wrapper.unmount()
  })
})
