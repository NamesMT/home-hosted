import type { AccessFacts } from '#src/cli/doctor/access'
import { describe, expect, it } from 'vitest'
import { accessFindings } from '#src/cli/doctor/access'
import { controlSchema, proxyConfigSchema } from '#src/shared/contracts'

function facts(over: { host?: 'lan' | 'local', account?: Partial<AccessFacts['accounts'][number]>, proxied?: boolean } = {}): AccessFacts {
  return {
    control: controlSchema.assert({ host: over.host ?? 'local', auth: { enabled: true } }),
    proxy: proxyConfigSchema.assert(over.proxied === true ? { enabled: true, routes: [{ id: 'p', host: 'panel.example.com', target: 'panel' }] } : {}),
    panelRunning: false,
    panelPorts: [3999],
    accounts: [{ id: 'default', enabled: true, ...over.account }],
  }
}
const answers = (input: AccessFacts): string[] => accessFindings(input).map(entry => `${entry.id}:${entry.status}`)

describe('the access check', () => {
  it('ignores a first-run secret on loopback', () => {
    expect(answers(facts({ account: { isDefault: true, short: true } }))).toEqual(['access.listener:ok'])
  })

  it('reports a first-run secret beyond loopback or behind the proxy', () => {
    expect(answers(facts({ host: 'lan', account: { isDefault: true } }))).toEqual(['access.listener:problem'])
    expect(answers(facts({ proxied: true, account: { isDefault: true } }))).toEqual(['access.proxy:problem'])
    expect(accessFindings(facts({ host: 'lan', account: { isDefault: true } }))[0]!.fix).toContain('account secret default')
  })

  it('moves a running panel home with `restart`, since `up` would refuse', () => {
    const exposed = facts({ host: 'lan', account: { isDefault: true } })
    expect(accessFindings(exposed)[0]!.fix).toMatch(/ up --host local$/)
    expect(accessFindings({ ...exposed, panelRunning: true })[0]!.fix).toMatch(/ restart --host local$/)
  })

  it('warns about a short secret only where other machines reach the panel', () => {
    expect(answers(facts({ host: 'lan', account: { short: true } }))).toEqual(['access.secret:warning'])
    expect(answers(facts({ proxied: true, account: { short: true } }))).toEqual(['access.secret:warning'])
    expect(answers(facts({ account: { short: true } }))).toEqual(['access.listener:ok'])
  })
})
