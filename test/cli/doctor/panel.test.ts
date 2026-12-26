import type { PanelFacts } from '#src/cli/doctor/panel'
import type { Runtime } from '#src/helpers/runtime-record'
import { describe, expect, it } from 'vitest'
import { panelFindings } from '#src/cli/doctor/panel'

const runtime = { pid: 42, url: 'http://127.0.0.1:6900', version: '1.0.0', logFile: 'x.log' } as Runtime
const facts = (over: Partial<PanelFacts> = {}): PanelFacts => ({ runtime: null, liveness: null, running: false, reachable: false, listener: null, lastStopAt: null, initialised: true, frame: null, ...over })
const answers = (over: Partial<PanelFacts>): string[] => panelFindings(facts(over), '1.0.0').map(entry => `${entry.id}:${entry.status}`)

describe('the panel check', () => {
  const up = { runtime, liveness: 'live' as const, running: true, reachable: true }

  it('passes a panel that answers, at this version', () => {
    expect(answers(up)).toEqual(['panel.running:ok', 'panel.version:ok'])
  })

  it('warns when the running panel is another version', () => {
    const [, version] = panelFindings(facts(up), '2.0.0')
    expect(version).toMatchObject({ status: 'warning', detail: 'panel 1.0.0, CLI 2.0.0' })
    expect(version!.fix).toContain('restart')
  })

  it('reports a live process that does not answer', () => {
    expect(answers({ ...up, reachable: false })[0]).toBe('panel.running:problem')
  })

  it('reports a stale run.json, and a port something else holds', () => {
    expect(answers({ runtime, liveness: 'gone' })).toEqual(['panel.running:problem'])
    expect(answers({ listener: { kind: 'other', port: 6900 } })).toEqual(['panel.running:problem', 'panel.port:problem'])
    expect(panelFindings(facts({ runtime, liveness: 'recycled' }), '1.0.0')[0]!.detail).toContain('another process')
  })

  it('reports a panel that answers without a record', () => {
    const [found] = panelFindings(facts({ listener: { kind: 'panel', url: 'http://127.0.0.1:6900' } }), '1.0.0')
    expect(found).toMatchObject({ status: 'problem' })
    expect(found!.fix).toContain('ls --port 6900')
  })

  it('only warns for a deliberate stop or a home the panel never ran in', () => {
    expect(answers({ lastStopAt: 1 })).toEqual(['panel.running:warning'])
    expect(answers({ initialised: false })).toEqual(['panel.running:warning'])
    expect(answers({})).toEqual(['panel.running:problem'])
  })
})
