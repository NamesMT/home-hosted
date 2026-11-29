import fs from 'node:fs'
import { hasLegacyLayout, legacy } from '#src/helpers/paths'
import { appVersion } from '#src/helpers/version'

/**
 * Refuses a pre-workspace state directory (no `.hh`) before any path resolves into it, rather than
 * reading it as empty. The 0.7 line performs that migration.
 */
export function ensureLayout(): void {
  if (!hasLegacyLayout())
    return

  const found = [legacy.configPath, legacy.secretsPath].filter(file => fs.existsSync(file))
  throw new Error(
    `${found.join(', ')} belongs to home-hosted 0.6.x, which ${appVersion()} no longer relocates.\n`
    + '  Install the latest 0.7.x once — it moves that state into .hh/ on its first run — then start this release.\n'
    + '  Nothing has been changed or deleted.',
  )
}
