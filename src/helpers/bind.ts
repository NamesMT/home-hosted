import os from 'node:os'

/** `os.networkInterfaces()` is slow and `lanAddress()` runs per server per state frame, so it is cached. */
const LAN_ADDRESS_TTL_MS = 30_000

let cached: { value: string | null, at: number } | null = null

/** This machine's first non-internal IPv4 address, or null; cached for `LAN_ADDRESS_TTL_MS`. */
export function lanAddress(now = Date.now()): string | null {
  if (cached !== null && now - cached.at < LAN_ADDRESS_TTL_MS)
    return cached.value

  let value: string | null = null
  for (const entries of Object.values(os.networkInterfaces())) {
    for (const entry of entries ?? []) {
      if (entry.family === 'IPv4' && !entry.internal) {
        value = entry.address
        break
      }
    }
    if (value !== null)
      break
  }

  cached = { value, at: now }
  return value
}

export function forgetLanAddress(): void {
  cached = null
}

/** The address a local client dials for a listener bound to `bound`: wildcard binds answer on loopback. */
export function dialHost(bound: string): string {
  return bound === '0.0.0.0' || bound === '::' || bound.length === 0 ? '127.0.0.1' : bound
}

export function bindHost(bind: string): string {
  if (bind === 'local')
    return '127.0.0.1'
  if (bind === 'lan')
    return '0.0.0.0'
  return bind
}

export function displayHost(bind: string): string {
  if (bind === 'local')
    return '127.0.0.1'
  if (bind === 'lan')
    return lanAddress() ?? '127.0.0.1'
  return bind
}

export function isExposed(bind: string): boolean {
  return bindHost(bind) !== '127.0.0.1'
}
