import { describe, expect, it } from 'vitest'
import { passed, problem, unchecked, warning } from '#src/cli/doctor/finding'
import { renderReport } from '#src/cli/doctor/print'

const findings = [
  passed('panel.version', 'versions match'),
  problem('panel.running', 'the panel is down', { detail: 'why', fix: 'start it' }),
  warning('boot.service', 'no service'),
  unchecked('proxy.dns', 'the hostname'),
]

describe('the report', () => {
  it('groups what is wrong and counts the rest', () => {
    const text = renderReport(findings, false)
    expect(text).toContain('Panel\n  problem          the panel is down\n')
    expect(text).toContain('Fix: start it')
    expect(text).not.toContain('versions match')
    expect(text).toContain('could not check  the hostname')
    expect(text.indexOf('Panel')).toBeLessThan(text.indexOf('Boot'))
    expect(text).toMatch(/1 problem, 1 warning, 1 could not be checked, 1 check passed \(--all shows them\)\n$/)
  })

  it('shows the passed checks with --all', () => {
    expect(renderReport(findings, true)).toContain('versions match')
  })
})
