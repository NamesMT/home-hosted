/**
 * Installing, refreshing and removing the agent skill on disk.
 *
 * One folder per target (`<root>/home-hosted/SKILL.md`), because that is the unit every Agent Skills
 * client scans. The targets themselves are the *cross-client* convention (`~/.agents/skills`), not
 * one product's private directory: a skill written there is found by every client that follows the
 * spec, and writing into a product's own folder would make `home-hosted` an ad for that product.
 *
 * Every function here takes its paths as arguments, so a test never touches the real home.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { AGENT_SKILL_NAME, agentSkill, skillVersionOf } from '#src/helpers/agent-skill'
import { writeFileAtomic } from '#src/helpers/atomic'

/** The folder name inside a skills root: the skill's own name, which the spec requires to match. */
export const SKILL_FILE = 'SKILL.md'

/**
 * One filesystem root that holds skills.
 *
 * Only the cross-client root is written by default. `~/.claude/skills` is *also* documented by the
 * spec as a location implementations scan for compatibility, and a machine that only runs Claude
 * Code reads it and not `.agents`, so both are offered — but a second copy costs a second catalog
 * line in every session that reads both, so the user chooses.
 */
export interface SkillTarget {
  /** Short name used on the command line (`agents`, `claude`). */
  id: string
  /** What this root is, for the person reading the output. */
  label: string
  /** Absolute path of the skills root. */
  root: string
  /** Whether `install` writes here when no `--target` is given. */
  byDefault: boolean
}

/** The roots this machine offers, home first. `home` is injectable so a test never reads the real one. */
export function skillTargets(home: string = os.homedir()): SkillTarget[] {
  return [
    { id: 'agents', label: 'cross-client skills (~/.agents/skills)', root: path.join(home, '.agents', 'skills'), byDefault: true },
    { id: 'claude', label: 'Claude Code skills (~/.claude/skills)', root: path.join(home, '.claude', 'skills'), byDefault: false },
  ]
}

/** What is on disk now. */
export interface SkillState {
  /** Whether our folder exists at all. */
  present: boolean
  /** The version it declares, or `null` when it declares none or cannot be read. */
  version: string | null
}

export type SkillChange
  = | { kind: 'install', from: null, to: string }
    | { kind: 'update', from: string, to: string }
    | { kind: 'downgrade', from: string, to: string }
    | { kind: 'repair', from: null, to: string }
    | { kind: 'current', from: string, to: string }

/** Where one target stands, before anything is written. */
export interface SkillPlanEntry extends SkillTarget {
  /** `<root>/home-hosted` */
  dir: string
  /** `<root>/home-hosted/SKILL.md` */
  file: string
  state: SkillState
  change: SkillChange
}

/** `home-hosted/SKILL.md` inside a root. */
export function skillDir(root: string): string {
  return path.join(root, AGENT_SKILL_NAME)
}

export function skillFile(root: string): string {
  return path.join(skillDir(root), SKILL_FILE)
}

/** Read what a target holds. A file that is not ours is treated as absent: it is not our folder to keep. */
export function readSkillState(file: string): SkillState {
  let content: string
  try {
    content = fs.readFileSync(file, 'utf8')
  }
  catch {
    return { present: false, version: null }
  }
  return { present: true, version: skillVersionOf(content) }
}

/**
 * Compare two release strings, following semver's precedence rules for the parts that matter here.
 *
 * A semver dependency would be a new runtime dependency for a few dozen lines of work, but the rules
 * it must respect are real: numeric fields compare numerically (`0.9.0` < `0.10.0`, which a string
 * compare gets wrong), and **a prerelease sorts below its release** (`0.20.2-rc.1` < `0.20.2`) —
 * without that, a skill stamped by a prerelease reads as "current" against the release that follows
 * it and never updates. Build metadata (`+9`) is ignored, as semver says.
 *
 * Returns `null` when either side is not a version, so the caller replaces it rather than guessing.
 */
export function compareVersions(left: string, right: string): number | null {
  const parse = (value: string): { core: number[], pre: string[] } | null => {
    const match = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(value.trim())
    if (match === null)
      return null
    return { core: match[1]!.split('.').map(Number), pre: match[2] === undefined ? [] : match[2].split('.') }
  }
  const a = parse(left)
  const b = parse(right)
  if (a === null || b === null)
    return null

  const length = Math.max(a.core.length, b.core.length)
  for (let index = 0; index < length; index++) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (diff !== 0)
      return diff
  }

  // Same core version: a release outranks any prerelease of it; two prereleases compare field by
  // field, numerically when both are numeric and lexically when either is not.
  if (a.pre.length === 0 && b.pre.length === 0)
    return 0
  if (a.pre.length === 0)
    return 1
  if (b.pre.length === 0)
    return -1
  const preLength = Math.max(a.pre.length, b.pre.length)
  for (let index = 0; index < preLength; index++) {
    const x = a.pre[index]
    const y = b.pre[index]
    // A shorter set of fields has lower precedence: `1.0.0-rc` < `1.0.0-rc.1`.
    if (x === undefined)
      return -1
    if (y === undefined)
      return 1
    const numeric = /^\d+$/
    if (numeric.test(x) && numeric.test(y)) {
      const diff = Number(x) - Number(y)
      if (diff !== 0)
        return diff
      continue
    }
    // Numeric identifiers always have lower precedence than alphanumeric ones.
    if (numeric.test(x) !== numeric.test(y))
      return numeric.test(x) ? -1 : 1
    if (x !== y)
      return x < y ? -1 : 1
  }
  return 0
}

/**
 * What writing `version` into this state would do.
 *
 * A version that cannot be compared is replaced: the skill is *ours* (same folder), and leaving a
 * file nothing can order means the refresh below can never tell whether it is stale.
 */
export function planChange(state: SkillState, version: string): SkillChange {
  if (!state.present)
    return { kind: 'install', from: null, to: version }
  if (state.version === null)
    return { kind: 'repair', from: null, to: version }
  const order = compareVersions(state.version, version)
  if (order === null)
    return { kind: 'repair', from: null, to: version }
  if (order === 0)
    return { kind: 'current', from: state.version, to: version }
  return order < 0
    ? { kind: 'update', from: state.version, to: version }
    : { kind: 'downgrade', from: state.version, to: version }
}

/** Plan every target for a release, writing nothing. */
export function planSkill(version: string, targets: readonly SkillTarget[]): SkillPlanEntry[] {
  return targets.map((target) => {
    const file = skillFile(target.root)
    const state = readSkillState(file)
    return { ...target, dir: skillDir(target.root), file, state, change: planChange(state, version) }
  })
}

/** Write the skill into one planned target. Returns the file written. */
export function writeSkill(entry: SkillPlanEntry, version: string): string {
  writeFileAtomic(entry.file, agentSkill(version).content, { mode: 0o644 })
  return entry.file
}

/**
 * Remove our folder. Only ever called for a path `skillDir()` built, so a bad `--target` cannot
 * delete a skills root or anything beside it.
 */
/**
 * Remove the skill. Returns whether anything was removed.
 *
 * A skill folder may be a **symlink** to a directory elsewhere (clients such as Claude Code document
 * that as supported), so this resolves the link first — but it never recurses into it. Following the
 * link and deleting the target recursively would destroy whatever else lives in a directory this
 * program was never told about: a symlink at `home-hosted` pointing at `~/projects/servers` would
 * take the whole project with it. Only the file this package writes is ours to delete; anything else
 * in the folder is left alone, and the folder goes only when that leaves it empty.
 */
export function removeSkill(root: string): boolean {
  const dir = skillDir(root)
  let stat: fs.Stats
  try {
    stat = fs.lstatSync(dir)
  }
  catch {
    return false
  }

  if (stat.isSymbolicLink()) {
    // Delete only the file this package wrote, resolved *through* the link, then unlink. The target
    // directory itself is not ours and is never removed recursively.
    let target: string | null = null
    try {
      target = fs.realpathSync(dir)
    }
    catch {
      // A dangling link resolves to nothing; unlinking it below is still the right removal.
      target = null
    }
    // Only a directory can hold the skill. A link to a *file* is somebody's shortcut: unlinking it
    // is the whole removal, and building a path inside that file would be meaningless.
    if (target !== null && fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() === true)
      fs.rmSync(path.join(target, SKILL_FILE), { force: true })
    fs.rmSync(dir, { force: true })
    return true
  }

  // A real directory, and ours: `writeSkill` created it, so removing it whole is removing our own
  // folder. A file that is not `SKILL.md` there was put there by someone who chose this path.
  fs.rmSync(dir, { recursive: true, force: true })
  return true
}
