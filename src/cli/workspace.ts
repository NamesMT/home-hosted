/**
 * `workspace ls|add|rename|rm|settings|start-all|stop-all` — the panel's workspaces, their own
 * settings (`defaults`, `logs`, `notifications`) and workspace-wide server lifecycle. `ls` reads
 * `workspaces.json` when no panel runs; the others go through the panel's API.
 */
import type { NotificationView } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, confirmed, dim, fail, green, invocation, printJson } from '#src/cli/io'
import { redactNotifications } from '#src/cli/notify'
import { answered, panelApi, requirePanelApi } from '#src/cli/panel-api'
import { buildSettingsPatch } from '#src/cli/settings'

function printWorkspaceSettings(answer: Record<string, unknown>): void {
  const notifications = answer.notifications
  printJson(notifications && typeof notifications === 'object'
    ? { ...answer, notifications: redactNotifications(notifications as NotificationView) }
    : answer)
}

const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const
const workspaceArg = { type: 'string', alias: 'w', description: 'the workspace id (default: the panel\'s default workspace)' } as const
const WHY = 'the panel creates and removes a workspace\'s runtime'
const WHY_SETTINGS = 'the running panel owns workspace settings'
const WHY_LIFECYCLE = 'the panel supervises the workspace\'s servers'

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

const workspaceSettingsShowCommand = defineCommand({
  meta: { name: 'show' },
  args: { workspace: workspaceArg, json: jsonArg },
  async run({ args }) {
    printWorkspaceSettings(await requirePanelApi('GET', '/api/settings/workspace', { why: WHY_SETTINGS, query: { workspace: args.workspace } }))
  },
})

const workspaceSettingsSetCommand = defineCommand({
  meta: { name: 'set' },
  args: {
    field: { type: 'positional', required: false },
    set: { type: 'string' },
    unset: { type: 'string' },
    workspace: workspaceArg,
    json: jsonArg,
  },
  async run({ args, rawArgs }) {
    const patch = buildSettingsPatch({
      field: args.field,
      rawArgs,
      usage: `use \`${invocation()} workspace settings set <key=value>\` or \`--set <key=value>\` / \`--unset <key>\``,
    })
    printWorkspaceSettings(await requirePanelApi('PATCH', '/api/settings/workspace', { why: WHY_SETTINGS, query: { workspace: args.workspace }, body: patch }))
  },
})

const workspaceSettingsPatchCommand = defineCommand({
  meta: { name: 'patch' },
  args: {
    file: { type: 'string' },
    workspace: workspaceArg,
    json: jsonArg,
  },
  async run({ args, rawArgs }) {
    if (args.file === undefined || args.file.length === 0)
      fail(`use \`${invocation()} workspace settings patch --file <path|-> [-w <workspace>]\``)
    const patch = buildSettingsPatch({
      file: args.file,
      rawArgs,
      usage: `use \`${invocation()} workspace settings patch --file <path|-> [-w <workspace>]\``,
    })
    printWorkspaceSettings(await requirePanelApi('PATCH', '/api/settings/workspace', { why: WHY_SETTINGS, query: { workspace: args.workspace }, body: patch }))
  },
})

const SETTINGS_SUBCOMMANDS = {
  show: workspaceSettingsShowCommand,
  set: workspaceSettingsSetCommand,
  patch: workspaceSettingsPatchCommand,
}

const workspaceSettingsCommand = defineCommand({
  meta: { name: 'settings' },
  args: { command: { type: 'positional', required: false } },
  subCommands: SETTINGS_SUBCOMMANDS,
  run({ args }) {
    if (!Object.hasOwn(SETTINGS_SUBCOMMANDS, String(args.command ?? '')))
      fail(`use \`${invocation()} workspace settings ${Object.keys(SETTINGS_SUBCOMMANDS).join('|')}\``)
  },
})

interface ServerSummary { id: string, status: string }

const workspaceStartAllCommand = defineCommand({
  meta: { name: 'start-all' },
  args: { workspace: workspaceArg, json: jsonArg },
  async run({ args }) {
    const answer = await requirePanelApi('POST', '/api/servers/start-all', { why: WHY_LIFECYCLE, query: { workspace: args.workspace } })
    if (args.json === true)
      return printJson(answer)
    const servers = (answer.servers ?? []) as ServerSummary[]
    const running = servers.filter(server => server.status === 'running' || server.status === 'starting').length
    process.stdout.write(`${green('started')} workspace ${args.workspace ?? 'default'} (${running}/${servers.length} running)\n`)
  },
})

const workspaceStopAllCommand = defineCommand({
  meta: { name: 'stop-all' },
  args: {
    workspace: workspaceArg,
    withPersistent: { type: 'boolean', description: 'stop persistent entries too' },
    yes: { type: 'boolean', alias: 'y', description: 'stop without asking' },
    json: jsonArg,
  },
  async run({ args }) {
    const target = args.workspace ?? 'default'
    const persistentNote = args.withPersistent === true ? ', including persistent entries' : ''
    if (!await confirmed(`stop every server in workspace ${target}${persistentNote}`, args.yes === true))
      fail('nothing stopped')
    const answer = await requirePanelApi('POST', '/api/servers/stop-all', {
      why: WHY_LIFECYCLE,
      query: {
        workspace: args.workspace,
        ...(args.withPersistent === true ? { withPersistent: 'true' } : {}),
      },
    })
    if (args.json === true)
      return printJson(answer)
    const servers = (answer.servers ?? []) as ServerSummary[]
    const running = servers.filter(server => server.status === 'running' || server.status === 'starting').length
    process.stdout.write(`${green('stopped')} workspace ${target} (${running}/${servers.length} still running)\n`)
  },
})

const SUBCOMMANDS = {
  'ls': workspaceListCommand,
  'add': workspaceAddCommand,
  'rename': workspaceRenameCommand,
  'rm': workspaceRmCommand,
  'settings': workspaceSettingsCommand,
  'start-all': workspaceStartAllCommand,
  'stop-all': workspaceStopAllCommand,
}

export const workspaceCommand = defineCommand({
  meta: { name: 'workspace' },
  args: { command: { type: 'positional', required: false } },
  subCommands: SUBCOMMANDS,
  run({ args }) {
    if (!Object.hasOwn(SUBCOMMANDS, String(args.command ?? '')))
      fail(`use \`${invocation()} workspace ${Object.keys(SUBCOMMANDS).join('|')}\``)
  },
})
