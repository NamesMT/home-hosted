import type { Finding } from '#src/cli/doctor/finding'
import type { ControlConfig, ProxyConfig } from '#src/shared/contracts'
import { passed, problem, warning } from '#src/cli/doctor/finding'
import { invocation } from '#src/cli/io'
import { checkExposure, checkProxyExposure } from '#src/services/exposure'

export interface AccessFacts {
  /** With the address the panel listens on now, when it is running. */
  control: ControlConfig
  proxy: ProxyConfig
  panelRunning: boolean
  panelPorts: number[]
  accounts: ReadonlyArray<{ id: string, enabled: boolean, isDefault?: boolean, short?: boolean }>
}

export function accessFindings({ control, proxy, panelRunning, panelPorts, accounts }: AccessFacts): Finding[] {
  const passwordSet = accounts.some(account => account.enabled)
  const firstRun = accounts.find(account => account.isDefault === true)
  const authEnabled = control.auth.enabled
  const fix = !passwordSet
    ? `${invocation()} account create admin`
    : !authEnabled
        ? `${invocation()} account enable-auth`
        : `${invocation()} account secret ${firstRun?.id ?? '<id>'}`

  const findings: Finding[] = []
  const exposure = checkExposure(control, passwordSet, firstRun !== undefined)
  if (exposure.blockedReason !== null) {
    findings.push(problem('access.listener', 'the panel may not be exposed like this', {
      detail: exposure.blockedReason,
      // `up` refuses a new address while a panel runs.
      fix: `${fix}, or ${invocation()} ${panelRunning ? 'restart' : 'up'} --host local`,
    }))
  }

  const proxied = checkProxyExposure(proxy, authEnabled, passwordSet, firstRun !== undefined, panelPorts)
  if (proxied !== null)
    findings.push(problem('access.proxy', 'the reverse proxy may not serve the panel like this', { detail: proxied, fix }))

  // Asked with nothing guarded, the rule answers exactly when a route serves the panel.
  const served = checkProxyExposure(proxy, false, false, false, panelPorts) !== null
  const short = accounts.find(account => account.enabled && account.short === true)
  if (short !== undefined && findings.length === 0 && (exposure.exposed || served))
    findings.push(warning('access.secret', `account "${short.id}" has a short secret while the panel is reachable from other machines`, { fix: `${invocation()} account secret ${short.id}` }))

  if (findings.length > 0)
    return findings
  return [passed('access.listener', exposure.exposed || served ? 'the panel is reachable from other machines, with your own secret' : 'the panel is reachable only from this machine')]
}
