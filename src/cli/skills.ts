/**
 * `skills` — give the coding agents on this machine a skill that finds the panel.
 *
 * - `install` (the default) writes the default roots, or the `--target`s and `--dir`s named; a
 *   `--dir` is recorded so `up` keeps it current and `uninstall` removes it;
 * - `update` rewrites the skill only where it is installed; `status` reports and writes nothing;
 * - `uninstall` removes it from every root that has it, or from the ones named;
 * - `export <dir>` writes one copy that nothing tracks, and `export -` prints it.
 *
 * Each plans first, so running one twice changes nothing.
 */
import type { AgentSkillInput } from '#src/helpers/agent-skill'
import type { SkillEnv, SkillPlanEntry, SkillTarget, SkillTargetId } from '#src/helpers/agent-skill-install'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { SKILL_TARGET_IDS } from '#src/helpers/agent-skill-install'

export const skillsArgs = {
  action: { type: 'positional', description: 'install (default), update, status, uninstall or export', required: false },
  path: { type: 'positional', description: 'export: the directory to write into, or - for stdout', required: false },
  target: { type: 'string', description: `${SKILL_TARGET_IDS.join(', ')}; repeat or comma-separate` },
  dir: { type: 'string', description: 'a skills directory of your own, kept current by `up`; repeat for more' },
  json: { type: 'boolean', description: 'print machine-readable JSON', default: false },
} as const

const ACTIONS = ['install', 'update', 'status', 'uninstall', 'export'] as const
export type SkillsAction = (typeof ACTIONS)[number]

export interface SkillsFlags {
  action?: string
  path?: string
  target?: string | string[]
  dir?: string | string[]
  json?: boolean
}

export interface ParsedSkillsFlags {
  action: SkillsAction
  /** Named roots asked for; `null` when none were. */
  ids: SkillTargetId[] | null
  /** `--dir` roots, resolved. */
  dirs: string[]
  /** `export`'s destination, or `-`. */
  exportTo: string | null
}

function listOf(value: string | string[] | undefined): string[] {
  return (value === undefined ? [] : [value].flat()).flatMap(item => item.split(',')).map(item => item.trim()).filter(item => item.length > 0)
}

/** The action and what it acts on, or a refusal. */
export function parseSkillsFlags(flags: SkillsFlags): ParsedSkillsFlags | { error: string } {
  const named = flags.action?.trim() || 'install'
  if (!(ACTIONS as readonly string[]).includes(named))
    return { error: `unknown action \`${named}\` — use ${ACTIONS.map(action => `\`skills ${action}\``).join(', ')}` }
  const action = named as SkillsAction
  const ids = [...new Set(listOf(flags.target))]
  const unknown = ids.filter(id => !(SKILL_TARGET_IDS as readonly string[]).includes(id))
  if (unknown.length > 0)
    return { error: `unknown --target ${unknown.map(id => `\`${id}\``).join(', ')} — the targets are ${SKILL_TARGET_IDS.map(id => `\`${id}\``).join(', ')}` }
  // A directory name may hold a comma, so `--dir` is split only by repeating it.
  const dirs = [...new Set((flags.dir === undefined ? [] : [flags.dir].flat()).map(dir => dir.trim()).filter(dir => dir.length > 0).map(dir => path.resolve(dir)))]
  const exportTo = flags.path?.trim() || null

  if (action === 'export') {
    if (exportTo === null)
      return { error: '`skills export` needs a directory, or `-` to print the skill' }
    if (ids.length > 0 || dirs.length > 0)
      return { error: '`skills export` writes one copy to the directory it is given; --target and --dir are for install' }
  }
  else if (exportTo !== null) {
    return { error: `\`skills ${action}\` takes no path — use --dir <path> for a directory of your own` }
  }
  return { action, ids: ids.length === 0 ? null : ids as SkillTargetId[], dirs, exportTo }
}

export interface SkillsContext {
  /** Where the named roots hang off: the user's home directory. */
  home: string
  env: SkillEnv
  /** The skill this release writes, for this panel. */
  skill: AgentSkillInput
  /** This panel home's list of `--dir` roots, and how to create its directory. */
  trackedFile: string
  ensureDir: (dir: string) => void
}

/** Everything is injected, so a test never writes into the machine's real skills directories. */
export async function runSkills(flags: SkillsFlags, context: SkillsContext): Promise<void> {
  const parsed = parseSkillsFlags(flags)
  if ('error' in parsed)
    fail(parsed.error)
  const { action, ids, dirs } = parsed
  const install = await import('#src/helpers/agent-skill-install')
  const json = flags.json === true

  if (action === 'export')
    return exportSkill(parsed.exportTo!, context, json)

  const named = install.skillTargets(context.home, context.env)
  const tracked = install.readTrackedDirs(context.trackedFile)
  const explicit = ids !== null || dirs.length > 0
  // `install` writes the defaults; the others look at every root this machine and home know about.
  const chosen: SkillTarget[] = explicit
    ? [...named.filter(target => ids?.includes(target.id as SkillTargetId) === true), ...dirs.map(install.dirTarget)]
    : action === 'install'
      ? named.filter(target => target.byDefault)
      : [...named, ...tracked.map(install.dirTarget)]

  if (action === 'uninstall') {
    const results = chosen.map(target => ({ target, removed: install.removeSkill(target.root) }))
    const untrack = new Set(chosen.filter(target => target.id === 'dir').map(target => target.root))
    if (untrack.size > 0)
      install.writeTrackedDirs(context.trackedFile, tracked.filter(dir => !untrack.has(dir)), context.ensureDir)
    if (json)
      return printJson({ action, targets: results.map(({ target, removed }) => ({ id: target.id, root: target.root, removed })) })
    for (const { target, removed } of results)
      process.stdout.write(removed ? `${green('removed')} ${dim(install.skillFile(target.root))}\n` : `${dim(`no skill in ${target.root}`)}\n`)
    return
  }

  const plan = install.planSkill(chosen, context.skill)
  const writes = action === 'status'
    ? []
    : plan.filter(entry => entry.change === 'install' ? action === 'install' : entry.change === 'update')
  for (const entry of writes)
    install.writeSkill(entry.file, context.skill)
  if (action === 'install' && dirs.length > 0)
    install.writeTrackedDirs(context.trackedFile, [...tracked, ...dirs], context.ensureDir)

  const { version, command, home } = context.skill
  if (json) {
    return printJson({
      action,
      version,
      command,
      targets: plan.map(entry => ({
        id: entry.id,
        file: entry.file,
        change: entry.change,
        installedVersion: entry.installed?.version ?? null,
        installedHome: entry.installed?.home ?? null,
        written: writes.includes(entry),
      })),
    })
  }

  for (const entry of plan)
    process.stdout.write(`${describe(entry, writes.includes(entry), version, home)}  ${dim(`${entry.file} — ${entry.label}`)}\n`)
  if (plan.length === 0)
    process.stdout.write(`${dim('no skills root to look at')}\n`)
  if (writes.length > 0) {
    process.stdout.write(`\n${dim(`Agents reach the panel as: ${command}`)}\n`)
    process.stdout.write(`${dim(`New agent sessions pick it up; \`${invocation()} up\` keeps it current after an upgrade.`)}\n`)
  }
  else if (action === 'status' && plan.some(entry => entry.change === 'install' || entry.change === 'update')) {
    process.stdout.write(`\n${dim(`\`${invocation()} skills\` installs or refreshes it.`)}\n`)
  }
}

async function exportSkill(destination: string, context: SkillsContext, json: boolean): Promise<void> {
  const { renderAgentSkill } = await import('#src/helpers/agent-skill')
  const content = renderAgentSkill(context.skill)
  if (destination === '-') {
    if (json)
      return printJson({ action: 'export', file: null, content })
    process.stdout.write(content)
    return
  }
  const { skillFile, writeSkill } = await import('#src/helpers/agent-skill-install')
  const file = skillFile(path.resolve(destination))
  fs.mkdirSync(path.dirname(file), { recursive: true })
  writeSkill(file, context.skill)
  if (json)
    return printJson({ action: 'export', file })
  process.stdout.write(`${green('exported')} ${dim(file)}\n`)
  process.stdout.write(`${dim(`Nothing keeps this copy current; \`${invocation()} skills install --dir <dir>\` does.`)}\n`)
}

function describe(entry: SkillPlanEntry, written: boolean, version: string, home: string): string {
  const name = bold('home-hosted')
  const from = entry.installed?.version ?? 'an unversioned copy'
  // What differs, so a skill for another panel is not reported as merely old.
  const why = entry.installed?.home != null && entry.installed.home !== home
    ? `points at ${entry.installed.home}`
    : from === version ? 'differs from what this release writes' : 'is out of date'
  switch (entry.change) {
    case 'install':
      return written ? `${green('installed')} ${name} ${version}` : dim(`not installed`)
    case 'update':
      return written ? `${green('updated')} ${name} ${from} → ${version}` : `${name} ${from} ${why}`
    case 'current':
      return `${name} ${version} is current`
    case 'newer':
      return `kept ${name} ${from}, newer than this CLI's ${version}`
  }
}

/**
 * What `up` does: refresh the skill wherever it is installed — the named roots and this home's `--dir`
 * roots — and, when `hint` is set, say which default roots have none.
 */
export async function refreshSkillsOnUp(context: Pick<SkillsContext, 'home' | 'env' | 'skill' | 'trackedFile'> & { hint: boolean }): Promise<string[]> {
  const { dirTarget, readTrackedDirs, refreshInstalledSkills, skillTargets } = await import('#src/helpers/agent-skill-install')
  const targets = [...skillTargets(context.home, context.env), ...readTrackedDirs(context.trackedFile).map(dirTarget)]
  const outcome = refreshInstalledSkills(targets, context.skill, path.join(context.home, '.home-hosted'))
  const notes = outcome.refreshed.map(file => `refreshed the agent skill for this release: ${dim(file)}`)
  if (context.hint && outcome.error === null && outcome.missing.length > 0)
    notes.push(`${missingLabel(outcome.missing)} will not find this panel — \`${invocation()} skills\` installs a skill for them`)
  return notes
}

function missingLabel(missing: SkillTarget[]): string {
  return missing.length === 1 && missing[0]!.id === 'claude' ? 'Claude Code' : 'coding agents'
}

/** The real machine: the user's home, this process's environment and this panel home's state. */
export async function realSkillsContext(): Promise<SkillsContext> {
  const { currentAgentSkill } = await import('#src/helpers/agent-skill-install')
  const { agentSkillsPath, ensureStateDir } = await import('#src/helpers/paths')
  return {
    home: os.homedir(),
    env: { DSH_HOME: process.env.DSH_HOME },
    skill: await currentAgentSkill(),
    trackedFile: agentSkillsPath,
    ensureDir: dir => ensureStateDir(dir),
  }
}

export const skillsCommand = defineCommand({
  meta: { name: 'skills' },
  args: skillsArgs,
  run: async ({ args }) => {
    await runSkills({
      action: typeof args.action === 'string' ? args.action : undefined,
      path: typeof args.path === 'string' ? args.path : undefined,
      target: args.target as string | string[] | undefined,
      dir: args.dir as string | string[] | undefined,
      json: args.json === true,
    }, await realSkillsContext())
  },
})
