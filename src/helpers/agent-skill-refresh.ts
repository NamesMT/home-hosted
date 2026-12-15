/**
 * Keeping an *already installed* agent skill up to date.
 *
 * The rule this module exists to enforce: an upgrade may **refresh** a skill, never **install** one.
 * Installing is a decision about the user's machine and their agents' context; it is theirs to make
 * by running `home-hosted skills`. But once they have made it, a panel upgrade that left the skill
 * describing an older release would teach every agent the wrong commands, and nobody would notice —
 * so the refresh is automatic, silent, and offline (the content ships in this package).
 *
 * `up` is where it runs: it is the one command a panel upgrade is followed by, and it is already
 * allowed to touch the machine.
 */

/** Where a refresh looks, and what it found: enough to print a line, and nothing more. */
export interface RefreshOutcome {
  /** Targets whose skill was older than this release and has been rewritten. */
  refreshed: string[]
  /** Targets left alone because their skill is the same release, or newer. */
  kept: string[]
  /** The one reason a refresh did nothing, when it did nothing for a reason. */
  error: string | null
}

/**
 * Refresh every target that already holds our skill and is behind this release.
 *
 * `dryRun` performs the same inspection and writes nothing, which is what a test asserts against.
 */
export async function refreshInstalledSkill(options: { dryRun?: boolean } = {}): Promise<RefreshOutcome> {
  const outcome: RefreshOutcome = { refreshed: [], kept: [], error: null }
  let installer: typeof import('#src/helpers/agent-skill-install')
  let version: string
  try {
    installer = await import('#src/helpers/agent-skill-install')
    version = (await import('#src/helpers/version')).appVersion()
  }
  catch (error) {
    // An upgrade that cannot read its own manifest is a broken install, not a skill problem: the
    // command that called this still has work to do, and a hint about skills would be noise.
    outcome.error = error instanceof Error ? error.message : String(error)
    return outcome
  }

  for (const entry of installer.planSkill(version, installer.skillTargets())) {
    // Not installed here: installing is the user's call, made with `home-hosted skills`.
    if (!entry.state.present)
      continue
    if (entry.change.kind !== 'update' && entry.change.kind !== 'repair') {
      outcome.kept.push(entry.file)
      continue
    }
    if (options.dryRun === true) {
      outcome.refreshed.push(entry.file)
      continue
    }
    try {
      installer.writeSkill(entry, version)
      outcome.refreshed.push(entry.file)
    }
    catch (error) {
      // A read-only home or a permission-denied skills dir must never fail `up`.
      outcome.error = error instanceof Error ? error.message : String(error)
    }
  }
  return outcome
}
