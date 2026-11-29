// @vitest-environment happy-dom
import type { HostView } from '@shared/contracts'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import HostVitalsPanel from '../src/components/host/HostVitalsPanel.vue'
import InstrumentCluster from '../src/components/shell/InstrumentCluster.vue'

function frame(values: { memory?: number, swap?: number, temp?: number, disk?: number }, alerts: Partial<HostView> = {}): HostView {
  const diskUsed = values.disk
  return {
    enabled: true,
    cpus: 8,
    loadAvg: [0.1, 0.1, 0.1],
    cpuUsedPercent: 5,
    uptimeMs: 1000,
    memoryUsedPercent: values.memory ?? 10,
    swapUsedPercent: values.swap ?? 1,
    tempCelsius: values.temp ?? 40,
    disks: diskUsed === undefined
      ? []
      : [{ path: '/srv', totalBytes: 100, freeBytes: 100 - diskUsed, usedPercent: diskUsed }],
    alerts: [],
    sampledAt: 1_000_000,
    ...alerts,
  }
}

/** The stroke each dial draws, in render order: cpu, memory, [disk], temp. */
function dialTones(wrapper: ReturnType<typeof mount>): string[] {
  // The track is `stroke-line-soft`; the value arc is the second circle in each dial's svg.
  return wrapper.findAll('svg').map((svg) => {
    const arcs = svg.findAll('circle').filter(node => !(node.attributes('class') ?? '').includes('stroke-line-soft'))
    return arcs.map(arc => /stroke-(ok|warn|danger|faint|neutral)/.exec(arc.attributes('class') ?? '')?.[1] ?? '?').join(',')
  })
}

describe('the stock host panel bands each dial against its alert', () => {
  it('does not call memory a breach when the panel would not notify', () => {
    const wrapper = mount(HostVitalsPanel, { props: { host: frame({ memory: 92 }, { memoryUsedPercentAlert: 95 }), now: 1_000_000 } })
    expect(dialTones(wrapper)[1], 'memory dial against a raised alert').not.toBe('danger')
    wrapper.unmount()
  })

  it('paints danger at the swap threshold the panel notifies on, out of the box', () => {
    const wrapper = mount(HostVitalsPanel, { props: { host: frame({ swap: 60 }, { swapUsedPercentAlert: 50 }), now: 1_000_000 } })
    expect(dialTones(wrapper)[2], 'swap dial at 60 against a 50 alert').toBe('danger')
    wrapper.unmount()
  })

  it('does not paint a temperature alarm for a threshold nobody will breach', () => {
    const wrapper = mount(HostVitalsPanel, { props: { host: frame({ temp: 90 }, { tempCelsiusAlert: 95 }), now: 1_000_000 } })
    expect(dialTones(wrapper)[3], 'temp dial at 90 against a 95 alert').not.toBe('danger')
    wrapper.unmount()
  })

  it('paints nothing alarming when the alert is switched off', () => {
    const wrapper = mount(HostVitalsPanel, { props: { host: frame({ memory: 99 }, { memoryUsedPercentAlert: 0 }), now: 1_000_000 } })
    expect(dialTones(wrapper)[1], 'a switched-off memory alert').not.toBe('danger')
    wrapper.unmount()
  })
})

describe('the stock instrument cluster bands each dial against its alert', () => {
  it('paints the disk dial from the disk alert, not the component default', () => {
    const wrapper = mount(InstrumentCluster, { props: { host: frame({ disk: 82 }, { diskUsedPercentAlert: 80 }) } })
    expect(dialTones(wrapper)[2], 'disk dial at 82 against an 80 alert').toBe('danger')
    wrapper.unmount()
  })

  it('leaves a disk alone when the alert is switched off', () => {
    const wrapper = mount(InstrumentCluster, { props: { host: frame({ disk: 99 }, { diskUsedPercentAlert: 0 }) } })
    expect(dialTones(wrapper)[2], 'a switched-off disk alert').not.toBe('danger')
    wrapper.unmount()
  })

  it('does not call memory a breach when the panel would not notify', () => {
    const wrapper = mount(InstrumentCluster, { props: { host: frame({ memory: 92 }, { memoryUsedPercentAlert: 95 }) } })
    expect(dialTones(wrapper)[1], 'memory dial against a raised alert').not.toBe('danger')
    wrapper.unmount()
  })

  it('shows no dial colour for an unsampled host', () => {
    const wrapper = mount(InstrumentCluster, { props: { host: { ...frame({ memory: 99 }), sampledAt: null } } })
    for (const tone of dialTones(wrapper))
      expect(tone, 'an unsampled host has no verdict').not.toMatch(/danger|warn/)
    wrapper.unmount()
  })
})

describe('both stock surfaces draw the temperature dial on the same scale', () => {
  /** Lucide icons are `svg`s too, so read the last svg that draws a value arc. */
  function tempArc(wrapper: ReturnType<typeof mount>): number {
    const dials = wrapper.findAll('svg').filter(svg => svg.findAll('circle').some(node => node.attributes('stroke-dasharray') !== undefined))
    const svg = dials[dials.length - 1]!
    const arc = svg.findAll('circle').find(node => !(node.attributes('class') ?? '').includes('stroke-line-soft'))
    return Number.parseFloat((arc?.attributes('stroke-dasharray') ?? '0').split(' ')[0]!)
  }

  it('draws one reading the same on the card and in the rail', () => {
    const panel = mount(HostVitalsPanel, { props: { host: frame({ temp: 60 }, { tempCelsiusAlert: 95 }), now: 1_000_000 } })
    const cluster = mount(InstrumentCluster, { props: { host: frame({ temp: 60 }, { tempCelsiusAlert: 95 }) } })
    expect(tempArc(panel), 'the vitals card against the rail, one frame').toBe(tempArc(cluster))
    panel.unmount()
    cluster.unmount()
  })

  it('draws half the dial at half the threshold a person configured', () => {
    // The alert fires at 95, so 47.5 °C is half of it — a quarter of the 270° sweep.
    const panel = mount(HostVitalsPanel, { props: { host: frame({ temp: 47.5 }, { tempCelsiusAlert: 95 }), now: 1_000_000 } })
    const cluster = mount(InstrumentCluster, { props: { host: frame({ temp: 47.5 }, { tempCelsiusAlert: 95 }) } })
    // A full sweep is 0.75 of the circumference, `2 * π * 34`.
    const half = 0.5 * 0.75 * 2 * Math.PI * 34
    expect(tempArc(panel), 'the vitals card').toBeCloseTo(half, 5)
    expect(tempArc(cluster), 'the rail').toBeCloseTo(half, 5)
    panel.unmount()
    cluster.unmount()
  })

  it('keeps the default scale for a panel that sends no temperature threshold', () => {
    const panel = mount(HostVitalsPanel, { props: { host: frame({ temp: 60 }), now: 1_000_000 } })
    const cluster = mount(InstrumentCluster, { props: { host: frame({ temp: 60 }) } })
    expect(tempArc(panel), 'no threshold on the frame').toBe(tempArc(cluster))
    panel.unmount()
    cluster.unmount()
  })
})

describe('the cpu band is one decision', () => {
  const CPU_AT_75: HostView = {
    enabled: true,
    cpus: 8,
    loadAvg: [0, 0, 0],
    cpuUsedPercent: 75,
    uptimeMs: 1000,
    memoryUsedPercent: 10,
    swapUsedPercent: 1,
    tempCelsius: 40,
    disks: [],
    alerts: [],
    sampledAt: 1_000_000,
  }

  function cpuStroke(wrapper: ReturnType<typeof mount>): string {
    const dial = wrapper.findAll('div').find(node => node.find('span').exists() && node.text().endsWith('CPU usage'))
      ?? wrapper.findAll('div').find(node => node.text().includes('CPU usage'))
    expect(dial, 'no cpu dial on this surface').toBeDefined()
    // The value arc is the second circle; the first is the `stroke-line-soft` track.
    const strokes = dial!.findAll('circle').map(circle => circle.attributes('class') ?? '').filter(name => /stroke-(?!line-soft)/.test(name))
    return strokes[0] ?? ''
  }

  it('bands a 75% share the same way on the stock card and in the cluster', () => {
    const card = mount(HostVitalsPanel, { props: { host: CPU_AT_75, now: 1_000_000 } })
    const cluster = mount(InstrumentCluster, { props: { host: CPU_AT_75 } })

    const onCard = cpuStroke(card)
    expect(onCard, 'the card and the cluster must agree').toBe(cpuStroke(cluster))
    expect(onCard, '75% is below the band this package chose').not.toMatch(/stroke-(?:warn|danger)/)

    card.unmount()
    cluster.unmount()
  })

  it('paints danger at the shared line, on both', () => {
    const host = { ...CPU_AT_75, cpuUsedPercent: 96 }
    const card = mount(HostVitalsPanel, { props: { host, now: 1_000_000 } })
    const cluster = mount(InstrumentCluster, { props: { host } })
    expect(cpuStroke(card)).toContain('stroke-danger')
    expect(cpuStroke(cluster)).toContain('stroke-danger')
    card.unmount()
    cluster.unmount()
  })
})
