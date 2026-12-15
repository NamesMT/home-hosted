/**
 * `skills` — teach the coding agents on this machine that `home-hosted` exists.
 *
 * An agent asked to "start the gateway" should find the panel that already supervises it, not
 * invent a second copy. The Agent Skills folder this command writes is how that discovery happens:
 * the agent's client lists the name and description at session start and loads the instructions
 * only when a task matches.
 *
 * Bare `skills` plans first and writes only when there is something to write, which is why the
 * `up`/`status` hint can suggest it: running it again on an unchanged machine changes nothing.
 */

import type { SkillPlanEntry, SkillTarget } from '#src/helpers/agent-skill-install'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, green, invocation, paint, printJson } from '#src/cli/io'
import { AGENT_SKILL_NAME } from '#src/helpers/agent-skill'
import { appVersion } from '#src/helpers/version'

export const skillsArgs = {
  action: { type: 'positional', description: 'install (default), update or uninstall', required: false, default: 'install' },
  target: { type: 'string', description: 'where: agents (~/.agents/skills, the cross-client root) or claude (~/.claude/skills); repeat to pick both' },
  uninstall: { type: 'boolean', description: 'remove the skill instead of installing it', default: false },
  json: { type: 'boolean', description: 'print machine-readable JSON', default: false },
} as const

/** `install`, `update` and `uninstall` are the three things a person types; anything else is a mistake. */
const ACTIONS = ['install', 'update', 'uninstall'] as const
type SkillsAction = (typeof ACTIONS)[number]

interface SkillsFlags {
  action?: string
  target?: string | string[]
  uninstall?: boolean
  json?: boolean
}

/**
 * `--target` accepts repeats (`--target agents --target claude`), a comma list, or one name. An empty
 * list means "the default", which is what a bare `skills` wants.
 */
export function targetsFromFlags(target: string | string[] | undefined): { ids: string[] | null, error: string | null } {
  const raw = target === undefined ? [] : Array.isArray(target) ? target : [target]
  const ids = raw.flatMap(value => value.split(',')).map(value => value.trim()).filter(value => value.length > 0)
  if (ids.length === 0)
    return { ids: null, error: null }
  const unknown = ids.filter(id => id !== 'agents' && id !== 'claude')
  if (unknown.length > 0)
    return { ids: null, error: `unknown --target ${unknown.map(id => `\`${id}\``).join(', ')} — the targets are \`agents\` and \`claude\`` }
  return { ids: [...new Set(ids)], error: null }
}

/**
 * The action a flag set asks for: the subcommand, or `--uninstall`. `--uninstall` plus an explicit
 * `install` is contradictory, so it is refused rather than silently resolved.
 */
export function actionFromFlags(flags: SkillsFlags): { action: SkillsAction | null, error: string | null } {
  const positional = flags.action?.trim() ?? ''
  const named = positional.length === 0 ? 'install' : positional
  if (!(ACTIONS as readonly string[]).includes(named))
    return { action: null, error: `\`skills ${positional}\` is not a thing to do — use \`skills\`, \`skills update\` or \`skills uninstall\`` }
  if (flags.uninstall === true) {
    if (named === 'uninstall')
      return { action: 'uninstall', error: null }
    if (named !== 'install')
      return { action: null, error: `\`--uninstall\` and \`skills ${named}\` ask for opposite things` }
    return { action: 'uninstall', error: null }
  }
  return { action: named as SkillsAction, error: null }
}

function describe(entry: SkillPlanEntry): string {
  switch (entry.change.kind) {
    case 'install':
      return `install ${bold(AGENT_SKILL_NAME)} ${entry.change.to}`
    case 'update':
      return `update ${bold(AGENT_SKILL_NAME)} ${entry.change.from} → ${entry.change.to}`
    case 'repair':
      return `repair ${bold(AGENT_SKILL_NAME)} ${entry.change.to}`
    case 'downgrade':
      return `keep ${bold(AGENT_SKILL_NAME)} ${entry.change.from} (newer than this CLI's ${entry.change.to})`
    case 'current':
      return `${bold(AGENT_SKILL_NAME)} ${entry.change.to} is current`
  }
}

/**
 * `home` is the directory the skills roots hang off. It defaults to the real home and is injectable
 * so a test can never write into the machine it runs on — a skills directory is a real, shared part
 * of a developer's environment, and a test that quietly installed into it would be a live edit.
 */
export async function runSkills(flags: SkillsFlags, home?: string): Promise<void> {
  const { action, error: actionError } = actionFromFlags(flags)
  const { ids, error: targetError } = targetsFromFlags(flags.target)
  // A refusal exits non-zero: a `--json` caller must be able to tell that nothing was written.
  if (actionError !== null) {
    process.stderr.write(`${paint('31', 'error')} ${actionError}\n`)
    process.exit(1)
  }
  if (targetError !== null) {
    process.stderr.write(`${paint('31', 'error')} ${targetError}\n`)
    process.exit(1)
  }

  const install = await import('#src/helpers/agent-skill-install')
  const all = install.skillTargets(home)
  const chosen: SkillTarget[] = ids === null ? all.filter(target => target.byDefault) : all.filter(target => (ids as string[]).includes(target.id))
  const version = appVersion()
  const json = flags.json === true

  if (action === 'uninstall') {
    const removed = chosen
      .map(target => ({ target, removed: install.removeSkill(target.root) }))
    if (json) {
      printJson({ action, version, targets: removed.map(item => ({ id: item.target.id, root: item.target.root, removed: item.removed })) })
      return
    }
    for (const item of removed) {
      process.stdout.write(item.removed
        ? `${green('removed')} ${AGENT_SKILL_NAME} from ${dim(item.target.root)}\n`
        : `${dim(`nothing to remove in ${item.target.root}`)}\n`)
    }
    return
  }

  const plan = install.planSkill(version, chosen)
  // `skills update` is the same write as `install`; the difference is that it says so when there is
  // nothing newer, rather than looking like a no-op success.
  const pending = plan.filter(entry => entry.change.kind === 'install' || entry.change.kind === 'update' || entry.change.kind === 'repair')
  const written = pending.map(entry => ({ entry, file: install.writeSkill(entry, version) }))

  if (json) {
    printJson({
      action,
      version,
      targets: plan.map(entry => ({
        id: entry.id,
        root: entry.root,
        file: entry.file,
        change: entry.change.kind,
        from: entry.change.from,
        to: entry.change.to,
      })),
    })
    return
  }

  for (const entry of plan)
    process.stdout.write(`${describe(entry)}  ${dim(entry.file)}\n`)

  if (written.length === 0) {
    process.stdout.write(`\n${dim('Every chosen target is already current. New agent sessions pick the skill up on their own.')}\n`)
    return
  }
  process.stdout.write(`\n${dim('Agent clients read this at session start: a new session can now find the panel and its servers.')}\n`)
  process.stdout.write(`${dim(`Remove it with \`${invocation()} skills uninstall\`. Run this again after an upgrade to refresh it.`)}\n`)
}

/**
 * The one-line hint `up` and `status` print: the skill is missing, or older than this release.
 *
 * Returns `null` when there is nothing to say, so a caller can print it unconditionally. It reads
 * the default targets only — a person who deliberately installed into one client's folder is not
 * nagged about the other. `home` is injectable for the same reason `runSkills` takes one.
 */
export async function skillsHintText(home?: string): Promise<string | null> {
  const { planSkill, skillTargets } = await import('#src/helpers/agent-skill-install')
  const defaults = planSkill(appVersion(), skillTargets(home).filter(target => target.byDefault))
  const missing = defaults.filter(entry => entry.change.kind === 'install')
  const stale = defaults.filter(entry => entry.change.kind === 'update' || entry.change.kind === 'repair')
  if (missing.length === 0 && stale.length === 0)
    return null
  if (stale.length > 0)
    return `the agent skill is from an older release — \`${invocation()} skills\` refreshes it`
  return `coding agents will not know about this panel — \`${invocation()} skills\` installs a skill for them`
}

export const skillsCommand = defineCommand({
  meta: { name: 'skills' },
  args: skillsArgs,
  run: async ({ args }) => {
    await runSkills({
      action: typeof args.action === 'string' ? args.action : undefined,
      target: args.target as string | string[] | undefined,
      uninstall: args.uninstall === true,
      json: args.json === true,
    })
  },
})
