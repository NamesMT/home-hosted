// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import Sparkline from '../src/components/Sparkline.vue'
import { sparkSegments } from '../src/lib/format'

/**
 * An absent reading is a gap in the chart, never a drawn zero: the series keeps the absence
 * and the renderer splits it into unbroken runs.
 */
describe('the sparkline breaks at an absent reading', () => {
  it('draws nothing at all for a series of absences', () => {
    expect(sparkSegments([null, null], 92, 16)).toEqual([])
    expect(sparkSegments([], 92, 16)).toEqual([])
  })

  it('splits into one run per stretch of present values, so the gap is visible', () => {
    // 40, 30 then an absence then 20: a two-point run, a gap, a one-point run.
    const segments = sparkSegments([40, 30, null, 20], 90, 16)
    expect(segments).toHaveLength(2)
    expect(segments.map(segment => segment.line.split(' ').length)).toEqual([2, 1])
    // Each run's fill closes on its own first and last sample; closing at the box edges paints over the gap.
    expect(segments[0]!.area).toBe('0.00,16 0.00,1.00 30.00,4.50 30.00,16')
    expect(segments[1]!.area).toBe('90.00,16 90.00,8.00 90.00,16')
  })

  it('keeps every vertex on its own time step, so a gap does not squash the timeline', () => {
    // The x-axis is the sample index, so a run after a gap keeps its original position.
    const segments = sparkSegments([40, 30, null, 20], 90, 16)
    // Four samples, so the step is 30 px: the lone point of the second run sits at 3 * 30.
    expect(segments[1]!.line).toBe('90.00,8.00')
  })

  it('renders the gap rather than a zero vertex, through the component', () => {
    const wrapper = mount(Sparkline, { props: { values: [40, null, 30], width: 92, height: 16 } })
    expect(wrapper.findAll('polyline')).toHaveLength(2)
    expect(wrapper.findAll('polygon')).toHaveLength(2)
    for (const line of wrapper.findAll('polyline'))
      expect(line.attributes('points')!.split(' ').every(point => !point.endsWith(',15.00'))).toBe(true)
    wrapper.unmount()
  })

  it('says nothing is measured with a dashed baseline, not a line at zero', () => {
    const wrapper = mount(Sparkline, { props: { values: [null, null, null], width: 92, height: 16 } })
    expect(wrapper.findAll('polyline')).toHaveLength(0)
    expect(wrapper.find('.spark__empty').exists()).toBe(true)
    wrapper.unmount()
  })
})
