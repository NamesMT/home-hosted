import process from 'node:process'
import { defineCommand, parseArgs } from 'citty'
import { dim, fail, green, invocation, paint } from '#src/cli/io'
import { errorMessage } from '#src/shared/error-message'

/**
 * `add <id> [--port N] [--cwd DIR] [--workspace W] [--persistent] [--autostart] [--secret-env NAME]… -- <command> [args…]`
 *
 * Through the running panel when it is up, otherwise into `servers.config.json` with the same
 * validation. The entry is not started.
 */

export const addArgs = {
  id: { type: 'positional', required: false, description: 'the new server id (a-z, 0-9, - and _)' },
  port: { type: 'string', description: 'the port it listens on' },
  cwd: { type: 'string', description: 'its working directory' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace to add it to (default: the default workspace)' },
  persistent: { type: 'boolean', description: 'keep it running when the panel stops' },
  autostart: { type: 'boolean', description: 'start it whenever the panel starts' },
  secretEnv: { type: 'string', description: 'declare a secret environment variable (repeatable, or comma-separated)' },
} as const

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/
const ID_RULE = 'lowercase letters, digits, - and _, starting with a letter or digit'

export interface AddInput {
  id?: string
  port?: string
  cwd?: string
  persistent?: boolean
  autostart?: boolean
  /** Every `--secret-env` value, each possibly a comma list. */
  secretEnv?: string[]
  command: string[]
}

/** The create body for these flags, or the sentence that refuses them; the caller checks the schema. */
export function buildServerEntry(input: AddInput): { entry: Record<string, unknown>, warnings: string[] } | { error: string } {
  const id = input.id?.trim() ?? ''
  if (id.length === 0)
    return { error: 'add needs a server id — `add <id> -- <command> [args…]`' }
  if (!ID_PATTERN.test(id))
    return { error: `invalid server id "${id}": use ${ID_RULE}` }
  const [command, ...args] = input.command
  if (command === undefined || command.trim().length === 0)
    return { error: `add needs the command after \`--\` — \`add ${id} -- node server.js\`` }

  const warnings: string[] = []
  // A quoted `"node server.js"` reaches us as one word, which is looked up as one program name.
  if (/\s/.test(command.trim())) {
    const [program, ...rest] = command.trim().split(/\s+/)
    warnings.push(`the command "${command}" contains a space, so it is run as one program of that name, not as a shell line — to run ${program} with arguments, leave them unquoted: \`add ${id} -- ${[program, ...rest, ...args].join(' ')}\``)
  }

  const secretEnv = [...new Set((input.secretEnv ?? []).flatMap(value => value.split(',')).map(name => name.trim()).filter(name => name.length > 0))]
  const badName = secretEnv.find(name => !/^[A-Z_]\w*$/i.test(name))
  if (badName !== undefined)
    return { error: `invalid --secret-env name "${badName}": a letter or underscore, then letters, digits or underscores` }

  let port: number | undefined
  if (input.port !== undefined) {
    const raw = input.port.trim()
    port = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN
    if (!Number.isInteger(port) || port <= 0 || port > 65535)
      return { error: `invalid port: ${input.port}` }
  }
  if (input.cwd !== undefined && input.cwd.trim().length === 0)
    return { error: '--cwd needs a directory' }

  return {
    entry: {
      id,
      command,
      args,
      ...(port === undefined ? {} : { port }),
      ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
      ...(input.persistent === true ? { persistent: true } : {}),
      ...(input.autostart === true ? { autostart: true } : {}),
      ...(secretEnv.length === 0 ? {} : { secretEnv }),
    },
    warnings,
  }
}

/** Every value given to `--secret-env`, in either spelling, from the words before `--`. */
export function secretEnvFlags(declaration: readonly string[]): string[] {
  const values: string[] = []
  for (let index = 0; index < declaration.length; index++) {
    const word = declaration[index]!
    if (word === '--secret-env' || word === '--secretEnv') {
      const value = declaration[index + 1]
      if (value !== undefined)
        values.push(value)
      index += 1
    }
    else if (word.startsWith('--secret-env=') || word.startsWith('--secretEnv=')) {
      values.push(word.slice(word.indexOf('=') + 1))
    }
  }
  return values
}

export function commandAfterDashes(rawArgs: readonly string[]): string[] {
  const index = rawArgs.indexOf('--')
  return index === -1 ? [] : rawArgs.slice(index + 1)
}

/**
 * The words before the first `--`. citty's positional filler reads the whole argv, so without this
 * `add -- node server.js` would bind `id = "node"`.
 */
export function declarationAfterDashes(rawArgs: readonly string[]): string[] {
  const index = rawArgs.indexOf('--')
  return index === -1 ? [...rawArgs] : rawArgs.slice(0, index)
}

export async function runAdd(input: AddInput, workspace?: string): Promise<void> {
  const built = buildServerEntry(input)
  if ('error' in built)
    fail(built.error)
  const { entry, warnings } = built
  const id = String(entry.id)
  for (const warning of warnings)
    process.stderr.write(`${paint('33', 'note')} ${warning}\n`)

  const { serverCreateSchema } = await import('#src/shared/contracts')
  const { type } = await import('arktype')
  const checked = serverCreateSchema(entry)
  if (checked instanceof type.errors)
    fail(`invalid server: ${checked.summary}`)

  const { readRuntime, requestControl, runtimeIsAlive } = await import('#src/helpers/daemon')
  const runtime = readRuntime()
  const live = runtime !== null && await runtimeIsAlive(runtime)
  const where = workspace === undefined || workspace.length === 0 ? '' : `?workspace=${encodeURIComponent(workspace)}`
  let workspaceId = workspace

  if (live) {
    const answer = await requestControl(runtime, `/_hh/servers${where}`, 15_000, 'POST', entry)
    if (answer === null)
      fail(`the control panel is not answering on ${runtime.probeUrl}`)
    if (answer.status === 404 && (answer.body as { code?: string } | null)?.code !== 'UNKNOWN_WORKSPACE')
      fail(`the panel on ${runtime.url} is home-hosted ${runtime.version}, which cannot add a server from the CLI — restart it on this release, or use the panel`)
    if (answer.status !== 201)
      fail((answer.body as { message?: string } | null)?.message ?? `the panel answered ${answer.status}`)
  }
  else {
    workspaceId = await addOffline(entry, workspace)
  }

  const label = workspaceId === undefined || workspaceId.length === 0 || workspaceId === 'default' ? id : `${workspaceId}/${id}`
  const flag = workspace === undefined || workspace.length === 0 ? '' : ` -w ${workspace}`
  process.stdout.write(`${green('added')} ${label}\n`)
  const secretEnv = (entry.secretEnv as string[] | undefined) ?? []
  if (secretEnv.length > 0)
    process.stdout.write(`${dim(`set ${secretEnv.length === 1 ? 'its secret' : 'each secret'}: ${secretEnv.map(name => `\`${invocation()} secret set ${id} ${name}${flag}\``).join(', ')}`)}\n`)
  if (live)
    process.stdout.write(`${dim(`not started${entry.autostart === true ? ' (autostart applies when the panel starts)' : ''} — \`${invocation()} start ${id}${flag}\``)}\n`)
  else
    process.stdout.write(`${dim(`the panel is not running — \`${invocation()} up\`${entry.autostart === true ? ` starts it with ${id}` : `, then \`${invocation()} start ${id}${flag}\``}`)}\n`)
}

async function addOffline(entry: Record<string, unknown>, workspace?: string): Promise<string> {
  const { readDefaultWorkspaceId, WorkspaceRegistry } = await import('#src/config/workspaces')
  const { WorkspaceStore } = await import('#src/config/store')
  const { addServerEntry } = await import('#src/helpers/server-create')
  const { workspaceServersPath, workspaceSettingsPath, workspacesPath } = await import('#src/helpers/paths')
  const fs = await import('node:fs')

  const id = workspace === undefined || workspace.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspace
  if (fs.existsSync(workspacesPath)) {
    const registry = new WorkspaceRegistry(workspacesPath)
    registry.load({ write: false })
    if (registry.configError !== null)
      fail(`cannot read ${workspacesPath}: ${registry.configError}`)
    if (!registry.all().some(known => known.id === id))
      fail(`unknown workspace "${id}" — add it in the panel first (known: ${registry.all().map(known => known.id).join(', ')})`)
  }
  else if (id !== 'default') {
    fail(`unknown workspace "${id}" — this home has only the default workspace`)
  }

  const store = new WorkspaceStore(id, workspaceSettingsPath(id), workspaceServersPath(id))
  store.load()
  if (store.pendingMigrations.length > 0)
    fail(`${store.path} needs ${store.pendingMigrations.length} migration(s) first — \`${invocation()} migrate\``)
  if (store.configError !== null)
    fail(`refusing to write ${store.path}: ${store.configError}`)
  try {
    addServerEntry(store, entry)
  }
  catch (error) {
    fail(errorMessage(error))
  }
  return id
}

export const addCommand = defineCommand({
  meta: { name: 'add' },
  args: addArgs,
  run: async ({ args, rawArgs }) => {
    const workspace = typeof args.workspace === 'string' ? args.workspace.trim() : undefined
    // The id comes from the pre-`--` words, re-parsed with the same flag definitions so a flag's value is
    // not taken as the positional.
    const declared = parseArgs(declarationAfterDashes(rawArgs), addArgs)
    await runAdd({
      id: typeof declared.id === 'string' ? declared.id : undefined,
      port: args.port,
      cwd: args.cwd,
      persistent: args.persistent,
      autostart: args.autostart,
      secretEnv: secretEnvFlags(declarationAfterDashes(rawArgs)),
      command: commandAfterDashes(rawArgs),
    }, workspace)
  },
})
