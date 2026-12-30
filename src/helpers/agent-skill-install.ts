/**
 * Installing, refreshing and removing the agent skill on disk: one `<root>/home-hosted/SKILL.md` per
 * skills root, the unit every Agent Skills client scans.
 *
 * - `agents` (`~/.agents/skills`): the cross-client root — Codex, Cursor, Copilot, Gemini CLI,
 *   OpenCode, …;
 * - `claude` (`~/.claude/skills`): Claude Code reads only its own folder. Written even before Claude
 *   Code is set up, so a later install finds the skill already there;
 * - any directory a person names with `--dir`, recorded per panel home so `up` keeps it current.
 *
 * A client that reads two of these sees two identical entries under one name. Every function takes
 * its paths as arguments, so a test never touches the real home.
 */
import type { AgentSkillInput } from '#src/helpers/agent-skill'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { AGENT_SKILL_NAME, renderAgentSkill, skillMetadata } from '#src/helpers/agent-skill'
import { writeFileAtomic } from '#src/helpers/atomic'
import { readStateFile } from '#src/helpers/config-text'
import { isStandalone } from '#src/helpers/runtime'
import { isRecord } from '#src/shared/shape'

export const SKILL_FILE = 'SKILL.md'

/** The named roots, in the order they are listed. One list, so a new root is reachable by construction. */
const NAMED_TARGETS = [
  { id: 'agents', label: 'Codex, Cursor, Copilot, Gemini CLI, OpenCode and other clients', byDefault: true, root: (home: string) => path.join(home, '.agents', 'skills') },
  { id: 'claude', label: 'Claude Code', byDefault: true, root: (home: string) => path.join(home, '.claude', 'skills') },
] as const satisfies ReadonlyArray<{ id: string, label: string, byDefault: boolean, root: (home: string) => string }>

export const SKILL_TARGET_IDS = NAMED_TARGETS.map(target => target.id) as Array<(typeof NAMED_TARGETS)[number]['id']>
export type SkillTargetId = (typeof NAMED_TARGETS)[number]['id']

export interface SkillTarget {
  /** A named root, or `dir` for a directory a person chose. */
  id: SkillTargetId | 'dir'
  /** Which clients read this root, for the person reading the output. */
  label: string
  /** Absolute path of the skills root. */
  root: string
  /** Whether a bare `skills` writes here. */
  byDefault: boolean
}

export function skillTargets(home: string): SkillTarget[] {
  return NAMED_TARGETS.map(target => ({ id: target.id, label: target.label, byDefault: target.byDefault, root: target.root(home) }))
}

/** A directory a person named with `--dir`: a skills root like the others. */
export function dirTarget(root: string): SkillTarget {
  return { id: 'dir', label: 'a directory you chose', root: path.resolve(root), byDefault: false }
}

/**
 * The `--dir` roots this panel home keeps current (`.hh/agent-skills.json`). A missing or unreadable
 * file is no directories: the list is a convenience, never a reason to fail.
 */
export function readTrackedDirs(file: string): string[] {
  try {
    // By hand: the schema engine would triple what `skills` costs.
    const parsed: unknown = JSON.parse(readStateFile(file))
    const dirs: unknown = isRecord(parsed) ? parsed.dirs : null
    return Array.isArray(dirs) && dirs.every(dir => typeof dir === 'string') ? [...new Set(dirs.map(dir => path.resolve(dir)))] : []
  }
  catch {
    return []
  }
}

/** `ensureDir` creates the file's directory: `ensureStateDir` for a file under `.hh`. */
export function writeTrackedDirs(file: string, dirs: readonly string[], ensureDir: (dir: string) => void): void {
  const unique = [...new Set(dirs.map(dir => path.resolve(dir)))]
  if (unique.length === 0) {
    fs.rmSync(file, { force: true })
    return
  }
  ensureDir(path.dirname(file))
  writeFileAtomic(file, `${JSON.stringify({ dirs: unique }, null, 2)}\n`, { mode: 0o600 })
}

/**
 * - `install`: nothing there;
 * - `update`: ours, and not what this release writes (older, edited, or pointing elsewhere);
 * - `current`: byte-identical to what this release writes;
 * - `newer`: written by a later release, which is left alone rather than downgraded.
 */
export type SkillChange = 'install' | 'update' | 'current' | 'newer'

export interface SkillPlanEntry extends SkillTarget {
  /** `<root>/home-hosted/SKILL.md` */
  file: string
  /** What is on disk, or `null` when there is no readable skill. */
  installed: { version: string | null, home: string | null } | null
  change: SkillChange
  dsh: boolean
}

export function skillFile(root: string): string {
  return path.join(root, AGENT_SKILL_NAME, SKILL_FILE)
}

/** Where each target stands against the skill this release would write. Reads, never writes. */
export function planSkill(targets: readonly SkillTarget[], wanted: AgentSkillInput): SkillPlanEntry[] {
  const dshHome = process.env.DSH_HOME
  return targets.map((target) => {
    const file = skillFile(target.root)
    let dsh = target.id === 'dir' && !!dshHome && samePath(target.root, path.join(dshHome, 'skills'))
    let existing: string
    try {
      existing = fs.readFileSync(file, 'utf8')
    }
    catch {
      return { ...target, file, dsh, installed: null, change: 'install' }
    }
    // A panel can refresh a registered custom DSH root outside the harness environment.
    dsh ||= target.id === 'dir' && skillMetadata(existing, 'profile') === 'dsh'
    const content = renderAgentSkill(wanted, dsh)
    const installed = { version: skillMetadata(existing, 'version'), home: skillMetadata(existing, 'home') }
    const change: SkillChange = existing === content
      ? 'current'
      : installed.version !== null && (compareVersions(installed.version, wanted.version) ?? 0) > 0 ? 'newer' : 'update'
    return { ...target, file, dsh, installed, change }
  })
}

export function writeSkill(file: string, wanted: AgentSkillInput, dsh = false): void {
  writeFileAtomic(file, renderAgentSkill(wanted, dsh), { mode: 0o644 })
}

export interface RefreshOutcome {
  /** Files rewritten for this release. */
  refreshed: string[]
  /** Default targets with no skill: what `up` suggests installing. */
  missing: SkillTarget[]
  /** The first failure, when one happened; a refresh never throws. */
  error: string | null
}

/**
 * Keep an installed skill current — what `up` does. It never installs (that is the person's
 * decision), never downgrades, and rewrites only a skill that points at this panel's home: a second
 * panel on the machine, such as a dev checkout, must not take the agents over. A skill naming no home
 * (0.21.0 wrote none) meant the default one.
 */
export function refreshInstalledSkills(targets: readonly SkillTarget[], wanted: AgentSkillInput, defaultHome: string): RefreshOutcome {
  const outcome: RefreshOutcome = { refreshed: [], missing: [], error: null }
  try {
    for (const entry of planSkill(targets, wanted)) {
      if (entry.installed === null) {
        if (entry.byDefault)
          outcome.missing.push(entry)
        continue
      }
      if (entry.change !== 'update' || !samePath(entry.installed.home ?? defaultHome, wanted.home))
        continue
      try {
        writeSkill(entry.file, wanted, entry.dsh)
        outcome.refreshed.push(entry.file)
      }
      catch (error) {
        outcome.error ??= error instanceof Error ? error.message : String(error)
      }
    }
  }
  catch (error) {
    outcome.error ??= error instanceof Error ? error.message : String(error)
  }
  return outcome
}

/**
 * Remove the skill from one root. Returns whether there was one.
 *
 * Only `SKILL.md` is this package's: it is deleted, and the folder goes only when that leaves it
 * empty. A folder that is a symlink is unlinked, never followed into for a recursive delete — a link
 * pointing at a project directory must not take the project with it.
 */
export function removeSkill(root: string): boolean {
  const dir = path.join(root, AGENT_SKILL_NAME)
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
  if (stat === undefined)
    return false
  if (stat.isSymbolicLink()) {
    if (isDirectory(dir))
      fs.rmSync(path.join(dir, SKILL_FILE), { force: true })
    fs.rmSync(dir, { force: true })
    return true
  }
  if (!stat.isDirectory())
    return false
  const file = path.join(dir, SKILL_FILE)
  const had = fs.existsSync(file)
  fs.rmSync(file, { force: true })
  if (fs.readdirSync(dir).length === 0)
    fs.rmdirSync(dir)
  return had
}

export interface SkillCommandInput {
  /** The panel home (`dataRoot`). */
  home: string
  /** `~/.home-hosted`: a home equal to it needs no `--home`. */
  defaultHome: string
  /** This package's directory, where `bin/home-hosted.mjs` lives. */
  packageRoot: string
  execPath: string
  pathEnv: string
  platform: NodeJS.Platform
  /** `HHOSTED_INVOCATION`, which overrides the program, as it does for every printed hint. */
  override?: string
}

/**
 * The shell words an agent types to reach this panel. `hh` when the first `hh` on PATH is a
 * home-hosted install (any release talks to the same panel through its home); otherwise this runtime
 * and this package's entry by absolute path, which works from any shell and any PATH. `--home` is
 * added whenever the panel lives outside the default home.
 */
export function skillCommand(input: SkillCommandInput): string {
  const quote = (value: string): string => wordQuote(value, input.platform)
  const override = input.override?.trim()
  const program = override !== undefined && override.length > 0
    ? override
    : isStandalone()
      ? quote(input.execPath)
      : hhOnPath(input.pathEnv, input.platform)
        ? 'hh'
        : `${quote(input.execPath)} ${quote(path.join(input.packageRoot, 'bin', 'home-hosted.mjs'))}`
  return samePath(input.home, input.defaultHome) ? program : `${program} --home ${quote(input.home)}`
}

/** The first `hh` on PATH, if it is home-hosted's: a symlink to its entry, or a shim naming it. */
export function hhOnPath(pathEnv: string, platform: NodeJS.Platform): boolean {
  const names = platform === 'win32' ? ['hh.cmd', 'hh.exe', 'hh.ps1', 'hh'] : ['hh']
  for (const dir of pathEnv.split(platform === 'win32' ? ';' : ':').filter(part => part.length > 0)) {
    for (const name of names) {
      const candidate = path.join(dir, name)
      const stat = fs.statSync(candidate, { throwIfNoEntry: false })
      if (stat === undefined || !stat.isFile())
        continue
      try {
        if (/home-hosted\.mjs$/.test(fs.realpathSync(candidate)))
          return true
        // npm on Windows and pnpm everywhere write a small shim script that names the entry.
        return stat.size < 16_384 && fs.readFileSync(candidate, 'utf8').includes('home-hosted.mjs')
      }
      catch {
        return false
      }
    }
  }
  return false
}

/** Quote a word only when a shell would split or expand it, so the common case stays readable. */
function wordQuote(value: string, platform: NodeJS.Platform): string {
  if (platform === 'win32')
    return /[\s"&|<>^%\\]/.test(value) ? `"${value}"` : value
  return /^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll('\'', `'\\''`)}'`
}

/**
 * Semver precedence for the parts that matter here: numeric fields numerically (`0.9.0` < `0.10.0`),
 * a prerelease below its release (`0.21.0-rc.1` < `0.21.0`), build metadata ignored. `null` when
 * either side is not a version.
 */
export function compareVersions(left: string, right: string): number | null {
  const parse = (value: string): { core: number[], pre: string[] } | null => {
    const match = /^v?(\d+(?:\.\d+)*)(?:-([0-9A-Z.-]+))?(?:\+[0-9A-Z.-]+)?$/i.exec(value.trim())
    return match === null ? null : { core: match[1]!.split('.').map(Number), pre: match[2]?.split('.') ?? [] }
  }
  const a = parse(left)
  const b = parse(right)
  if (a === null || b === null)
    return null
  for (let index = 0; index < Math.max(a.core.length, b.core.length); index++) {
    const diff = (a.core[index] ?? 0) - (b.core[index] ?? 0)
    if (diff !== 0)
      return diff
  }
  if (a.pre.length === 0 || b.pre.length === 0)
    return b.pre.length - a.pre.length
  const numeric = /^\d+$/
  for (let index = 0; index < Math.max(a.pre.length, b.pre.length); index++) {
    const x = a.pre[index]
    const y = b.pre[index]
    if (x === undefined || y === undefined)
      return x === undefined ? -1 : 1
    if (numeric.test(x) && numeric.test(y)) {
      if (Number(x) !== Number(y))
        return Number(x) - Number(y)
    }
    else if (numeric.test(x) !== numeric.test(y)) {
      return numeric.test(x) ? -1 : 1
    }
    else if (x !== y) {
      return x < y ? -1 : 1
    }
  }
  return 0
}

function isDirectory(target: string): boolean {
  return fs.statSync(target, { throwIfNoEntry: false })?.isDirectory() === true
}

function samePath(left: string, right: string): boolean {
  const a = path.resolve(left)
  const b = path.resolve(right)
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
}

/** The skill this process would write: this release, this panel's home, the command that reaches it. */
export async function currentAgentSkill(): Promise<AgentSkillInput> {
  const { dataRoot } = await import('#src/helpers/paths')
  const { appVersion, packageRoot } = await import('#src/helpers/version')
  return {
    version: appVersion(),
    home: dataRoot,
    docs: isStandalone() ? `https://github.com/NamesMT/home-hosted/tree/v${appVersion()}/docs` : path.join(packageRoot(), 'docs'),
    command: skillCommand({
      home: dataRoot,
      defaultHome: path.join(os.homedir(), '.home-hosted'),
      packageRoot: packageRoot(),
      execPath: process.execPath,
      pathEnv: process.env.PATH ?? '',
      platform: process.platform,
      override: process.env.HHOSTED_INVOCATION,
    }),
  }
}
