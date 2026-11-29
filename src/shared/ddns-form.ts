import type { DdnsAccount, DdnsConfig, DdnsDomain, DdnsPatch } from './contracts'
import { clonePlain } from './clone'
import { diffFields } from './patch-diff'

/** The DDNS form both UIs edit: the draft, the wire shape a save sends, and the diff. */

/** The draft relaxes the regex-constrained fields; `key` is stable so editing `host` keeps the caret. */
export type DraftDomain = Omit<DdnsDomain, 'host'> & { host: string, key: string }
export type DraftAccount = Omit<DdnsAccount, 'id'> & { id: string }
export type DraftConfig = Omit<DdnsConfig, 'domains' | 'accounts'> & { domains: DraftDomain[], accounts: DraftAccount[] }

let counter = 0

function newDraftKey(): string {
  counter += 1
  return `ddns-row-${counter}`
}

export function newDraftDomainKey(): string {
  return newDraftKey()
}

/** A detached, plain copy of a config the form may hold reactively (see `clonePlain`). */
export function cloneDdnsConfig(config: DdnsConfig | DraftConfig): DraftConfig {
  const clone = clonePlain(config) as DraftConfig
  clone.domains = clone.domains.map(domain => ({ ...domain, key: (domain as DraftDomain).key ?? newDraftKey() }))
  return clone
}

/** The wire shape: a row key is a UI detail, and the schema rejects undeclared keys. */
export function toDdnsConfig(draft: DraftConfig | DdnsConfig): DdnsConfig {
  const clone = clonePlain(draft) as DraftConfig
  return {
    ...clone,
    domains: clone.domains.map(({ key: _key, ...domain }) => domain),
  } as unknown as DdnsConfig
}

/** Compares two blocks the way the server sees them, ignoring row keys. */
export function ddnsConfigEquals(a: DdnsConfig | DraftConfig | null, b: DdnsConfig | DraftConfig | null): boolean {
  if (a === null || b === null)
    return a === b
  return JSON.stringify(toDdnsConfig(a)) === JSON.stringify(toDdnsConfig(b))
}

/**
 * What this form moved, in the wire shape. `ipv4`/`ipv6` diff per member; `accounts`/`domains` are
 * leaves because the route replaces both lists whole.
 */
export function ddnsConfigPatch(baseline: DdnsConfig | DraftConfig, draft: DdnsConfig | DraftConfig): DdnsPatch | null {
  const patch = diffFields(
    toDdnsConfig(baseline) as unknown as Record<string, unknown>,
    toDdnsConfig(draft) as unknown as Record<string, unknown>,
    ['ipv4', 'ipv6'],
  )
  return Object.keys(patch).length === 0 ? null : patch as DdnsPatch
}

/** The schema's own defaults for the two required numbers. */
export const DDNS_DEFAULTS = { intervalMs: 300000, ttl: 1 } as const

/** A cleared box (`NaN`/`null`) would serialize to `null`, which the schema rejects: use the default. */
export function requiredDdnsNumber(value: number | null, key: keyof typeof DDNS_DEFAULTS): number {
  return value === null || Number.isNaN(value) ? DDNS_DEFAULTS[key] : value
}

/**
 * Which DDNS answers still belong on screen, so one workspace's policy never lands in another's form.
 * A full read must be the latest of its kind; an action's answer only needs its workspace still shown.
 */
export function createDdnsReads(active: () => string): { load: () => () => boolean, action: () => () => boolean } {
  let generation = 0
  return {
    load: () => {
      const mine = ++generation
      const id = active()
      return () => mine === generation && id === active()
    },
    action: () => {
      const id = active()
      return () => id === active()
    },
  }
}
