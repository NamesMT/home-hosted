import type { RouteDraft } from '../src/lib/proxy'
import { describe, expect, it } from 'vitest'
import { cloneRoutes, toProxyRoutes } from '../src/lib/proxy'

/**
 * `upstreamSkipVerify` survives the dialog's clone and is sent only when set, so older panels never see it.
 * The stock UI's rendered control is in `uis/stock/test/proxy-route-dialog.test.ts`.
 */
function route(overrides: Partial<RouteDraft> = {}): RouteDraft {
  return {
    key: 'row-1',
    id: 'nas',
    host: 'nas.example.com',
    target: 'external',
    workspace: '',
    server: '',
    url: 'https://10.0.0.5:8443',
    path: '',
    tls: 'off',
    enabled: true,
    dnsAccount: '',
    ...overrides,
  }
}

describe('the upstream verification opt-out in noc-console', () => {
  it('survives the clone the dialog fills its form from', () => {
    const [draft] = cloneRoutes([route({ upstreamSkipVerify: true })])
    expect(draft!.upstreamSkipVerify, 'a clone must keep the opt-out, or Save clears it').toBe(true)
  })

  it('is on the wire only when set', () => {
    expect(toProxyRoutes(cloneRoutes([route({ upstreamSkipVerify: true })]))[0])
      .toMatchObject({ upstreamSkipVerify: true })
    // Absent, not `false`: a route that verifies sends no key at all.
    expect(toProxyRoutes(cloneRoutes([route()]))[0]).not.toHaveProperty('upstreamSkipVerify')
  })
})
