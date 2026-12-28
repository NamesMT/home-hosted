/**
 * `show`, `edit` and `rm` — one server's whole declaration, from the CLI.
 *
 * With a panel running each calls the API route that does the same (through `/_hh/api`), so its
 * validation and refusals are the route's; with none, `show` and `edit` read and write the workspace's
 * config with the same schema, as `add` does. `edit` takes every field the API's patch takes.
 */
import type { PatchFlags } from '#src/cli/patch-args'
import type { HistoryEvent, ServerHistory } from '#src/shared/contracts'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, confirmed, dim, fail, green, invocation, paint, printJson } from '#src/cli/io'
import { answered, answeredAbout, panelApi } from '#src/cli/panel-api'
import { isUnhealthy, oneLine, reasonOf, serverNeedsAttention } from '#src/cli/panel-state'
import { buildPatch, flattenFields, hasPatchFlags, repeatedFlag, validatePatch } from '#src/cli/patch-args'
import { declaredElsewhere, plainId, readRef } from '#src/cli/server-ref'
import { shellQuote } from '#src/helpers/shell'
import { envSecretWarning, secretLookingEnv } from '#src/shared/env-secrets'
import { errorMessage } from '#src/shared/error-message'
import { originLabel } from '#src/shared/origin-label'
import { formatAgo, formatDateTimeIso, formatDuration, formatRatio } from '#src/shared/ui-format'

const idArg = { type: 'positional', required: false, description: 'the server id' } as const
const workspaceArg = { type: 'string', alias: 'w', description: 'the workspace that owns it (default: the default workspace)' } as const
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const

export const patchArgs = {
  set: { type: 'string', description: 'key=value, a dotted key into the entry (port=8080, env.NODE_ENV=production, health.http.path=/healthz); repeatable' },
  unset: { type: 'string', description: 'a dotted key to clear (env.DEBUG, health.http.path); repeatable' },
  patch: { type: 'string', description: 'a JSON file of fields to change, or - for stdin' },
} as const

/** Servers only: a job has no deploy. */
export const deployStepArg = {
  'deploy-step': { type: 'string', description: 'one deploy step as a command line, e.g. "pnpm install"; repeat it in order for the whole list' },
} as const

/** `--set`/`--unset`/`--patch`, and a server's `--deploy-step`, from raw argv: citty keeps only the last of a repeated flag. */
export function patchFlagsFrom(rawArgs: readonly string[], patch: unknown): PatchFlags {
  return {
    set: repeatedFlag(rawArgs, 'set'),
    unset: repeatedFlag(rawArgs, 'unset'),
    ...(typeof patch === 'string' && patch.length > 0 ? { patch } : {}),
    deploySteps: repeatedFlag(rawArgs, 'deploy-step'),
  }
}

function requireId(id: unknown, usage: string): string {
  const value = typeof id === 'string' ? id.trim() : ''
  if (value.length === 0)
    fail(`which server? \`${invocation()} ${usage}\``)
  return value
}

const label = (id: string, workspace?: string): string => workspace === undefined || workspace.length === 0 ? id : `${workspace}/${id}`

/**
 * The stderr note for secrets typed into plain `env`, or `''`. With `declared` (the entry's `secretEnv`
 * after the write) it ends with the commands that move them; no value is ever printed.
 */
export function envSecretNote(id: string, env: Record<string, unknown>, declared: readonly string[] | null, flag: string): string {
  const names = secretLookingEnv(env)
  if (names.length === 0)
    return ''
  const lines = [`${paint('33', 'note')} ${envSecretWarning(names)}`]
  if (declared !== null) {
    const secretEnv = JSON.stringify([...new Set([...declared, ...names])])
    lines.push(
      `  ${invocation()} edit ${id}${flag} ${names.map(name => `--unset env.${name}`).join(' ')} --set ${shellQuote(`secretEnv=${secretEnv}`)}`,
      ...names.map(name => `  ${invocation()} secret set ${id} ${name}${flag}`),
    )
  }
  return `${lines.join('\n')}\n`
}

/** A `start` never shows its detail: an older panel recorded it with secrets filled in. */
function withoutStartDetail(event: HistoryEvent): HistoryEvent {
  return event.type === 'start' ? { ...event, detail: '' } : event
}

/**
 * The last `count` events of one server, oldest first, from the workspace's `history.json`, plus what
 * the panel has not written yet (it saves a moment later).
 */
async function recentEvents(id: string, workspaceId: string, count: number, live: readonly HistoryEvent[]): Promise<HistoryEvent[]> {
  const fs = await import('node:fs')
  const { workspaceHistoryPath } = await import('#src/helpers/paths')
  const { readableHistory } = await import('#src/services/history')
  const file = workspaceHistoryPath(workspaceId)
  let stored: HistoryEvent[] = []
  if (fs.existsSync(file)) {
    try {
      stored = readableHistory(JSON.parse(fs.readFileSync(file, 'utf8'))).events.filter(event => event.serverId === id)
    }
    catch (error) {
      fail(`cannot read ${file}: ${errorMessage(error)}`)
    }
  }
  const newest = stored.at(-1)?.ts ?? 0
  const seen = new Set(stored.map(event => `${event.ts} ${event.type}`))
  const unsaved = live.filter(event => event.ts >= newest && !seen.has(`${event.ts} ${event.type}`))
  return [...stored, ...unsaved].slice(-count).map(withoutStartDetail)
}

export function eventLine(event: HistoryEvent): string {
  // An event from before the account and label were kept has only its actor.
  const by = originLabel(event) || (event.actor ?? '')
  const notes = [
    event.outcome ?? '',
    event.type === 'start' ? '' : oneLine(event.detail),
    event.runtimeMs === undefined ? '' : `after ${formatDuration(event.runtimeMs)}`,
    by === '' ? '' : `by ${by}`,
  ].filter(note => note.length > 0)
  return `${formatDateTimeIso(event.ts)}  ${event.type.padEnd(14)}  ${notes.join(' · ')}`.trimEnd()
}

/** `--events`: a whole decimal count, 1 or more. */
function readEventCount(raw: string): number {
  const count = /^\d+$/.test(raw) ? Number(raw) : 0
  if (count < 1)
    fail(`--events takes a whole number, 1 or more, not "${raw}"`)
  return count
}

/** The live half of the text form: how it is doing, before what it is. */
function liveLines(state: Record<string, unknown>, now: number, flag: string): string[] {
  const view = state as unknown as ViewFields
  const history = view.history
  const lines: string[] = []
  const reason = reasonOf(view)
  if (reason !== null)
    lines.push(serverNeedsAttention(view) ? paint('31', `last error: ${reason}`) : dim(`last error: ${reason}`))
  // With no port there is nothing to probe, so an `unknown` health stays that way and says nothing.
  const running = (view.status === 'running' || view.status === 'starting') && typeof view.startedAt === 'number'
  const facts = [
    view.status === 'running' && view.health !== undefined && view.health !== 'disabled' && !(view.health === 'unknown' && typeof view.config?.port !== 'number') ? `health ${view.health}${isUnhealthy(view) && typeof view.unhealthySince === 'number' ? ` since ${formatDateTimeIso(view.unhealthySince)}` : ''}` : '',
    running ? `up ${formatDuration(now - view.startedAt!)}` : '',
    typeof history?.uptimeRatio === 'number' ? `${formatRatio(history.uptimeRatio)} up in ${formatDuration(history.windowMs)}` : '',
    typeof history?.lastCrashAt === 'number' ? `last crash ${formatAgo(history.lastCrashAt, now)}` : '',
  ].filter(fact => fact.length > 0)
  if (facts.length > 0)
    lines.push(facts.join(' · '))
  if (view.restartRequired === true)
    lines.push(paint('33', `restart required: it runs with older settings — \`${invocation()} restart ${view.id}${flag}\``))
  return lines
}

/** The fields of the live view the text form reads; all but the id optional, for an older panel. */
interface ViewFields {
  id: string
  workspaceId?: string
  status?: string
  health?: string
  stoppedByPanel?: boolean
  startedAt?: number | null
  unhealthySince?: number | null
  lastError?: string | null
  restartRequired?: boolean
  config?: { port?: number | null }
  history?: ServerHistory
}

/** Shown without `--events`, from the live view alone. */
const EVENTS_SHOWN = 5

export async function runShow(id: string, options: { workspace?: string, json?: boolean, events?: string }): Promise<void> {
  const count = options.events === undefined ? null : readEventCount(options.events)
  const answer = await panelApi('GET', `/api/servers/${encodeURIComponent(id)}`, { query: { workspace: options.workspace } })
  let config: Record<string, unknown>
  let state: Record<string, unknown> | null = null
  let workspaceId = options.workspace
  if (answer !== null) {
    const view = (await answeredAbout(answer, { kind: 'server', id, command: 'show' })).server as Record<string, unknown>
    config = view.config as Record<string, unknown>
    state = view
    const history = view.history as ServerHistory | undefined
    if (Array.isArray(history?.events))
      state = { ...view, history: { ...history, events: history.events.map(withoutStartDetail) } }
  }
  else {
    const { openOfflineStore } = await import('#src/cli/offline-store')
    const { id: resolved, store } = await openOfflineStore(options.workspace, { write: false })
    workspaceId = resolved
    const found = store.getServer(id)
    if (found === undefined)
      fail(`unknown server "${id}" in ${store.path}${await declaredElsewhere({ kind: 'server', id, command: 'show' })}`)
    config = found as unknown as Record<string, unknown>
  }
  const live = (state as ViewFields | null)?.history?.events ?? []
  let events: HistoryEvent[] = live.slice(-EVENTS_SHOWN)
  if (count !== null) {
    // The live view names the workspace; one from before it did is asked for the default.
    const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
    const { workspacesPath } = await import('#src/helpers/paths')
    const owner = (state as ViewFields | null)?.workspaceId ?? (workspaceId === undefined || workspaceId.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspaceId)
    events = await recentEvents(id, owner, count, live)
  }
  if (options.json === true) {
    printJson({ ...(state === null ? { server: { id, config }, running: false } : { server: state }), ...(count === null ? {} : { events }) })
    return
  }
  const status = state === null ? dim('panel not running') : `${String(state.status)}${state.pid == null ? '' : ` · pid ${String(state.pid)}`}${state.url == null ? '' : ` · ${String(state.url)}`}`
  process.stdout.write(`${bold(label(id, options.workspace))}  ${status}\n`)
  const flag = options.workspace === undefined || options.workspace.length === 0 ? '' : ` -w ${options.workspace}`
  for (const line of state === null ? [] : liveLines(state, Date.now(), flag))
    process.stdout.write(`${line}\n`)
  const rows = flattenFields(config)
  const width = Math.max(...rows.map(([key]) => key.length))
  for (const [key, text] of rows)
    process.stdout.write(`  ${dim(key.padEnd(width))}  ${text}\n`)
  if (events.length > 0)
    process.stdout.write(`${bold('events')}${count === null ? dim(` (--events <n> for more)`) : ''}\n${events.map(event => `  ${eventLine(event)}\n`).join('')}`)
  else if (count !== null)
    process.stdout.write(`${dim('no events recorded')}\n`)
}

/** The entry as it stands: live from the panel, or from the config while it is down. */
async function currentEntry(id: string, command: string, workspace?: string): Promise<Record<string, unknown>> {
  const live = await panelApi('GET', `/api/servers/${encodeURIComponent(id)}`, { query: { workspace } })
  if (live !== null)
    return ((await answeredAbout(live, { kind: 'server', id, command })).server as { config: Record<string, unknown> }).config
  const { openOfflineStore } = await import('#src/cli/offline-store')
  const { store } = await openOfflineStore(workspace, { write: false })
  const found = store.getServer(id)
  if (found === undefined)
    fail(`unknown server "${id}" in ${store.path}${await declaredElsewhere({ kind: 'server', id, command })}`)
  return found as unknown as Record<string, unknown>
}

/** What the change means for the process: the panel's own `restartRequired` decides, not a guess from the keys. */
async function afterEdit(id: string, workspace: string | undefined, flag: string): Promise<string> {
  const read = await panelApi('GET', `/api/servers/${encodeURIComponent(id)}`, { query: { workspace } })
  const view = read !== null && read.status < 300 ? read.body.server as { status?: string, restartRequired?: boolean } | undefined : undefined
  if (view?.restartRequired === true)
    return `the running process keeps its old settings until \`${invocation()} restart ${id}${flag}\``
  if (view?.status === 'running' || view?.status === 'starting')
    return 'nothing the running process reads changed, so it needs no restart'
  if (view !== undefined)
    return `it is not running; \`${invocation()} start ${id}${flag}\` starts it with the change`
  return `a running process keeps its old settings until \`${invocation()} restart ${id}${flag}\``
}

export async function runEdit(id: string, flags: PatchFlags, options: { workspace?: string, json?: boolean, dryRun?: boolean }): Promise<void> {
  if (!hasPatchFlags(flags))
    fail(`nothing to change: pass --set key=value, --unset key, --deploy-step or --patch <file> — \`${invocation()} edit ${id} --set port=8081\``)
  const current = await currentEntry(id, 'edit', options.workspace)
  const { SERVER_MERGE_KEYS } = await import('#src/config/patch')
  const built = buildPatch(flags, { current, mergeKeys: SERVER_MERGE_KEYS })
  if ('error' in built)
    fail(built.error)
  if ('id' in built.patch)
    fail('an id is the key, not a field: a server cannot be renamed by edit')
  const { serverPatchSchema } = await import('#src/shared/contracts')
  const checked = await validatePatch(serverPatchSchema, built)
  if ('error' in checked)
    fail(`invalid change: ${checked.error}`)
  const patch = checked.value as Record<string, unknown>
  const flag = options.workspace === undefined || options.workspace.length === 0 ? '' : ` -w ${options.workspace}`
  // `env` is sent whole, so only what this edit changed is worth a word.
  const before = (current.env ?? {}) as Record<string, unknown>
  const changedEnv = Object.fromEntries(Object.entries((patch.env ?? {}) as Record<string, unknown>).filter(([name, value]) => before[name] !== value))
  if (options.dryRun === true) {
    process.stderr.write(envSecretNote(id, changedEnv, null, flag))
    printJson({ id, workspace: options.workspace ?? null, patch })
    return
  }

  const live = await panelApi('PATCH', `/api/servers/${encodeURIComponent(id)}`, { query: { workspace: options.workspace }, body: patch })
  let server: Record<string, unknown>
  if (live !== null) {
    server = answered(live).server as Record<string, unknown>
  }
  else {
    const { openOfflineStore } = await import('#src/cli/offline-store')
    const { store } = await openOfflineStore(options.workspace)
    try {
      server = store.updateServer(id, patch as never) as unknown as Record<string, unknown>
    }
    catch (error) {
      fail(errorMessage(error))
    }
    await (await import('#src/cli/audit')).auditCli('edit', { workspace: options.workspace, id, fields: Object.keys(patch) })
  }
  process.stderr.write(envSecretNote(id, changedEnv, (server.secretEnv as string[] | undefined) ?? [], flag))
  if (options.json === true) {
    printJson({ server })
    return
  }
  process.stdout.write(`${green('updated')} ${label(id, options.workspace)}: ${Object.keys(patch).join(', ')}\n`)
  process.stdout.write(`${dim(live === null
    ? 'written to the config; the panel applies it when it starts'
    : await afterEdit(id, options.workspace, flag))}\n`)
}

export async function runRm(id: string, options: { workspace?: string, yes?: boolean, json?: boolean }): Promise<void> {
  if (!await confirmed(`remove server ${label(id, options.workspace)}, stopping it first and deleting its logs`, options.yes === true))
    fail('nothing removed')
  const live = await panelApi('DELETE', `/api/servers/${encodeURIComponent(id)}`, { query: { workspace: options.workspace } })
  if (live !== null) {
    await answeredAbout(live, { kind: 'server', id, command: 'rm' })
  }
  else {
    const { openOfflineStore } = await import('#src/cli/offline-store')
    const { store } = await openOfflineStore(options.workspace)
    const entry = store.getServer(id)
    if (entry === undefined)
      fail(`unknown server "${id}" in ${store.path}${await declaredElsewhere({ kind: 'server', id, command: 'rm' })}`)
    // A persistent entry runs under its own supervisor while the panel is down: removing its
    // declaration would orphan a running process nothing then owns.
    if (entry.persistent === true)
      fail(`"${id}" is persistent and may still be running without the panel — \`${invocation()} up\`, then remove it`)
    store.removeServer(id)
    await (await import('#src/cli/audit')).auditCli('rm', { workspace: options.workspace, id })
  }
  if (options.json === true) {
    printJson({ ok: true, id })
    return
  }
  process.stdout.write(`${green('removed')} ${label(id, options.workspace)}\n`)
  process.stdout.write(`${dim(live === null ? 'its log files stay on disk' : 'its logs, history and secret values are gone; its data directories stay')}\n`)
}

export const showCommand = defineCommand({
  meta: { name: 'show' },
  args: { id: idArg, workspace: workspaceArg, events: { type: 'string', description: 'its last <n> events: starts, exits, crashes, health changes, deploys' }, json: jsonArg },
  run: async ({ args }) => {
    const { id, workspace } = readRef(requireId(args.id, 'show <id>'), args.workspace?.trim())
    await runShow(id, { workspace, json: args.json === true, events: args.events?.trim() })
  },
})

export const editCommand = defineCommand({
  meta: { name: 'edit' },
  args: { 'id': idArg, 'workspace': workspaceArg, ...patchArgs, ...deployStepArg, 'dry-run': { type: 'boolean', description: 'print the validated change, write nothing' }, 'json': jsonArg },
  run: async ({ args, rawArgs }) => {
    await runEdit(plainId(requireId(args.id, 'edit <id> --set key=value'), 'edit', ' --set key=value'), patchFlagsFrom(rawArgs, args.patch), {
      workspace: args.workspace?.trim(),
      json: args.json === true,
      dryRun: args['dry-run'] === true,
    })
  },
})

export const rmCommand = defineCommand({
  meta: { name: 'rm' },
  args: { id: idArg, workspace: workspaceArg, yes: { type: 'boolean', alias: 'y', description: 'remove without asking' }, json: jsonArg },
  run: async ({ args }) => {
    await runRm(plainId(requireId(args.id, 'rm <id>'), 'rm'), { workspace: args.workspace?.trim(), yes: args.yes === true, json: args.json === true })
  },
})
