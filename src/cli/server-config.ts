/**
 * `show`, `edit` and `rm` — one server's whole declaration, from the CLI.
 *
 * With a panel running each calls the API route that does the same (through `/_hh/api`), so its
 * validation and refusals are the route's; with none, `show` and `edit` read and write the workspace's
 * config with the same schema, as `add` does. `edit` takes every field the API's patch takes.
 */
import type { PatchFlags } from '#src/cli/patch-args'
import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, confirmed, dim, fail, green, invocation, paint, printJson } from '#src/cli/io'
import { answered, answeredAbout, panelApi } from '#src/cli/panel-api'
import { buildPatch, flattenFields, hasPatchFlags, repeatedFlag, validatePatch } from '#src/cli/patch-args'
import { declaredElsewhere, plainId, readRef } from '#src/cli/server-ref'
import { shellQuote } from '#src/helpers/shell'
import { envSecretWarning, secretLookingEnv } from '#src/shared/env-secrets'

const idArg = { type: 'positional', required: false, description: 'the server id' } as const
const workspaceArg = { type: 'string', alias: 'w', description: 'the workspace that owns it (default: the default workspace)' } as const
const jsonArg = { type: 'boolean', description: 'print one document on stdout' } as const

export const patchArgs = {
  set: { type: 'string', description: 'key=value, a dotted key into the entry (port=8080, env.NODE_ENV=production, health.http.path=/healthz); repeatable' },
  unset: { type: 'string', description: 'a dotted key to clear (env.DEBUG, health.http.path); repeatable' },
  patch: { type: 'string', description: 'a JSON file of fields to change, or - for stdin' },
} as const

/** `--set`/`--unset`/`--patch` from raw argv: citty keeps only the last of a repeated flag. */
export function patchFlagsFrom(rawArgs: readonly string[], patch: unknown): PatchFlags {
  return {
    set: repeatedFlag(rawArgs, 'set'),
    unset: repeatedFlag(rawArgs, 'unset'),
    ...(typeof patch === 'string' && patch.length > 0 ? { patch } : {}),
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

export async function runShow(id: string, options: { workspace?: string, json?: boolean }): Promise<void> {
  const live = await panelApi('GET', `/api/servers/${encodeURIComponent(id)}`, { query: { workspace: options.workspace } })
  let config: Record<string, unknown>
  let state: Record<string, unknown> | null = null
  if (live !== null) {
    const view = (await answeredAbout(live, { kind: 'server', id, command: 'show' })).server as Record<string, unknown>
    config = view.config as Record<string, unknown>
    state = view
  }
  else {
    const { openOfflineStore } = await import('#src/cli/offline-store')
    const { store } = await openOfflineStore(options.workspace, { write: false })
    const found = store.getServer(id)
    if (found === undefined)
      fail(`unknown server "${id}" in ${store.path}${await declaredElsewhere({ kind: 'server', id, command: 'show' })}`)
    config = found as unknown as Record<string, unknown>
  }
  if (options.json === true) {
    printJson(state === null ? { server: { id, config }, running: false } : { server: state })
    return
  }
  const status = state === null ? dim('panel not running') : `${String(state.status)}${state.pid == null ? '' : ` · pid ${String(state.pid)}`}${state.url == null ? '' : ` · ${String(state.url)}`}`
  process.stdout.write(`${bold(label(id, options.workspace))}  ${status}\n`)
  if (state !== null && typeof state.lastError === 'string' && state.lastError.length > 0)
    process.stdout.write(`${dim(`last error: ${state.lastError}`)}\n`)
  const rows = flattenFields(config)
  const width = Math.max(...rows.map(([key]) => key.length))
  for (const [key, text] of rows)
    process.stdout.write(`  ${dim(key.padEnd(width))}  ${text}\n`)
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
    fail(`nothing to change: pass --set key=value, --unset key or --patch <file> — \`${invocation()} edit ${id} --set port=8081\``)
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
      fail(error instanceof Error ? error.message : String(error))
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
  if (!await confirmed(`remove server ${label(id, options.workspace)}, stopping it first`, options.yes === true))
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
  process.stdout.write(`${dim('its log files stay on disk')}\n`)
}

export const showCommand = defineCommand({
  meta: { name: 'show' },
  args: { id: idArg, workspace: workspaceArg, json: jsonArg },
  run: async ({ args }) => {
    const { id, workspace } = readRef(requireId(args.id, 'show <id>'), args.workspace?.trim())
    await runShow(id, { workspace, json: args.json === true })
  },
})

export const editCommand = defineCommand({
  meta: { name: 'edit' },
  args: { 'id': idArg, 'workspace': workspaceArg, ...patchArgs, 'dry-run': { type: 'boolean', description: 'print the validated change, write nothing' }, 'json': jsonArg },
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
