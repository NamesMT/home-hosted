import type { ConfigChange, ConfigUndone } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { confirmed, dim, fail, green, invocation, paint, printJson } from '#src/cli/io'
import { requirePanelApi } from '#src/cli/panel-api'
import { plainId, readRef } from '#src/cli/server-ref'
import { splitReordered } from '#src/config/change-log'
import { originLabel } from '#src/shared/origin-label'
import { changeText } from '#src/shared/patch-diff'
import { formatDateTimeIso } from '#src/shared/ui-format'

/** `history`: what changed in the config files, and undoing one change, through the running panel. */

const workspaceArg = { type: 'string', alias: 'w', description: 'the workspace whose changes (default: the panel\'s default workspace)' } as const
const panelArg = { type: 'boolean', description: 'the panel-wide settings and the reverse proxy instead of a workspace' } as const
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const

interface Where { base: string, query: { workspace?: string }, flag: string }

function where(args: { workspace?: unknown, panel?: unknown }): Where {
  const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : ''
  if (args.panel !== true)
    return { base: '/api/config-history', query: { workspace }, flag: workspace.length === 0 ? '' : ` -w ${workspace}` }
  if (workspace.length > 0)
    fail('--panel is the whole panel\'s settings, so it takes no --workspace')
  return { base: '/api/settings/history', query: {}, flag: ' --panel' }
}

async function changesOf({ base, query }: Where): Promise<ConfigChange[]> {
  return (await requirePanelApi('GET', base, { query, why: 'the panel compares each change with the config in force' })).changes as ConfigChange[]
}

const VALUE_WIDTH = 60

function short(value: unknown): string {
  const text = changeText(value, 'unset').replaceAll(/\s+/g, ' ')
  return text.length > VALUE_WIDTH ? `${text.slice(0, VALUE_WIDTH - 1)}…` : text
}

/** One change as `history` prints it. Exported for its test. */
export function changeLines(change: ConfigChange): string[] {
  const who = originLabel(change) || 'the panel'
  const note = change.undoes === undefined ? '' : ` · undoes ${change.undoes}`
  return [
    `${change.id}  ${formatDateTimeIso(change.at)}  ${who}${note}`,
    ...change.changes.map(({ path, before, after }) => dim(`  ${path}: ${short(before)} → ${short(after)}`)),
  ]
}

function affectedFields(change: ConfigChange) {
  return change.changes.flatMap(({ path, before, after }) => {
    if (path !== 'servers' && path !== 'jobs')
      return [{ path, before }]
    return splitReordered([{ path: [path], before, after }]).map(diff => ({ path: diff.path.join('.'), before: diff.before }))
  })
}

function removals(fields: ReturnType<typeof affectedFields>): string[] {
  return fields.filter(({ path, before }) => before === undefined && /^(?:servers|jobs)\.[^.]+$/.test(path)).map(field => field.path)
}

function serverHistory(changes: ConfigChange[], id: string, limit: number) {
  const target = `servers.${id}`
  const matches = []
  for (const change of changes) {
    if (change.file !== 'servers')
      continue
    const fields = affectedFields(change)
    const paths = change.affectedPaths ?? fields.map(field => field.path)
    if (!paths.some(path => path === target || path.startsWith(`${target}.`)))
      continue
    matches.push({
      id: change.id,
      at: change.at,
      actor: change.actor,
      via: change.via,
      undoes: change.undoes,
      paths,
      changedSince: change.changedSince,
      removesOnUndo: removals(fields),
      ...(change.changes.some(diff => diff.path === 'servers') ? { wholeList: true } : {}),
    })
    if (matches.length === limit)
      break
  }
  return matches
}

const lsCommand = defineCommand({
  meta: { name: 'ls' },
  args: { workspace: workspaceArg, panel: panelArg, server: { type: 'string' }, limit: { type: 'string', description: 'how many, newest first (default: 20)' }, json: jsonArg },
  async run({ args }) {
    const limit = args.limit === undefined ? 20 : /^\d+$/.test(args.limit) ? Number(args.limit) : 0
    if (limit < 1)
      fail('--limit needs a whole number, 1 or more')
    const target = where(args)
    if (args.server !== undefined) {
      if (args.panel)
        fail('--server takes a workspace, not --panel')
      if (!target.query.workspace)
        fail('use history ls --server <id> -w <workspace>')
      const { id, workspace } = readRef(plainId(args.server, 'history ls --server'), target.query.workspace)
      const changes = serverHistory(await changesOf(where({ workspace })), id, limit)
      printJson({ workspaceId: workspace, server: id, changes })
      return
    }
    const changes = (await changesOf(target)).slice(0, limit)
    if (args.json === true) {
      printJson({ changes })
      return
    }
    if (changes.length === 0) {
      process.stdout.write(`${dim('no changes recorded yet')}\n`)
      return
    }
    process.stdout.write(`${changes.flatMap(changeLines).join('\n')}\n`)
    process.stdout.write(`${dim(`\`${invocation()} history undo <id>${target.flag}\` takes one back`)}\n`)
  },
})

const undoCommand = defineCommand({
  meta: { name: 'undo' },
  args: {
    id: { type: 'positional', required: false, description: 'the change, from `history ls`' },
    workspace: workspaceArg,
    panel: panelArg,
    yes: { type: 'boolean', alias: 'y', description: 'do not ask' },
    json: jsonArg,
  },
  async run({ args }) {
    const target = where(args)
    const id = String(args.id ?? '')
    const change = id.length === 0 ? undefined : (await changesOf(target)).find(entry => entry.id === id)
    if (change === undefined)
      fail(id.length === 0 ? `which change? \`${invocation()} history ls${target.flag}\` lists them` : `no change here has the id "${id}" — \`${invocation()} history ls${target.flag}\` lists them`)
    if (change.changedSince.length)
      fail(`${change.changedSince.join(', ')} changed again since — undo the later change first, or edit it yourself`)
    const added = removals(affectedFields(change))
    const cost = added.length === 0 ? '' : `\nThis removes ${added.join(', ')}, stopping what runs, with the stored secrets.`
    if (!await confirmed(`${changeLines(change).join('\n')}${cost}\nTake this back?`, args.yes === true))
      fail('nothing was changed')
    const undone = await requirePanelApi('POST', `${target.base}/${encodeURIComponent(id)}/undo`, { query: target.query, why: 'undoing goes through the panel' }) as unknown as ConfigUndone
    if (args.json === true) {
      printJson(undone)
      return
    }
    process.stdout.write(`${green('undone')} ${id}\n`)
    for (const warning of undone.warnings)
      process.stdout.write(`${paint('33', 'note')} ${warning}\n`)
    if (undone.move !== undefined)
      process.stdout.write(`${dim(`  the panel moves to ${undone.move.targetUrl ?? undone.move.control.url}`)}\n`)
  },
})

const HISTORY_SUBCOMMANDS = ['ls', 'undo']

export const historyCommand = defineCommand({
  meta: { name: 'history' },
  args: { command: { type: 'positional', required: false } },
  subCommands: { ls: lsCommand, undo: undoCommand },
  run({ args }) {
    if (!HISTORY_SUBCOMMANDS.includes(String(args.command ?? '')))
      fail(`use \`${invocation()} history ls|undo\``)
  },
})
