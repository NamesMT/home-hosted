// @vitest-environment happy-dom
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import MetricSpark from '../src/components/telemetry/MetricSpark.vue'
import { t } from '../src/i18n'

/** Mounted, not scanned: the hint is chosen from props at render time. */
function textOf(props: Record<string, unknown>): string {
  const wrapper = mount(MetricSpark, {
    props: {
      label: 'CPU',
      values: [],
      format: (value: number | null) => `${value}%`,
      ...props,
    },
  })
  return wrapper.text()
}

describe('a chart with no reading says why', () => {
  it('falls back to "collecting…" only where data really is on its way', () => {
    // The default is right only for a running entry before its first sample.
    expect(textOf({})).toContain(t('metric.emptyHint'))
  })

  it('says "not running" when the caller knows the entry is down', () => {
    const text = textOf({ emptyHint: t('metric.notRunning') })
    expect(text).toContain(t('metric.notRunning'))
    expect(text).not.toContain(t('metric.emptyHint'))
  })

  it('says "not probed" rather than promising a probe that will not come', () => {
    const text = textOf({ emptyHint: t('serverCard.notProbed') })
    expect(text).toContain(t('serverCard.notProbed'))
    expect(text).not.toContain(t('metric.emptyHint'))
  })

  it('shows the reading, and no empty hint at all, once there is a sample', () => {
    const text = textOf({ values: [null, 12], format: (value: number | null) => `${value}%` })
    expect(text).toContain('12%')
    expect(text).not.toContain(t('metric.emptyHint'))
  })
})
