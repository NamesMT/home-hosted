import process from 'node:process'
import { defineCommand } from 'citty'
import { bold, dim, fail, green, invocation, printJson, promptHidden } from '#src/cli/io'
import { declaredElsewhere, plainId } from '#src/cli/server-ref'
import { errorMessage } from '#src/shared/error-message'

/**
 * `secret set|unset|ls <id> [NAME]` — a server's or job's secret environment, through the running
 * panel when it is up, else the workspace's `.secrets.json` (both via `SecretsStore`).
 *
 * Nothing here prints a value, on any path, including an error.
 */

export const secretSetArgs = {
  id: { type: 'positional', required: true, description: 'the server or job id' },
  name: { type: 'positional', required: true, description: 'the variable name (A-Z, 0-9 and _)' },
  stdin: { type: 'boolean', description: 'read the value from stdin instead of prompting' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it (default: the default workspace)' },
} as const

export const secretUnsetArgs = {
  id: { type: 'positional', required: true, description: 'the server or job id' },
  name: { type: 'positional', required: true, description: 'the variable name' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
} as const

export const secretLsArgs = {
  id: { type: 'positional', required: true, description: 'the server or job id' },
  workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
  json: { type: 'boolean', description: 'print one document on stdout' },
} as const

interface SecretContext {
  workspace: string
  store: import('#src/config/store').WorkspaceStore
  secrets: import('#src/config/secrets').SecretsStore
  secretEnv: string[]
  /** Servers and jobs are separate key spaces (`serverEnv`/`jobEnv`); the two maps must never be crossed. */
  domain: 'server' | 'job'
}

/**
 * Everything a command needs, through the panel or from disk. A 404 from a panel that predates the
 * route is reported as "restart it", not "no such server".
 */
async function readContext(command: string, id: string, workspaceFlag: string | undefined, online: boolean, runtime: import('#src/helpers/daemon').Runtime): Promise<SecretContext> {
  const { readDefaultWorkspaceId } = await import('#src/config/workspace-ids')
  const { workspacesPath } = await import('#src/helpers/paths')
  const fs = await import('node:fs')
  const workspace = workspaceFlag === undefined || workspaceFlag.length === 0 ? readDefaultWorkspaceId(workspacesPath) : workspaceFlag

  if (online) {
    const where = workspace === 'default' ? '' : `?workspace=${encodeURIComponent(workspace)}`
    const servers = await controlList(runtime, `/_hh/servers${where}`, 'servers', workspace)
    const found = servers.find(server => server.id === id)
    if (found !== undefined)
      return { workspace, store: null as never, secrets: null as never, secretEnv: found.config?.secretEnv ?? [], domain: 'server' }

    const jobs = await controlList(runtime, `/_hh/jobs${where}`, 'jobs', workspace)
    const job = jobs.find(entry => entry.id === id)
    if (job !== undefined)
      return { workspace, store: null as never, secrets: null as never, secretEnv: job.secretEnv ?? [], domain: 'job' }

    return unknownTarget(command, id, workspace)
  }

  const [{ WorkspaceStore }, { SecretsStore }, { workspaceSecretsPath, workspaceServersPath, workspaceSettingsPath, workspaceJobsPath }] = await Promise.all([
    import('#src/config/store'),
    import('#src/config/secrets'),
    import('#src/helpers/paths'),
  ])
  // Checked first: an unknown workspace would otherwise be seeded by the store.
  const { WorkspaceRegistry } = await import('#src/config/workspaces')
  if (fs.existsSync(workspacesPath)) {
    const registry = new WorkspaceRegistry(workspacesPath)
    registry.load({ write: false })
    if (registry.configError !== null)
      fail(`cannot read ${workspacesPath}: ${registry.configError}`)
    if (!registry.all().some(known => known.id === workspace)) {
      const known = registry.all().map(entry => entry.id).join(', ')
      fail(`unknown workspace "${workspace}"${known.length === 0 ? '' : ` (known: ${known})`}`)
    }
  }
  else if (workspace !== 'default') {
    fail(`unknown workspace "${workspace}" — this home has only the default workspace`)
  }

  const secrets = new SecretsStore(workspaceSecretsPath(workspace), undefined, 'workspace')
  const store = new WorkspaceStore(workspace, workspaceSettingsPath(workspace), workspaceServersPath(workspace))
  store.load({ write: false })
  if (store.configError !== null)
    fail(`cannot read the config for workspace "${workspace}": ${store.configError}`)
  const entry = store.getServer(id)
  if (entry !== undefined)
    return { workspace, store, secrets, secretEnv: entry.secretEnv, domain: 'server' }

  const { JobStore } = await import('#src/config/jobs')
  let job: { secretEnv?: string[] } | null = null
  try {
    job = new JobStore(workspaceJobsPath(workspace)).get(id)
  }
  catch (error) {
    fail(`cannot read the jobs for workspace "${workspace}": ${errorMessage(error)}`)
  }
  if (job !== null)
    return { workspace, store, secrets, secretEnv: job.secretEnv ?? [], domain: 'job' }

  return unknownTarget(command, id, workspace)
}

async function unknownTarget(command: string, id: string, workspace: string): Promise<never> {
  const about = { id, command: `secret ${command}` }
  const elsewhere = await declaredElsewhere({ ...about, kind: 'server' }) || await declaredElsewhere({ ...about, kind: 'job' })
  fail(`unknown server or job "${id}" in workspace "${workspace}"${elsewhere}`)
}

async function controlList(
  runtime: import('#src/helpers/daemon').Runtime,
  path: string,
  key: 'servers' | 'jobs',
  workspace: string,
): Promise<Array<{ id: string, config?: { secretEnv?: string[] }, secretEnv?: string[] }>> {
  const { requestControl } = await import('#src/helpers/daemon')
  const answer = await requestControl(runtime, path, 15_000, 'GET')
  if (answer === null)
    fail(`the control panel is not answering on ${runtime.probeUrl}`)
  if (answer.status === 404) {
    const code = (answer.body as { code?: string } | null)?.code
    fail(code === 'UNKNOWN_WORKSPACE'
      ? `unknown workspace "${workspace}"`
      : `the panel on ${runtime.url} is home-hosted ${runtime.version}, which cannot read secrets from the CLI — restart it on this release`)
  }
  if (answer.status !== 200)
    fail((answer.body as { message?: string } | null)?.message ?? `the panel answered ${answer.status}`)
  return ((answer.body as Record<string, unknown> | null)?.[key] as Array<{ id: string, config?: { secretEnv?: string[] }, secretEnv?: string[] }> | undefined) ?? []
}

async function apply(id: string, workspace: string, domain: 'server' | 'job', body: { set?: Record<string, string>, unset?: string[] }, runtime: import('#src/helpers/daemon').Runtime | null): Promise<void> {
  if (runtime !== null) {
    const { requestControl } = await import('#src/helpers/daemon')
    const where = workspace === 'default' ? '' : `?workspace=${encodeURIComponent(workspace)}`
    // A job writes through its own route, to `jobEnv`, never the server map of the same name.
    const path = domain === 'job' ? '/_hh/jobs/secrets' : '/_hh/servers/secrets'
    const answer = await requestControl(runtime, `${path}/${encodeURIComponent(id)}${where}`, 15_000, 'POST', body)
    if (answer === null)
      fail(`the control panel is not answering on ${runtime.probeUrl}`)
    if (answer.status === 404) {
      // A 404 also means an old panel without this route; its `code` tells them apart.
      const message = answer.body as { message?: string, code?: string } | null
      if (message?.code === 'UNKNOWN_JOB' || message?.code === 'UNKNOWN_SERVER')
        fail(message.message ?? `unknown ${domain} "${id}"`)
      fail(`the panel on ${runtime.url} is home-hosted ${runtime.version}, which cannot write ${domain} secrets from the CLI — restart it on this release`)
    }
    if (answer.status !== 200)
      fail((answer.body as { message?: string } | null)?.message ?? `the panel answered ${answer.status}`)
    return
  }

  const [{ SecretsStore }, { workspaceSecretsPath }] = await Promise.all([
    import('#src/config/secrets'),
    import('#src/helpers/paths'),
  ])
  const secrets = new SecretsStore(workspaceSecretsPath(workspace), undefined, 'workspace')
  if ((body.unset ?? []).length > 0) {
    if (domain === 'job')
      secrets.unsetJobEnv(id, body.unset ?? [])
    else
      secrets.unsetServerEnv(id, body.unset ?? [])
  }
  if (body.set !== undefined && Object.keys(body.set).length > 0) {
    const current = domain === 'job' ? secrets.jobEnv(id) : secrets.serverEnv(id)
    const next = { ...current, ...body.set }
    if (domain === 'job')
      secrets.setJobEnv(id, next)
    else
      secrets.setServerEnv(id, next)
  }
  await (await import('#src/cli/audit')).auditCli(`secret (${domain})`, { workspace, id, fields: [...Object.keys(body.set ?? {}), ...(body.unset ?? [])] })
}

/**
 * The value, without echo or a shell history entry: `--stdin` reads one line, else a prompt with echo
 * off. Empty is refused — it is indistinguishable from unset.
 */
async function readValue(id: string, name: string, fromStdin: boolean): Promise<string> {
  let value: string
  if (fromStdin) {
    const { readFileSync } = await import('node:fs')
    try {
      value = readFileSync(0, 'utf8')
    }
    catch {
      fail('could not read the value from stdin')
    }
  }
  else if (process.stdin.isTTY === true) {
    value = await promptHidden(`${id}/${name}: `)
  }
  else {
    fail(`no value: pass \`--stdin\` and pipe one line in, or run this at a terminal to be prompted`)
  }
  const trimmed = value.replace(/\r?\n$/, '')
  if (trimmed.length === 0)
    fail(`a secret cannot be empty — an empty variable reads as unset, so \`${invocation()} secret unset ${id} ${name}\` is what you want instead`)
  return trimmed
}

export const secretCommand = defineCommand({
  // No `description`: `cli.ts` owns the one reachable summary.
  meta: { name: 'secret' },
  args: {
    command: { type: 'positional', required: false, description: 'set, unset or ls' },
    id: { type: 'positional', required: false, description: 'the server or job id' },
    name: { type: 'positional', required: false, description: 'the variable name' },
    stdin: { type: 'boolean', description: 'read the value from stdin instead of prompting' },
    workspace: { type: 'string', alias: 'w', description: 'the workspace that owns it' },
    json: { type: 'boolean', description: 'print one document on stdout' },
  },
  async run({ args }) {
    const command = String(args.command ?? '')
    const id = String(args.id ?? '')
    const name = String(args.name ?? '')
    const workspace = typeof args.workspace === 'string' ? args.workspace : undefined
    if (command !== 'set' && command !== 'unset' && command !== 'ls')
      fail(`use \`${invocation()} secret set|unset|ls <id> [NAME]\``)
    if (id.length === 0)
      fail(`which server or job? \`${invocation()} secret ${command} <id>${command === 'ls' ? '' : ' NAME'}\``)
    plainId(id, `secret ${command}`, name.length === 0 ? '' : ` ${name}`)

    const { readRuntime, runtimeIsAlive } = await import('#src/helpers/daemon')
    const recorded = readRuntime()
    const runtime = recorded !== null && await runtimeIsAlive(recorded) ? recorded : null
    const context = await readContext(command, id, workspace, runtime !== null, runtime as import('#src/helpers/daemon').Runtime)

    if (command === 'ls') {
      const where = context.workspace === 'default' ? '' : `?workspace=${encodeURIComponent(context.workspace)}`
      const stored = runtime === null
        ? (context.domain === 'job' ? Object.keys(context.secrets.jobEnv(id)) : context.secrets.serverEnvNames(id)).sort()
        : await (async () => {
            const rows = await controlList(runtime, context.domain === 'job' ? `/_hh/jobs${where}` : `/_hh/servers${where}`, context.domain === 'job' ? 'jobs' : 'servers', context.workspace)
            return (rows.find(row => row.id === id) as { secretEnvSet?: string[] } | undefined)?.secretEnvSet ?? []
          })()
      const label = context.domain === 'job' ? 'job' : 'server'
      if (args.json === true) {
        // `server` is kept for a server (existing scripts read it).
        printJson({ [label]: id, workspace: context.workspace, declared: context.secretEnv, set: stored })
        return
      }
      if (context.secretEnv.length === 0) {
        process.stdout.write(`no secret environment is declared for ${bold(id)} — add names to \`secretEnv\` first\n`)
        return
      }
      for (const declared of context.secretEnv) {
        const isSet = stored.includes(declared)
        process.stdout.write(`${isSet ? green('set ') : dim('    ')} ${declared}\n`)
      }
      return
    }

    if (name.length === 0)
      fail(`which variable? \`${invocation()} secret ${command} ${id} NAME\``)
    // Refuse an undeclared name before asking for a value.
    if (!context.secretEnv.includes(name))
      fail(`"${name}" is not declared in ${id}'s secretEnv — add it to the entry's \`secretEnv\` first (declared: ${context.secretEnv.length === 0 ? 'none' : context.secretEnv.join(', ')})`)

    if (command === 'set') {
      const value = await readValue(id, name, args.stdin === true)
      await apply(id, context.workspace, context.domain, { set: { [name]: value } }, runtime)
      process.stdout.write(`${green('set')} ${bold(name)} on ${id}${runtime === null ? dim(' (the panel is not running; it reads this on its next start)') : ''}\n`)
      return
    }

    await apply(id, context.workspace, context.domain, { unset: [name] }, runtime)
    process.stdout.write(`${green('unset')} ${bold(name)} on ${id}\n`)
  },
})
