import os from 'node:os'
import { describe, expect, it } from 'vitest'
import { isLoopbackRequest, isOwnAddressRequest } from '#src/middleware/loopback'

const from = (ip: string, headers: Record<string, string> = {}) => ({ req: { raw: { ip, headers: new Headers(headers) } } })

describe('isOwnAddressRequest', () => {
  it('knows this machine by any of its addresses, without making a LAN one loopback', () => {
    const own = Object.values(os.networkInterfaces()).flatMap(list => list ?? []).map(entry => entry.address)
    for (const address of own)
      expect(isOwnAddressRequest(from(address)), address).toBe(true)
    for (const address of own.filter(entry => entry !== '127.0.0.1' && entry !== '::1'))
      expect(isLoopbackRequest(from(address)), address).toBe(false)
  })

  it('refuses another machine, and a caller a proxy relayed', () => {
    expect(isOwnAddressRequest(from('203.0.113.7'))).toBe(false)
    expect(isOwnAddressRequest(from('127.0.0.1', { 'x-forwarded-for': '203.0.113.7' }))).toBe(false)
  })
})
