import { CONFIG_SCHEMA } from '#src/config/migrations'

/**
 * Every raw write of a `settings.json` or `servers.config.json` must go through this:
 * an unstamped file reads as the oldest schema and is refused as needing a migration.
 */
export function configJson(config: unknown): string {
  return JSON.stringify({ ...(config as Record<string, unknown>), meta: { writtenBy: 'test', schema: CONFIG_SCHEMA } }, null, 2)
}

/** The parsed form, for a fixture that wants to tweak what it wrote. */
export function configObject(config: unknown): Record<string, unknown> {
  return JSON.parse(configJson(config)) as Record<string, unknown>
}
