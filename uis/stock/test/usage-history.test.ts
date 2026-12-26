// @vitest-environment happy-dom
import type { ServerUsage, ServerView } from '@shared/contracts'
import { flushPromises, mount } from '@vue/test-utils'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import UsageHistory from '../src/components/telemetry/UsageHistory.vue'
import { t } from '../src/i18n'

const panel = vi.hoisted(() => ({ fetch: vi.fn() }))
vi.mock('@/lib/api', async importOriginal => ({ ...await importOriginal<typeof import('@/lib/api')>(), fetchServerUsage: panel.fetch }))

const BUCKET = 300_000
const MB = 1024 * 1024
const NOW = Date.UTC(2026, 0, 10, 12, 0)

/** Two readings, a gap, two more; a crash and the restart after it. */
const recorded: ServerUsage = {
  bucketMs: BUCKET,
  from: NOW - 20 * BUCKET,
  to: NOW,
  points: [
    { at: NOW - 20 * BUCKET, cpuAvg: 10, cpuMax: 20, rssMax: 100 * MB },
    { at: NOW - 19 * BUCKET, cpuAvg: 12, cpuMax: 22, rssMax: 200 * MB },
    { at: NOW - 3 * BUCKET, cpuAvg: 14, cpuMax: 30, rssMax: 110 * MB },
    { at: NOW - 2 * BUCKET, cpuAvg: 16, cpuMax: 40, rssMax: 120 * MB },
  ],
  events: [{ ts: NOW - 18 * BUCKET + 1000, type: 'crash' }, { ts: NOW - 3 * BUCKET, type: 'start' }],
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

describe('the usage history panel', () => {
  it('draws the gap as a gap, marks the crash, and says it all in text', async () => {
    const wrapper = await show()

    expect(panel.fetch).toHaveBeenLastCalledWith('web', 24, 'media')
    const [, memory] = wrapper.findAll('.usage-plot')
    expect(memory!.findAll('path[data-line]'), 'the line crosses the time nothing was recorded').toHaveLength(2)
    expect(memory!.findAll('[data-marker="crash"]')).toHaveLength(1)
    expect(memory!.text(), 'the crash is told by colour alone').toContain('✕')
    const summary = wrapper.get('[data-readout]').text()
    expect(summary).toContain('peak 40.0%')
    expect(summary).toContain('209.7 MB')
    expect(summary).toContain(t('usage.eventSummary', { crashes: 1, restarts: 1 }))
    expect(wrapper.get('[role="group"][tabindex="0"]').attributes('aria-label')).toContain(summary)
    wrapper.unmount()
  })

  it('reads a span\'s values from the arrow keys, and says when it has none', async () => {
    const wrapper = await show()
    const plots = wrapper.get('[role="group"][tabindex="0"]')
    const readout = () => wrapper.get('[data-readout]').text()

    for (let press = 0; press < 3; press += 1) await plots.trigger('keydown', { key: 'ArrowLeft' })
    expect(readout()).toContain(t('usage.cpuSummary', { average: '16.0%', peak: '40.0%' }))
    for (let press = 0; press < 5; press += 1) await plots.trigger('keydown', { key: 'ArrowLeft' })
    expect(readout()).toContain(t('usage.noReading'))
    await plots.trigger('keydown', { key: 'Escape' })
    expect(readout()).toContain(t('usage.eventSummary', { crashes: 1, restarts: 1 }))
    wrapper.unmount()
  })

  it('asks for the range chosen', async () => {
    const wrapper = await show()
    await wrapper.findAll('button').find(button => button.text() === t('usage.range7d'))!.trigger('click')
    await flushPromises()
    expect(panel.fetch).toHaveBeenLastCalledWith('web', 168, 'media')
    wrapper.unmount()
  })

  it('says there is no history yet, not a flat chart', async () => {
    panel.fetch.mockResolvedValue({ ...recorded, points: [], events: [] })
    const wrapper = await show()
    expect(wrapper.get('[data-empty]').text()).toContain(t('usage.empty'))
    expect(wrapper.find('svg').exists()).toBe(false)
    wrapper.unmount()
  })

  it('stays quiet with a panel that does not record it', async () => {
    panel.fetch.mockResolvedValue(null)
    const wrapper = await show()
    expect(wrapper.text()).toContain(t('usage.unsupported'))
    expect(wrapper.find('.text-danger').exists()).toBe(false)
    expect(wrapper.findAll('button'), 'a range switch with nothing to switch').toHaveLength(0)
    wrapper.unmount()
  })
})
