import type { ProxyRoute } from './contracts'

/** Who a route opens for, in one line; `null` for everyone. */
export function accessSummary(access: ProxyRoute['access'], signedIn = 'signed-in accounts'): string | null {
  return access === undefined ? null : [...access.signIn === true ? [signedIn] : [], ...access.networks ?? []].join(', ')
}
