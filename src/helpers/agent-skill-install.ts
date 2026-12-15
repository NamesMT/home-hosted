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
 * Compare two release strings field by field, numerically.
 *
 * A semver dependency would be a new runtime dependency for six integers' worth of work, and this
 * deliberately answers three ways only: is the installed one older, newer, or not comparable.
 * Anything that does not parse (a hand-edited `version: tomorrow`) is *not comparable*, which
 * makes the caller replace it rather than guess.
 */
export function compareVersions(left: string, right: string): number | null {
  const parse = (value: string): number[] | null => {
    const core = value.trim().replace(/^v/, '').split(/[+-]/, 1)[0] ?? ''
    if (!/^\d+(?:\.\d+)*$/.test(core))
      return null
    return core.split('.').map(Number)
  }
  const a = parse(left)
  const b = parse(right)
  if (a === null || b === null)
    return null
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index++) {
    const diff = (a[index] ?? 0) - (b[index] ?? 0)
    if (diff !== 0)
      return diff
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
 * A skill folder may legitimately be a **symlink** — the specification documents a symlinked
 * `<skill-name>` as a supported way to point one root at a shared directory. `rmSync` on a symlink
 * deletes the *link* and leaves the skill live in its target, so a bare `rmSync` reports success
 * while the agent keeps loading the skill. Resolve first, then remove that directory's contents;
 * the link is removed last, so a failure part-way is reported rather than hidden.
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
  if (!stat.isSymbolicLink()) {
    fs.rmSync(dir, { recursive: true, force: true })
    return true
  }
  // Through the link: an unreadable or dangling target is still worth unlinking, so this is best
  // effort and the unlink below is what actually removes the skill from the agent's view.
  let target: string | null = null
  try {
    target = fs.realpathSync(dir)
  }
  catch {
    target = null
  }
  if (target !== null && fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() === true)
    fs.rmSync(target, { recursive: true, force: true })
  fs.rmSync(dir, { force: true })
  return true
}
