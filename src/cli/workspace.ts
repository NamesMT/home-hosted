/**
 * `workspace ls|add|rename|rm` — the panel's workspaces. `ls` reads `workspaces.json` when no panel
 * runs; the others go through the panel's API, which creates and tears down a workspace's runtime.
 */
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, confirmed, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { answered, panelApi, requirePanelApi } from '#src/cli/panel-api'

const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const
const WHY = 'the panel creates and removes a workspace\'s runtime'

interface WorkspaceRow { id: string, label: string, serverCount?: number, runningCount?: number }

export const workspaceListCommand = defineCommand({
  meta: { name: 'ls' },
  args: { json: jsonArg },
  run: async ({ args }) => {
    const live = await panelApi('GET', '/api/workspaces')
    let rows: WorkspaceRow[]
    if (live !== null) {
      rows = answered(live).workspaces as WorkspaceRow[]
    }
    else {
      const { WorkspaceRegistry } = await import('#src/config/workspaces')
      const { workspacesPath } = await import('#src/helpers/paths')
      const registry = new WorkspaceRegistry(workspacesPath)
      registry.load({ write: false })
      if (registry.configError !== null)
        fail(`cannot read ${workspacesPath}: ${registry.configError}`)
      rows = registry.all().map(workspace => ({ id: workspace.id, label: workspace.label }))
    }
    if (args.json === true)
      return printJson({ workspaces: rows.map(row => ({ id: row.id, label: row.label, ...(row.serverCount === undefined ? {} : { servers: row.serverCount, running: row.runningCount }) })) })
    for (const row of rows)
      process.stdout.write(`${bold(row.id.padEnd(16))} ${row.label.padEnd(24)} ${row.serverCount === undefined ? dim('panel not running') : dim(`${row.runningCount}/${row.serverCount} running`)}\n`)
  },
})

export const workspaceAddCommand = defineCommand({
  meta: { name: 'add' },
  args: { id: { type: 'positional', required: false, description: 'its id (default: derived from the label)' }, label: { type: 'string', description: 'its display name' }, json: jsonArg },
  run: async ({ args }) => {
    const id = typeof args.id === 'string' && args.id.trim().length > 0 ? args.id.trim() : undefined
    const label = args.label?.trim()
    if (id === undefined && (label === undefined || label.length === 0))
      fail(`name it: \`${invocation()} workspace add <id> [--label "<name>"]\``)
    const answer = await requirePanelApi('POST', '/api/workspaces', { body: { ...(id === undefined ? {} : { id }), ...(label === undefined ? {} : { label }) }, why: WHY })
    if (args.json === true)
      return printJson(answer)
    const created = answer.workspace as WorkspaceRow
    process.stdout.write(`${green('added')} workspace ${created.id}\n${dim(`add servers to it with \`${invocation()} add <id> -w ${created.id} -- <command>\``)}\n`)
  },
})

export const workspaceRenameCommand = defineCommand({
  meta: { name: 'rename' },
  args: { id: { type: 'positional', required: false, description: 'the workspace id' }, label: { type: 'positional', required: false, description: 'its new display name' }, json: jsonArg },
  run: async ({ args }) => {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    const label = typeof args.label === 'string' ? args.label.trim() : ''
    if (id.length === 0 || label.length === 0)
      fail(`\`${invocation()} workspace rename <id> "<label>"\``)
    const answer = await requirePanelApi('PATCH', `/api/workspaces/${encodeURIComponent(id)}`, { body: { label }, why: WHY })
    if (args.json === true)
      return printJson(answer)
    process.stdout.write(`${green('renamed')} ${id} to ${label}\n`)
  },
})

export const workspaceRmCommand = defineCommand({
  meta: { name: 'rm' },
  args: { id: { type: 'positional', required: false, description: 'the workspace id' }, yes: { type: 'boolean', alias: 'y', description: 'remove without asking' }, json: jsonArg },
  run: async ({ args }) => {
    const id = typeof args.id === 'string' ? args.id.trim() : ''
    if (id.length === 0)
      fail(`which workspace? \`${invocation()} workspace rm <id>\``)
    if (!await confirmed(`remove workspace ${id}: stop every server in it and delete its config, secrets and logs`, args.yes === true))
      fail('nothing removed')
    const answer = await requirePanelApi('DELETE', `/api/workspaces/${encodeURIComponent(id)}`, { why: WHY })
    if (args.json === true)
      return printJson(answer)
    process.stdout.write(`${green('removed')} workspace ${id}\n`)
  },
})

const SUBCOMMANDS = { ls: workspaceListCommand, add: workspaceAddCommand, rename: workspaceRenameCommand, rm: workspaceRmCommand }

export const workspaceCommand = defineCommand({
  meta: { name: 'workspace' },
  args: { command: { type: 'positional', required: false } },
  subCommands: SUBCOMMANDS,
  run({ args }) {
    if (!(String(args.command ?? '') in SUBCOMMANDS))
      fail(`use \`${invocation()} workspace ${Object.keys(SUBCOMMANDS).join('|')}\``)
  },
})
