import process from 'node:process'
import { defineCommand, parseArgs } from 'citty'
import { dim, fail, green, invocation, paint } from '#src/cli/io'
import { deployStepArg, envSecretNote, patchArgs, patchFlagsFrom } from '#src/cli/server-config'
import { plainId } from '#src/cli/server-ref'
import { commaList, decimalPort } from '#src/cli/values'
import { errorMessage } from '#src/shared/error-message'

/**
 * `add <id> [--port N] [--cwd DIR] [--workspace W] [--persistent] [--autostart] [--secret-env NAME]… -- <command> [args…]`
 *
 * Through the running panel when it is up, otherwise into `servers.config.json` with the same
 * validation. The entry is not started.
 */

export const addArgs = {
  id: { type: 'positional', required: false, description: 'the new server id (a-z, 0-9, - and _, starting with a letter or digit)' },
  template: { type: 'string', description: 'http, tcp or worker' },
  port: { type: 'string', description: 'the port it listens on' },
  cwd: { type: 'string', description: 'its working directory' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace to add it to (default: the default workspace)' },
  persistent: { type: 'boolean', description: 'keep it running when the panel stops' },
  autostart: { type: 'boolean', description: 'start it whenever the panel starts' },
  secretEnv: { type: 'string', description: 'declare a secret environment variable (repeatable, or comma-separated)' },
  ...patchArgs,
  ...deployStepArg,
} as const

const ID_PATTERN = /^[a-z0-9][a-z0-9_-]*$/
const ID_RULE = 'lowercase letters, digits, - and _, starting with a letter or digit'

export interface AddInput {
  id?: string
  template?: string
  port?: string
  cwd?: string
  persistent?: boolean
  autostart?: boolean
  /** Every `--secret-env` value, each possibly a comma list. */
  secretEnv?: string[]
  command: string[]
  /** `--set`/`--unset`/`--patch`/`--deploy-step`: any other field, applied over the flags above. */
  fields?: import('#src/cli/patch-args').PatchFlags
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

  const secretEnv = [...new Set((input.secretEnv ?? []).flatMap(commaList))]
  const badName = secretEnv.find(name => !/^[A-Z_]\w*$/i.test(name))
  if (badName !== undefined)
    return { error: `invalid --secret-env name "${badName}": a letter or underscore, then letters, digits or underscores` }

  let port: number | undefined
  if (input.port !== undefined) {
    port = decimalPort(input.port) ?? undefined
    if (port === undefined)
      return { error: `invalid port: ${input.port}` }
  }
  const template = input.template
  if (template !== undefined && !['http', 'tcp', 'worker'].includes(template))
    return { error: '--template must be http, tcp or worker' }
  if (input.cwd !== undefined && input.cwd.trim().length === 0)
    return { error: '--cwd needs a directory' }

  return {
    entry: {
      id,
      command,
      args,
      ...(template === undefined ? {} : { health: { enabled: template !== 'worker', mode: template === 'http' ? 'http' : 'port' } }),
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
  const { buildPatch, validatePatch } = await import('#src/cli/patch-args')
  const merged = buildPatch(input.fields ?? { set: [], unset: [] }, { base: entry })
  if ('error' in merged)
    fail(merged.error)
  if (merged.patch.id !== entry.id)
    fail('the id is the positional argument; --set cannot change it')
  if (input.template !== undefined) {
    const { port, health } = merged.patch
    if (input.template === 'worker' && port != null)
      fail('a worker has no listening port')
    if (input.template !== 'worker' && port == null)
      fail('http and tcp templates require a port')
    if (health && typeof health === 'object' && !Array.isArray(health))
      merged.patch.health = { ...entry.health as object, ...health }
  }
  const checked = await validatePatch(serverCreateSchema, merged)
  if ('error' in checked)
    fail(`invalid server: ${checked.error}`)
  Object.assign(entry, checked.value)

  const { live, workspaceId } = await createEntry(entry, workspace)
  const label = workspaceId === undefined || workspaceId.length === 0 || workspaceId === 'default' ? id : `${workspaceId}/${id}`
  const flag = workspace === undefined || workspace.length === 0 ? '' : ` -w ${workspace}`
  process.stdout.write(`${green('added')} ${label}\n`)
  const secretEnv = (entry.secretEnv as string[] | undefined) ?? []
  process.stderr.write(envSecretNote(id, (entry.env ?? {}) as Record<string, unknown>, secretEnv, flag))
  if (secretEnv.length > 0)
    process.stdout.write(`${dim(`set ${secretEnv.length === 1 ? 'its secret' : 'each secret'}: ${secretEnv.map(name => `\`${invocation()} secret set ${id} ${name}${flag}\``).join(', ')}`)}\n`)
  if (live)
    process.stdout.write(`${dim(`not started${entry.autostart === true ? ' (autostart applies when the panel starts)' : ''} — \`${invocation()} start ${id}${flag}\``)}\n`)
  else
    process.stdout.write(`${dim(`the panel is not running — \`${invocation()} up\`${entry.autostart === true ? ` starts it with ${id}` : `, then \`${invocation()} start ${id}${flag}\``}`)}\n`)
}

export async function createEntry(entry: Record<string, unknown>, workspace?: string) {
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

  return { live, workspaceId }
}

async function addOffline(entry: Record<string, unknown>, workspace?: string): Promise<string> {
  const { addServerEntry } = await import('#src/helpers/server-create')
  const { openOfflineStore } = await import('#src/cli/offline-store')
  const { id, store } = await openOfflineStore(workspace)
  try {
    addServerEntry(store, entry)
  }
  catch (error) {
    fail(errorMessage(error))
  }
  await (await import('#src/cli/audit')).auditCli('add', { workspace: id, id: String(entry.id) })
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
    plainId(String(declared.id ?? '').trim(), 'add')
    await runAdd({
      id: typeof declared.id === 'string' ? declared.id : undefined,
      template: declared.template,
      port: args.port,
      cwd: args.cwd,
      persistent: args.persistent,
      autostart: args.autostart,
      secretEnv: secretEnvFlags(declarationAfterDashes(rawArgs)),
      command: commandAfterDashes(rawArgs),
      fields: patchFlagsFrom(declarationAfterDashes(rawArgs), args.patch),
    }, workspace)
  },
})
